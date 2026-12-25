import type {
  WorkspaceInvitationCandidate,
  WorkspaceInvitationCreateRequest,
  WorkspaceRole,
} from "@/lib/api/contract";
import type { EffectReducer } from "@/lib/state/effect-reducer";

type Invitation = Pick<WorkspaceInvitationCreateRequest, "email" | "role">;

/** What was confirmed: the address, the role and the account the lookup named. */
type ConfirmedInvitation = Invitation & { readonly expected_user_id: string };

export type InvitationState = { readonly requestId: number } & (
  | {
      readonly phase: "editing";
      readonly draft: Invitation;
      readonly fieldError?: "empty" | "notFound" | "recipientChanged";
    }
  | { readonly phase: "lookingUp"; readonly snapshot: Invitation }
  | {
      readonly phase: "confirming" | "sending";
      readonly snapshot: Invitation;
      readonly candidate: WorkspaceInvitationCandidate;
    }
);

type Action =
  | { kind: "editEmail"; email: string }
  | { kind: "editRole"; role: WorkspaceRole }
  | { kind: "lookup" }
  | {
      kind: "found";
      requestId: number;
      candidate: WorkspaceInvitationCandidate;
    }
  | {
      kind: "lookupFailed";
      requestId: number;
      error: unknown;
      notFound: boolean;
      forbidden?: boolean;
    }
  | { kind: "back" }
  | { kind: "send" }
  | { kind: "sent" }
  | {
      kind: "sendFailed";
      error: unknown;
      recipientChanged?: boolean;
      notFound?: boolean;
    };

type Effect =
  | { kind: "lookup"; requestId: number; snapshot: Invitation }
  | { kind: "focusEmail" }
  | { kind: "send"; snapshot: ConfirmedInvitation }
  | { kind: "reportError"; error: unknown };

export const initialInvitation: InvitationState = {
  phase: "editing",
  requestId: 0,
  draft: { email: "", role: "viewer" },
};

export const invitationReducer: EffectReducer<
  InvitationState,
  Action,
  Effect
> = (state, action, exec) => {
  const { requestId } = state;
  const values = state.phase === "editing" ? state.draft : state.snapshot;
  switch (action.kind) {
    case "editEmail":
    case "editRole":
      if (state.phase === "sending") return state;
      return {
        phase: "editing",
        requestId,
        draft:
          action.kind === "editEmail"
            ? { ...values, email: action.email }
            : { ...values, role: action.role },
      };
    case "lookup": {
      if (state.phase !== "editing") return state;
      const snapshot = { email: values.email.trim(), role: values.role };
      if (!snapshot.email) {
        exec({ kind: "focusEmail" });
        return { ...state, fieldError: "empty" };
      }
      exec({ kind: "lookup", requestId: requestId + 1, snapshot });
      return { phase: "lookingUp", requestId: requestId + 1, snapshot };
    }
    case "found":
    case "lookupFailed":
      if (action.kind === "lookupFailed" && action.forbidden) {
        exec({ kind: "reportError", error: action.error });
        return state.phase === "lookingUp" && action.requestId === requestId
          ? { phase: "editing", requestId, draft: values }
          : state;
      }
      if (state.phase !== "lookingUp" || action.requestId !== requestId)
        return state;
      if (action.kind === "found") {
        return { ...state, phase: "confirming", candidate: action.candidate };
      }
      if (action.notFound) {
        exec({ kind: "focusEmail" });
        return {
          phase: "editing",
          requestId,
          draft: values,
          fieldError: "notFound",
        };
      }
      exec({ kind: "reportError", error: action.error });
      return { phase: "editing", requestId, draft: values };
    case "back":
      if (state.phase !== "confirming") return state;
      return { phase: "editing", requestId, draft: values };
    case "send":
      if (state.phase !== "confirming") return state;
      exec({
        kind: "send",
        snapshot: {
          ...state.snapshot,
          expected_user_id: state.candidate.recipient.user_id,
        },
      });
      return { ...state, phase: "sending" };
    case "sent":
      if (state.phase !== "sending") return state;
      return { ...initialInvitation, requestId };
    case "sendFailed":
      if (state.phase !== "sending") return state;
      // The confirmation names the wrong account now: only a new lookup helps.
      if (action.recipientChanged) {
        exec({ kind: "focusEmail" });
        return {
          phase: "editing",
          requestId,
          draft: values,
          fieldError: "recipientChanged",
        };
      }
      // The confirmed recipient no longer exists: drop the stale confirmation.
      if (action.notFound) {
        exec({ kind: "focusEmail" });
        return {
          phase: "editing",
          requestId,
          draft: values,
          fieldError: "notFound",
        };
      }
      exec({ kind: "reportError", error: action.error });
      return { ...state, phase: "confirming" };
  }
};
