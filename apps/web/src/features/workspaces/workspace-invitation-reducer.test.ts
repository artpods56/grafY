import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";
import {
  initialInvitation,
  invitationReducer,
} from "./workspace-invitation-reducer";

const candidate = {
  recipient: {
    user_id: "user-alex",
    display_name: "Alex",
    email: "alex@example.com",
  },
};

describe("Workspace invitation", () => {
  it("looks up and sends the same normalized email and role exactly once", () => {
    const lookup = runEffectSequence(invitationReducer, initialInvitation, [
      { kind: "editEmail", email: "  alex@example.com " },
      { kind: "editRole", role: "editor" },
      { kind: "lookup" },
    ]);
    const snapshot = { email: "alex@example.com", role: "editor" };
    expect(lookup.effects).toEqual([
      { kind: "lookup", requestId: 1, snapshot },
    ]);

    const result = runEffectSequence(invitationReducer, lookup.state, [
      { kind: "found", requestId: 1, candidate },
      { kind: "send" },
      { kind: "send" },
      { kind: "editRole", role: "owner" },
    ]);

    expect(result.effects).toEqual([
      {
        kind: "send",
        snapshot: { ...snapshot, expected_user_id: "user-alex" },
      },
    ]);
    expect(result.state).toMatchObject({ phase: "sending", snapshot });
  });

  it("sends the account confirmed by the latest lookup, not an earlier one", () => {
    const relooked = runEffectSequence(invitationReducer, initialInvitation, [
      { kind: "editEmail", email: "alex@example.com" },
      { kind: "lookup" },
      { kind: "found", requestId: 1, candidate },
      { kind: "back" },
      { kind: "lookup" },
      {
        kind: "found",
        requestId: 2,
        candidate: {
          recipient: { ...candidate.recipient, user_id: "user-blair" },
        },
      },
    ]);

    const result = runEffectReducer(invitationReducer, relooked.state, {
      kind: "send",
    });

    expect(result.effects).toEqual([
      {
        kind: "send",
        snapshot: {
          email: "alex@example.com",
          role: "viewer",
          expected_user_id: "user-blair",
        },
      },
    ]);
  });

  it("drops the confirmation and keeps the draft when the recipient changed", () => {
    const sending = runEffectSequence(invitationReducer, initialInvitation, [
      { kind: "editEmail", email: "alex@example.com" },
      { kind: "editRole", role: "owner" },
      { kind: "lookup" },
      { kind: "found", requestId: 1, candidate },
      { kind: "send" },
    ]);

    const result = runEffectReducer(invitationReducer, sending.state, {
      kind: "sendFailed",
      error: "conflict",
      recipientChanged: true,
    });

    expect(result.effects).toEqual([{ kind: "focusEmail" }]);
    expect(result.state).toEqual({
      phase: "editing",
      requestId: 1,
      draft: { email: "alex@example.com", role: "owner" },
      fieldError: "recipientChanged",
    });
  });

  it("drops the stale confirmation when the recipient no longer exists on send", () => {
    const sending = runEffectSequence(invitationReducer, initialInvitation, [
      { kind: "editEmail", email: "alex@example.com" },
      { kind: "editRole", role: "editor" },
      { kind: "lookup" },
      { kind: "found", requestId: 1, candidate },
      { kind: "send" },
    ]);

    const result = runEffectReducer(invitationReducer, sending.state, {
      kind: "sendFailed",
      error: "missing",
      notFound: true,
    });

    expect(result.effects).toEqual([{ kind: "focusEmail" }]);
    expect(result.state).toEqual({
      phase: "editing",
      requestId: 1,
      draft: { email: "alex@example.com", role: "editor" },
      fieldError: "notFound",
    });
  });

  it("keeps the confirmation after any other send failure", () => {
    const sending = runEffectSequence(invitationReducer, initialInvitation, [
      { kind: "editEmail", email: "alex@example.com" },
      { kind: "lookup" },
      { kind: "found", requestId: 1, candidate },
      { kind: "send" },
    ]);

    const result = runEffectReducer(invitationReducer, sending.state, {
      kind: "sendFailed",
      error: "offline",
    });

    expect(result.effects).toEqual([{ kind: "reportError", error: "offline" }]);
    expect(result.state).toMatchObject({ phase: "confirming", candidate });
  });

  it.each([
    { kind: "found", requestId: 1, candidate },
    { kind: "lookupFailed", requestId: 1, notFound: true, error: "missing" },
    { kind: "lookupFailed", requestId: 1, notFound: false, error: "offline" },
  ] as const)(
    "ignores late $kind even during another lookup of the same address",
    (late) => {
      const next = runEffectSequence(invitationReducer, initialInvitation, [
        { kind: "editEmail", email: "alex@example.com" },
        { kind: "lookup" },
        { kind: "editRole", role: "owner" },
        { kind: "lookup" },
      ]);

      const result = runEffectReducer(invitationReducer, next.state, late);

      expect(result.state).toBe(next.state);
      expect(result.state).toMatchObject({ phase: "lookingUp", requestId: 2 });
      expect(result.effects).toEqual([]);
    },
  );

  it("reports a 403 lookup failure even after the draft changed", () => {
    const edited = runEffectSequence(invitationReducer, initialInvitation, [
      { kind: "editEmail", email: "alex@example.com" },
      { kind: "lookup" },
      { kind: "editEmail", email: "jamie@example.com" },
    ]);

    const result = runEffectReducer(invitationReducer, edited.state, {
      kind: "lookupFailed",
      requestId: 1,
      notFound: false,
      forbidden: true,
      error: "denied",
    });

    expect(result.effects).toEqual([{ kind: "reportError", error: "denied" }]);
    expect(result.state).toMatchObject({
      phase: "editing",
      draft: { email: "jamie@example.com", role: "viewer" },
    });
  });

  it.each([
    { kind: "editEmail", email: "jamie@example.com" },
    { kind: "editRole", role: "owner" },
    { kind: "back" },
  ] as const)("requires a new confirmation after $kind", (change) => {
    const confirmed = runEffectSequence(invitationReducer, initialInvitation, [
      { kind: "editEmail", email: "alex@example.com" },
      { kind: "lookup" },
      { kind: "found", requestId: 1, candidate },
    ]);

    const result = runEffectSequence(invitationReducer, confirmed.state, [
      change,
      { kind: "send" },
    ]);

    expect(result.state.phase).toBe("editing");
    expect(result.effects).toEqual([]);
  });
});
