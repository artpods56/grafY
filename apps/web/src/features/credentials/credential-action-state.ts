import type { CredentialTone } from "./credential-display";

/** What a finished action has to say: a word for its slot, the whole message, a tone. */
export interface CredentialActionOutcome {
  label: string;
  message: string;
  tone: CredentialTone;
}

/**
 * One credential action at a time. A finished action keeps the id it was
 * started with, so its answer is drawn on the row it belongs to, not above
 * the list.
 */
export type CredentialActionState =
  | { kind: "idle" }
  | { kind: "pending"; id: string }
  | { kind: "complete"; id: string; outcome: CredentialActionOutcome }
  | { kind: "failed"; id: string; label: string; message: string };

export type CredentialAction<Operation> =
  | { kind: "start"; id: string; operation: Operation }
  | { kind: "resolve"; outcome?: CredentialActionOutcome }
  | { kind: "reject"; label: string; message: string };

export type CredentialActionEffect<Operation> = {
  kind: "execute";
  operation: Operation;
};

export function credentialActionReducer<Operation>(
  state: CredentialActionState,
  action: CredentialAction<Operation>,
  exec: (effect: CredentialActionEffect<Operation>) => void,
): CredentialActionState {
  if (action.kind === "start") {
    if (state.kind === "pending") return state;
    exec({ kind: "execute", operation: action.operation });
    return { kind: "pending", id: action.id };
  }
  if (state.kind !== "pending") return state;
  if (action.kind === "reject") {
    return {
      kind: "failed",
      id: state.id,
      label: action.label,
      message: action.message,
    };
  }
  return action.outcome
    ? { kind: "complete", id: state.id, outcome: action.outcome }
    : { kind: "idle" };
}
