import type { AuthoredGraphDocument, GraphCommand } from "./graph-document";

export type AuthoringCommitErrorCode =
  | "blocked"
  | "epoch_reset"
  | "invalid_command"
  | "not_connected"
  | "unmapped_command";

/**
 * Thrown by `commitAuthoringCommands` when a batch never reaches server
 * confirmation locally (authoring blocked, invalid command, room unavailable,
 * or a command that has no collaborative wire representation).
 */
export class AuthoringCommitError extends Error {
  readonly code: AuthoringCommitErrorCode;

  constructor(code: AuthoringCommitErrorCode, message: string) {
    super(message);
    this.name = "AuthoringCommitError";
    this.code = code;
  }
}

/**
 * Settlement of one tracked authoring commit:
 * - `confirmed`: the Project room accepted the batch and the local room head
 *   covers its receipt (`headSequence >= sequence`).
 * - `local`: the edit applied locally with no room to persist to (an unsaved
 *   draft project, or an explicit `syncRoom: false` batch).
 * - `noop`: no commands were supplied.
 */
export type AuthoringCommitResult =
  | {
      readonly kind: "confirmed";
      readonly commandId: string;
      readonly roomEpoch: string;
      readonly sequence: number;
      readonly headSequence: number;
    }
  | { readonly kind: "local" }
  | { readonly kind: "noop" };

/**
 * The room side of a locally-originated command. The workbench owns the socket and
 * hands this ref to the hook; the hook never learns how a command reaches the server.
 */
export type WorkbenchRoomCommandSync = {
  submitLocal: (
    commands: readonly GraphCommand[],
    before: AuthoredGraphDocument,
  ) => void;
  submitLocalTracked?: (
    commands: readonly GraphCommand[],
    before: AuthoredGraphDocument,
  ) => Promise<AuthoringCommitResult>;
};
