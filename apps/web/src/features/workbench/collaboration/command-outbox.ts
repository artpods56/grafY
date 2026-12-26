import { createUuid } from "@/features/workbench/authoring/uuid";

import {
  ROOM_COMMAND_QUEUE_CAP,
  ROOM_PROTOCOL_VERSION,
  type ProjectCommandAcceptedMessage,
  type ProjectCommandReceiptMessage,
  type ProjectCommandRejectedMessage,
  type ProjectCommandSubmitMessage,
  type RoomProjectCommand,
} from "./protocol";

export class ProjectRoomCommandError extends Error {
  readonly errorCode: string;
  readonly commandId: string;

  constructor(commandId: string, errorCode: string, detail: string) {
    super(detail);
    this.name = "ProjectRoomCommandError";
    this.commandId = commandId;
    this.errorCode = errorCode;
  }
}

export interface ProjectRoomCommandResult {
  readonly receipt: ProjectCommandReceiptMessage;
  readonly accepted: ProjectCommandAcceptedMessage | null;
}

/**
 * The part of the confirmed collaborative head that decides whether a command
 * may be sent and whether a receipt is already reflected locally. The outbox
 * reads it and never owns it.
 */
export interface ProjectRoomHeadPointer {
  readonly room_epoch: string;
  readonly collaboration_sequence: number;
}

/** A submit frame the driver must write to its transport. One frame is one batch. */
export interface OutgoingProjectCommand {
  readonly commandId: string;
  readonly message: ProjectCommandSubmitMessage;
}

export interface ProjectRoomCommandSubmission {
  readonly promise: Promise<ProjectRoomCommandResult>;
  readonly sends: readonly OutgoingProjectCommand[];
}

interface CommandWaiter {
  readonly resolve: (result: ProjectRoomCommandResult) => void;
  readonly reject: (error: Error) => void;
}

interface QueuedCommand {
  readonly commandId: string;
  /** The batch as submitted: a Project command batch is one unit of work. */
  commands: readonly RoomProjectCommand[];
  /** One per submission. Merged moves are several submissions in one batch. */
  readonly waiters: CommandWaiter[];
  sent: boolean;
  roomEpoch: string | null;
  observedSequence: number | null;
  accepted: ProjectCommandAcceptedMessage | null;
  receipt: ProjectCommandReceiptMessage | null;
  /** How many times the server closed with `protocol_error` while this was in flight. */
  protocolErrorCloses: number;
}

/**
 * A batch the server answered twice by closing with `protocol_error` is a frame
 * it cannot parse. Replaying it again would close the next socket too, and every
 * `room.ready` in between resets the reconnect budget, so the room would loop.
 */
const MAX_PROTOCOL_ERROR_CLOSES = 2;

export interface ProjectRoomCommandOutboxOptions {
  /**
   * Read-only view of the confirmed head. Sending stops while it is null; the
   * driver owns head replacement.
   */
  readonly headPointer?: () => ProjectRoomHeadPointer | null;
  /** Gate consulted before every send: policy plus transport readiness. */
  readonly canSend?: () => boolean;
  readonly createCommandId?: () => string;
  readonly onHeadRefreshRequired?: () => void;
  readonly onPendingCommandsChange?: (pending: boolean) => void;
  /**
   * The number of batches not yet confirmed (queued plus in flight), each time
   * it changes. The project bar words it ("Offline · 3 changes waiting") and
   * reads a full queue as "editing paused".
   */
  readonly onPendingCountChange?: (count: number) => void;
  readonly onCommandRejected?: (message: ProjectCommandRejectedMessage) => void;
}

/**
 * Correlates outgoing Project command batches with the accepted / receipt /
 * rejected messages that come back: the FIFO queue, the single in-flight batch, the
 * ids that mark a message as locally originated, and the drain gate that
 * pauses sending until the driver restores a full head snapshot.
 *
 * It never touches a transport, a timer, or the head itself. Each call returns
 * the submit frames the driver should write; the driver reports a write that
 * failed with `sendFailed`.
 */
export class ProjectRoomCommandOutbox {
  private readonly headPointer: () => ProjectRoomHeadPointer | null;
  private readonly canSend: () => boolean;
  private readonly createCommandId: () => string;
  private readonly onHeadRefreshRequired: (() => void) | undefined;
  private readonly onPendingCommandsChange:
    ((pending: boolean) => void) | undefined;
  private readonly onPendingCountChange: ((count: number) => void) | undefined;
  private readonly onCommandRejected:
    ((message: ProjectCommandRejectedMessage) => void) | undefined;

