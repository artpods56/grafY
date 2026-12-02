import type { CreateCredential, Credential } from "@/lib/api";

export type CredentialFormState =
  | { kind: "closed" }
  /** Step 1 of adding a key: which provider it is for. */
  | { kind: "choosing" }
  /** Step 2: the key and its endpoint. */
  | { kind: "editing" }
  | { kind: "saving" }
  | { kind: "failed"; message: string; canSave: boolean }
  | { kind: "saved"; saved: Credential };

export type CredentialFormAction =
  /** Start adding a key, at the provider step when there is a choice to make. */
  | { kind: "open"; choose: boolean }
  /** A provider was picked: on to the key. */
  | { kind: "choose" }
  /** Back from the key to the provider step. */
  | { kind: "change-provider" }
  | { kind: "close" }
  /** A field changed: a failed save's message no longer describes the form. */
  | { kind: "edit" }
  | { kind: "submit"; workspaceId: string; body: CreateCredential }
  | { kind: "reject"; message: string; canSave: boolean }
  | { kind: "resolve"; saved: Credential };

/** "Verify & save" checks the key with its provider before it is kept. */
export type CredentialFormEffect = {
  kind: "save";
  workspaceId: string;
  body: CreateCredential;
};

/** A save is in flight: nothing but its answer moves the form. */
function busy(state: CredentialFormState): boolean {
  return state.kind === "saving";
}

export function credentialFormReducer(
  state: CredentialFormState,
  action: CredentialFormAction,
  exec: (effect: CredentialFormEffect) => void,
): CredentialFormState {
  switch (action.kind) {
    case "open":
      if (busy(state)) return state;
      return action.choose ? { kind: "choosing" } : { kind: "editing" };
    case "choose":
      return state.kind === "choosing" ? { kind: "editing" } : state;
    case "change-provider":
      return state.kind === "editing" || state.kind === "failed"
        ? { kind: "choosing" }
        : state;
    case "edit":
      return state.kind === "failed" ? { kind: "editing" } : state;
    case "close":
      return busy(state) ? state : { kind: "closed" };
    case "submit":
      if (state.kind !== "editing" && state.kind !== "failed") return state;
      exec({
        kind: "save",
        workspaceId: action.workspaceId,
        body: action.body,
      });
      return { kind: "saving" };
    case "reject":
      return state.kind === "saving"
        ? { kind: "failed", message: action.message, canSave: action.canSave }
        : state;
    case "resolve":
      return state.kind === "saving"
        ? { kind: "saved", saved: action.saved }
        : state;
  }
}
