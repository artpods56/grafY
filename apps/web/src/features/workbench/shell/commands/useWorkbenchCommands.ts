"use client";

import * as React from "react";

import { t } from "@/lib/i18n";
import { isSaveShortcutTarget } from "@/lib/keyboard";

import { isLegacyGraphBoundary } from "../../authoring/project-graphs";
import type { XYPosition } from "../../authoring/types";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import {
  classifySelection,
  commandReason,
  commandStates,
  selectionLayout,
  type CommandContext,
  type SelectedCardFacts,
  type SelectionLayout,
} from "./command-state";
import {
  commandForChord,
  isMacPlatform,
  isSettingsOverlayTarget,
  isShortcutTarget,
} from "./keymap";
import { commandSpec, type CommandId } from "./registry";
import type { CommandState } from "./types";

/** Review's own drafts, where the Stage answers ⌘S. */
const REVIEW_DRAFT = "[data-review-editor], [data-review-cell-input]";

/** Where a command was asked for: a point on the canvas for the "here" variants. */
export interface CommandRunOptions {
  /** A world point: the context menu's "Add step…" and shapes land there. */
  readonly at?: XYPosition;
  /** The control that ran it, for focus to come back to. */
  readonly source?: HTMLElement | null;
}

export type CommandHandlers = Partial<
  Record<CommandId, (options: CommandRunOptions) => void>
>;

/** The facts one held card contributes to the selection (§6.3 rows). */
export function selectedCardFacts(
  card: Pick<CellCardModel, "ports"> | undefined,
  surface: CellCardSurfaceData | undefined,
  isEngine: boolean,
): SelectedCardFacts {
  const hasPorts = (card?.ports.length ?? 0) > 0;
  const hasOutput =
    card?.ports.some((port) => port.direction === "output") ?? false;
  const base = {
    canDuplicate: true,
    hasPorts,
    hasOutput,
    needsEngine: false,
    downloadable: false,
    inLibrary: false,
  };
  switch (surface?.kind) {
    case "operator":
      return {
        ...base,
        kind: isEngine ? "engine" : "step",
        canDuplicate: !isLegacyGraphBoundary(surface.operatorId),
        needsEngine: Object.values(surface.servicePortPrompts ?? {}).some(
          (prompt) => prompt.mode === "pick",
        ),
      };
    case "artifact": {
      const items = surface.itemCount ?? 1;
      return {
        ...base,
        kind: items > 1 ? "list" : surface.producerLinked ? "output" : "file",
        downloadable: items <= 1 && surface.artifact !== undefined,
        inLibrary: surface.inLibrary === true,
      };
    }
    case "collection":
      return { ...base, kind: "list" };
    case "annotation":
      return { ...base, kind: "note" };
    default:
      return { ...base, kind: "other" };
  }
}

export interface WorkbenchCommandsInput {
  /** Everything but the selection, which is derived from the held ids below. */
  readonly context: Omit<CommandContext, "selection">;
  readonly selectedCardIds: readonly string[];
  readonly selectedPipeCount: number;
  readonly cards: readonly CellCardModel[];
  readonly surfaceById: Readonly<Record<string, CellCardSurfaceData>>;
  /** Whether a held operator card is an engine (`role: "provider"`). */
  readonly isEngine: (cardId: string) => boolean;
  readonly handlers: CommandHandlers;
  /** False while something else owns the keyboard (the phone frame, a lab). */
  readonly keyboard?: boolean;
  readonly isMarqueeActive?: () => boolean;
}

export interface WorkbenchCommands {
  readonly context: CommandContext;
  readonly states: Readonly<Record<CommandId, CommandState>>;
  readonly layout: SelectionLayout;
  /** Runs `id` when it shows and is enabled; otherwise does nothing. */
  readonly run: (id: CommandId, options?: CommandRunOptions) => void;
  readonly label: (id: CommandId) => string;
  readonly reason: (id: CommandId) => string | undefined;
}

/**
 * Binds the registry's state (`command-state.ts`) to the session's and the
 * controller's handlers, and owns the keymap. Every surface reads this one
 * object, so the dock, the selection section, the context menu and the keys
 * never disagree about what can run.
 */