  private readonly queue: QueuedCommand[] = [];
  private inFlight: QueuedCommand | null = null;
  private readonly localCommandIds = new Set<string>();
  /** When true, do not send queued commands until a full snapshot lands. */
  private awaitingHeadRehydration = false;
  private reportedPending = false;
  private reportedCount = 0;

  constructor(options: ProjectRoomCommandOutboxOptions = {}) {
    this.headPointer = options.headPointer ?? (() => null);
    this.canSend = options.canSend ?? (() => true);
    this.createCommandId = options.createCommandId ?? createUuid;
    this.onHeadRefreshRequired = options.onHeadRefreshRequired;
    this.onCommandRejected = options.onCommandRejected;
    this.onPendingCommandsChange = options.onPendingCommandsChange;
    this.onPendingCountChange = options.onPendingCountChange;
  }

  pendingCount(): number {
    return this.queue.length + (this.inFlight ? 1 : 0);
  }

  isAwaitingHeadRehydration(): boolean {
    return this.awaitingHeadRehydration;
  }

  private notifyPendingCommands(): void {
    const count = this.pendingCount();
    if (count !== this.reportedCount) {
      this.reportedCount = count;
      this.onPendingCountChange?.(count);
    }
    const pending = count > 0 || this.isAwaitingHeadRehydration();
    if (pending === this.reportedPending) return;
    this.reportedPending = pending;
    this.onPendingCommandsChange?.(pending);
  }

  /**
   * Queue one command batch. A move of what the last unsent batch also moves
   * joins that batch, and a whole canvas takes the place of an unsent one. The
   * returned promise settles with the receipt of the batch that was sent.
   */
  submit(
    commands: readonly RoomProjectCommand[],
  ): ProjectRoomCommandSubmission {
    const merged = this.mergeQueuedMoves(commands);
    if (merged) return merged;
    this.supersedeQueuedSnapshotCommand(commands);
    if (this.pendingCount() >= ROOM_COMMAND_QUEUE_CAP) {
      return {
        promise: Promise.reject(
          new ProjectRoomCommandError(
            "",
            "queue_full",
            "Waiting to synchronize. Durable authoring is paused until the queue drains.",
          ),
        ),
        sends: [],
      };
    }

    const commandId = this.createCommandId();
    this.localCommandIds.add(commandId);
    const promise = new Promise<ProjectRoomCommandResult>((resolve, reject) => {
      this.queue.push({
        commandId,
        commands,
        waiters: [{ resolve, reject }],
        sent: false,
        roomEpoch: null,
        observedSequence: null,
        accepted: null,
        receipt: null,
        protocolErrorCloses: 0,
      });
    });
    this.notifyPendingCommands();
    return { promise, sends: this.drainQueue() };
  }

  /**
   * Correlate an accepted message and report whether this client submitted the
   * command. The accepted payload is kept for the caller's promise even when
   * the head rejects the sequence, so a later replay receipt still reports it.
   */
  recordAccepted(message: ProjectCommandAcceptedMessage): boolean {
    const local = this.localCommandIds.delete(message.command_id);
    if (this.inFlight?.commandId === message.command_id) {
      this.inFlight.accepted = message;
    }
    return local;
  }

  /** Settle the in-flight command once its receipt arrives. */
  applyReceipt(
    message: ProjectCommandReceiptMessage,
  ): readonly OutgoingProjectCommand[] {
    const pending = this.inFlight;
    if (!pending || pending.commandId !== message.command_id) {
      return [];
    }
    this.localCommandIds.delete(message.command_id);
    pending.receipt = message;
    if (message.requires_head_rehydration || !this.headCoversReceipt(message)) {
      this.requestHeadRefresh();
      return [];
    }
    this.resolveInFlightReceipt(pending);
    this.notifyPendingCommands();
    return this.drainQueue();
  }

  /**
   * Re-check a held receipt after the driver applied an accepted command to
   * the head. Only a paused drain with a now-covered receipt is resumed here.
   */
  afterHeadApplied(): readonly OutgoingProjectCommand[] {
    const pendingReceipt = this.inFlight?.receipt;
    if (
      this.awaitingHeadRehydration &&
      pendingReceipt !== null &&
      pendingReceipt !== undefined &&
      this.headCoversReceipt(pendingReceipt)
    ) {
      return this.finishHeadRehydration();
    }
    return [];
  }