export function useWorkbenchCommands({
  context: rest,
  selectedCardIds,
  selectedPipeCount,
  cards,
  surfaceById,
  isEngine,
  handlers,
  keyboard = true,
  isMarqueeActive,
}: WorkbenchCommandsInput): WorkbenchCommands {
  const selection = React.useMemo(() => {
    const byId = new Map(cards.map((card) => [card.id, card]));
    return classifySelection(
      selectedCardIds.map((id) =>
        selectedCardFacts(byId.get(id), surfaceById[id], isEngine(id)),
      ),
      selectedPipeCount,
    );
  }, [cards, isEngine, selectedCardIds, selectedPipeCount, surfaceById]);

  const context: CommandContext = { ...rest, selection };
  const built = buildCommands(context, handlers);
  const { states } = built;

  const live = React.useRef({ states, handlers, isMarqueeActive });
  React.useLayoutEffect(() => {
    live.current = { states, handlers, isMarqueeActive };
  });

  const run = React.useCallback(
    (id: CommandId, options: CommandRunOptions = {}, event?: KeyboardEvent) => {
      const { states, handlers, isMarqueeActive } = live.current;
      const state = states[id];
      const handler = handlers[id];
      if (!state.visible || !state.enabled || !handler) return;
      event?.preventDefault();
      // The held cards also determine step placement, section membership
      // and the active graph for Run, outside the selection toolbar.
      if (
        isMarqueeActive?.() &&
        (commandSpec(id).surfaces.includes("sel") ||
          id === "canvas.selectAll" ||
          id === "canvas.addStep" ||
          id === "canvas.addSection" ||
          id === "run.outOfDate")
      )
        return;
      handler(options);
    },
    [],
  );

  React.useEffect(() => {
    if (!keyboard) return;
    const mac = isMacPlatform();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const inSettings = isSettingsOverlayTarget(event.target);
      const id = commandForChord(event, mac);
      // `project.save` has its own listener below.
      if (id === null || id === "project.save") return;
      if (!inSettings && !isShortcutTarget(event.target)) return;
      if (inSettings && id !== "app.settings") return;
      run(id, {}, event);
    };
    // ⌘S also works from a text field (the handler blurs it first). It listens
    // in capture because card fields and note editors stop their keys.
    const onSaveKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // A saved Project has no save by hand: the key stays the browser's.
      if (!live.current.states["project.save"].visible) return;
      if (commandForChord(event, mac) !== "project.save") return;
      const { target } = event;
      if (isSettingsOverlayTarget(target)) return;
      if (!isSaveShortcutTarget(target, true)) return;
      if (target instanceof HTMLElement && target.closest(REVIEW_DRAFT)) return;
      // Even with nothing to save, the browser's Save Page must not open.
      event.preventDefault();
      if (!event.repeat) run("project.save");
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keydown", onSaveKey, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keydown", onSaveKey, true);
    };
  }, [keyboard, run]);

  return { ...built, run };
}

/**
 * The commands for one context, without React: the hook's core, and what
 * tests and the shortcuts dialog build surfaces from.
 */
export function buildCommands(
  context: CommandContext,
  handlers: CommandHandlers,
): WorkbenchCommands {
  const states = commandStates(context);
  return {
    context,
    states,
    layout: selectionLayout(context, states),
    run: (id, options = {}) => {
      const state = states[id];
      if (!state.visible || !state.enabled) return;
      handlers[id]?.(options);
    },
    label: (id) => states[id].label ?? commandLabel(id),
    reason: (id) => commandReason(states[id]),
  };
}

/** A command's catalog label. */
export function commandLabel(id: CommandId): string {
  // Labels with params get theirs from the state (`CommandState.label`).
  return t(commandSpec(id).labelKey as "canvas.addStep");
}

const noSubscription = () => () => undefined;

/** Whether shortcuts read ⌘ here; false on the server, so hydration matches. */
export function useMacPlatform(): boolean {
  return React.useSyncExternalStore(noSubscription, isMacPlatform, () => false);
}