  /** A full snapshot landed: settle what it covers and resume the drain. */
  finishHeadRehydration(): readonly OutgoingProjectCommand[] {
    const pending = this.inFlight;
    if (pending?.receipt !== null && pending?.receipt !== undefined) {
      const head = this.headPointer();
      if (
        head !== null &&
        head.room_epoch !== pending.receipt.current_room_epoch &&
        head.room_epoch !== pending.roomEpoch
      ) {
        // An authoritative epoch reset moved the head to a newer epoch while
        // this receipt waited on rehydration, so the held receipt can never be
        // covered. Reject instead of looping head refreshes forever.
        this.inFlight = null;
        this.localCommandIds.delete(pending.commandId);
        rejectWaiters(
          pending,
          new ProjectRoomCommandError(
            pending.commandId,
            "epoch_reset",
            "The Project room was restored to a different epoch before this change could be confirmed.",
          ),
        );
      } else if (!this.headCoversReceipt(pending.receipt)) {
        this.requestHeadRefresh();
        return [];
      } else {
        this.resolveInFlightReceipt(pending);
      }
    }
    this.awaitingHeadRehydration = false;
    this.notifyPendingCommands();
    return this.drainQueue();
  }

  /** Correlate a rejection and reject the caller's promise for it. */
  applyRejected(message: ProjectCommandRejectedMessage): void {
    this.localCommandIds.delete(message.command_id);
    const pending = this.inFlight;
    if (!pending || pending.commandId !== message.command_id) {
      this.onCommandRejected?.(message);
      return;
    }
    // Do not advance collaboration_sequence from the rejection alone — that
    // skips applying a peer's accepted command at the same sequence, and lets
    // the queue drain with a document that never received the winner.
    // Pause drain until Workbench replaceHead() restores a full snapshot.
    this.awaitingHeadRehydration = true;
    this.inFlight = null;
    this.notifyPendingCommands();
    this.onCommandRejected?.(message);
    rejectWaiters(
      pending,
      new ProjectRoomCommandError(
        message.command_id,
        message.error_code,
        message.detail,
      ),
    );
  }

  /** Pause the drain and ask the driver for a full snapshot. */
  requestHeadRefresh(): void {
    this.awaitingHeadRehydration = true;
    this.notifyPendingCommands();
    this.onHeadRefreshRequired?.();
  }

  /** True when the held receipt is already reflected in the current head. */
  pendingReceiptIsCovered(): boolean {
    const pendingReceipt = this.inFlight?.receipt;
    if (pendingReceipt === null || pendingReceipt === undefined) return false;
    return this.headCoversReceipt(pendingReceipt);
  }

  /**
   * Put an interrupted in-flight command back at the front of the queue. Its
   * original epoch and observed sequence stay attached so the retry replays the
   * same submission under the server's idempotency contract.
   *
   * `protocol_error` says the server refused a frame this client wrote. A batch
   * that was in flight for that close twice is the frame: it is rejected as
   * `invalid_command` rather than replayed into the next socket.
   */
  interruptInFlight(cause: "protocol_error" | null = null): void {
    if (!this.inFlight) return;
    const interrupted = this.inFlight;
    if (cause === "protocol_error") {
      interrupted.protocolErrorCloses += 1;
      if (interrupted.protocolErrorCloses >= MAX_PROTOCOL_ERROR_CLOSES) {
        this.applyRejected({
          protocol_version: ROOM_PROTOCOL_VERSION,
          type: "project.command.rejected",
          command_id: interrupted.commandId,
          error_code: "invalid_command",
          detail:
            "The server could not read this change and closed the connection each time it was sent. It was discarded.",
          current_room_epoch: null,
          current_sequence: null,
        });
        return;
      }
    }
    this.inFlight = null;
    this.queue.unshift(interrupted);
  }

  /** Report that a returned frame could not be written; drop it from flight. */
  sendFailed(commandId: string, error: unknown): void {
    const pending = this.inFlight;
    if (!pending || pending.commandId !== commandId) return;
    this.inFlight = null;
    this.localCommandIds.delete(commandId);
    this.requestHeadRefresh();
    rejectWaiters(
      pending,
      new ProjectRoomCommandError(
        commandId,
        "send_failed",
        error instanceof Error
          ? error.message
          : "Failed to send the command batch.",
      ),
    );
  }

  /** Reject every held command, in flight first. */
  rejectAll(error: Error): void {
    const interrupted = this.inFlight;
    this.inFlight = null;
    if (interrupted) {
      rejectWaiters(interrupted, error);
    }
    const queued = this.queue.splice(0, this.queue.length);
    for (const item of queued) {
      rejectWaiters(item, error);
    }
    this.awaitingHeadRehydration = false;
    this.notifyPendingCommands();
  }

  /** Forget which command ids were locally originated. */
  clearLocalCommands(): void {
    this.localCommandIds.clear();
  }

  private headCoversReceipt(message: ProjectCommandReceiptMessage): boolean {
    const head = this.headPointer();
    return (
      head !== null &&
      head.room_epoch === message.current_room_epoch &&
      head.collaboration_sequence >= message.current_sequence
    );
  }

  private resolveInFlightReceipt(pending: QueuedCommand): void {
    const receipt = pending.receipt;
    if (this.inFlight !== pending || receipt === null) return;
    this.inFlight = null;
    for (const waiter of pending.waiters)
      waiter.resolve({ receipt, accepted: pending.accepted });
  }

  /**
   * The last queued batch, while it can still change. An interrupted batch is
   * replayed as it was, and one with others behind it must keep its place.
   */
  private lastUnsentCommand(): QueuedCommand | null {
    const last = this.queue[this.queue.length - 1];
    return last && !last.sent ? last : null;
  }

  /**
   * Dragging the same items again before the room took the previous drag: only
   * where they end up matters, so both drags become one batch.
   */
  private mergeQueuedMoves(
    commands: readonly RoomProjectCommand[],
  ): ProjectRoomCommandSubmission | null {
    const last = this.lastUnsentCommand();
    if (!last) return null;
    const moved = movedItemsKey(commands);
    if (moved === null || movedItemsKey(last.commands) !== moved) return null;
    last.commands = commands;
    const promise = new Promise<ProjectRoomCommandResult>((resolve, reject) => {
      last.waiters.push({ resolve, reject });
    });
    return { promise, sends: this.drainQueue() };
  }

  private supersedeQueuedSnapshotCommand(
    commands: readonly RoomProjectCommand[],
  ): void {
    const last = this.lastUnsentCommand();
    if (
      !last ||
      !isCanvasSnapshot(commands) ||
      !isCanvasSnapshot(last.commands)
    )
      return;
    this.queue.pop();
    this.localCommandIds.delete(last.commandId);
    rejectWaiters(
      last,
      new ProjectRoomCommandError(
        last.commandId,
        "superseded",
        "A newer snapshot command replaced this queued command.",
      ),
    );
  }

  private drainQueue(): readonly OutgoingProjectCommand[] {
    if (this.inFlight || this.awaitingHeadRehydration || !this.canSend()) {
      return [];
    }
    const head = this.headPointer();
    if (head === null) return [];
    const next = this.queue.shift();
    if (!next) return [];

    const roomEpoch = next.roomEpoch ?? head.room_epoch;
    const observedSequence =
      next.observedSequence ?? head.collaboration_sequence;
    this.inFlight = next;
    next.sent = true;
    next.roomEpoch = roomEpoch;
    next.observedSequence = observedSequence;
    const message: ProjectCommandSubmitMessage = {
      protocol_version: ROOM_PROTOCOL_VERSION,
      type: "project.command.submit",
      command_id: next.commandId,
      room_epoch: roomEpoch,
      observed_sequence: observedSequence,
      commands: next.commands,
    };
    return [{ commandId: next.commandId, message }];
  }
}

function rejectWaiters(item: QueuedCommand, error: Error): void {
  for (const waiter of item.waiters) waiter.reject(error);
}

/** A whole canvas says nothing about the one before it, so only the last counts. */
function isCanvasSnapshot(commands: readonly RoomProjectCommand[]): boolean {
  return commands.length === 1 && commands[0]?.kind === "replace_canvas";
}

/**
 * What a batch moves, when moving is all it does. A dragged frame moves its
 * steps, cards and notes in one batch, so the kinds are read together.
 */
function movedItemsKey(commands: readonly RoomProjectCommand[]): string | null {
  const moved = new Set<string>();
  for (const command of commands) {
    switch (command.kind) {
      case "move_nodes":
        for (const { node_id } of command.positions)
          moved.add(`node:${node_id}`);
        break;
      case "move_cards":
        for (const { card_id } of command.positions)
          moved.add(`card:${card_id}`);
        break;
      case "move_notes":
        for (const { note_id } of command.positions)
          moved.add(`note:${note_id}`);
        break;
      default:
        return null;
    }
  }
  return JSON.stringify([...moved].sort());
}
