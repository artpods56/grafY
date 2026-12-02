import { describe, expect, it } from "vitest";

import type { Credential } from "@/lib/api";
import { runEffectReducer } from "@/lib/state/effect-reducer";

import {
  credentialActionReducer,
  type CredentialActionState,
} from "./credential-action-state";
import { credentialFormReducer } from "./credential-form-state";
import { credentialListReducer } from "./credential-list-state";

const workspaceId = "workspace-1";

describe("credentialFormReducer", () => {
  it("saves once, keeps an unreachable key's way to save anyway, and drops it on an edit", () => {
    const body = {
      provider_kind: "mistral",
      label: "Mistral",
      value: "k",
      verify: true,
      verify_config: {},
      save_if_unverified: false,
    };
    const saving = runEffectReducer(
      credentialFormReducer,
      { kind: "editing" },
      { kind: "submit", workspaceId, body },
    );
    expect(saving.state).toEqual({ kind: "saving" });
    expect(saving.effects).toEqual([{ kind: "save", workspaceId, body }]);
    // A second press while the first is in flight does nothing.
    const again = runEffectReducer(credentialFormReducer, saving.state, {
      kind: "submit",
      workspaceId,
      body,
    });
    expect(again.state).toBe(saving.state);
    expect(again.effects).toEqual([]);
    expect(
      runEffectReducer(credentialFormReducer, saving.state, { kind: "close" })
        .state,
    ).toBe(saving.state);
    const failed = runEffectReducer(credentialFormReducer, saving.state, {
      kind: "reject",
      message: "No answer.",
      canSave: true,
    }).state;
    expect(failed).toEqual({
      kind: "failed",
      message: "No answer.",
      canSave: true,
    });
    expect(
      runEffectReducer(credentialFormReducer, failed, { kind: "edit" }).state,
    ).toEqual({ kind: "editing" });
  });

  it("walks provider → key and back, skipping the provider step when there is no choice", () => {
    const step = (
      state: Parameters<typeof credentialFormReducer>[0],
      action: Parameters<typeof credentialFormReducer>[1],
    ) => runEffectReducer(credentialFormReducer, state, action).state;
    const closed = { kind: "closed" } as const;
    expect(step(closed, { kind: "open", choose: false })).toEqual({
      kind: "editing",
    });
    const choosing = step(closed, { kind: "open", choose: true });
    expect(choosing).toEqual({ kind: "choosing" });
    const editing = step(choosing, { kind: "choose" });
    expect(editing).toEqual({ kind: "editing" });
    expect(step(editing, { kind: "change-provider" })).toEqual({
      kind: "choosing",
    });
    expect(
      step(
        { kind: "failed", message: "No.", canSave: false },
        { kind: "change-provider" },
      ),
    ).toEqual({ kind: "choosing" });
    // A request in flight keeps the form where it is.
    const saving = { kind: "saving" } as const;
    expect(step(saving, { kind: "change-provider" })).toBe(saving);
    expect(step(saving, { kind: "open", choose: true })).toBe(saving);
  });

  it("holds the saved credential once the save resolves", () => {
    const saved = { id: "c", label: "Key" } as Credential;
    expect(
      runEffectReducer(
        credentialFormReducer,
        { kind: "saving" },
        { kind: "resolve", saved },
      ).state,
    ).toEqual({ kind: "saved", saved });
  });
});

describe("credentialListReducer", () => {
  it("deletes only after a confirm for the same row", () => {
    const asked = runEffectReducer(
      credentialListReducer,
      { kind: "idle" },
      { kind: "ask-delete", id: "a" },
    );
    expect(asked.effects).toEqual([]);
    expect(
      runEffectReducer(credentialListReducer, asked.state, {
        kind: "confirm-delete",
        id: "b",
      }).effects,
    ).toEqual([]);
    const confirmed = runEffectReducer(credentialListReducer, asked.state, {
      kind: "confirm-delete",
      id: "a",
    });
    expect(confirmed.effects).toEqual([{ kind: "delete", id: "a" }]);
    expect(confirmed.state).toEqual({
      kind: "busy",
      id: "a",
      operation: "delete",
    });
  });

  it("reopens a rejected edit with its failure", () => {
    const body = {
      label: null,
      value: "k",
      verify: true,
      save_if_unverified: false,
    };
    const busy = runEffectReducer(
      credentialListReducer,
      { kind: "editing", id: "a" },
      { kind: "submit-edit", id: "a", body },
    );
    expect(busy.effects).toEqual([{ kind: "update", id: "a", body }]);
    expect(
      runEffectReducer(credentialListReducer, busy.state, {
        kind: "failed",
        id: "a",
        message: "Unreachable.",
        canSave: true,
      }).state,
    ).toEqual({
      kind: "editing",
      id: "a",
      failure: { message: "Unreachable.", canSave: true },
    });
  });

  it("says a re-verify's outcome under its row", () => {
    const busy = runEffectReducer(
      credentialListReducer,
      { kind: "idle" },
      { kind: "verify", id: "a" },
    ).state;
    expect(
      runEffectReducer(credentialListReducer, busy, {
        kind: "edit",
        id: "b",
      }).state,
    ).toBe(busy);
    expect(
      runEffectReducer(credentialListReducer, busy, {
        kind: "done",
        id: "a",
        tone: "success",
        message: "Verified.",
      }).state,
    ).toEqual({
      kind: "idle",
      notice: { id: "a", tone: "success", message: "Verified." },
    });
  });
});

describe("credentialActionReducer", () => {
  it("keeps the id an answer belongs to, so it is drawn on that row", () => {
    const reducer = credentialActionReducer<string>;
    const idle: CredentialActionState = { kind: "idle" };
    const pending = runEffectReducer(reducer, idle, {
      kind: "start",
      id: "verify:credential:a",
      operation: "verify",
    });
    expect(pending.state).toEqual({
      kind: "pending",
      id: "verify:credential:a",
    });
    expect(pending.effects).toEqual([{ kind: "execute", operation: "verify" }]);
    const outcome = {
      label: "Verified",
      message: "42 models available",
      tone: "success",
    } as const;
    expect(
      runEffectReducer(reducer, pending.state, {
        kind: "resolve",
        outcome,
      }).state,
    ).toEqual({ kind: "complete", id: "verify:credential:a", outcome });
    expect(
      runEffectReducer(reducer, pending.state, {
        kind: "reject",
        label: "Server error",
        message: "No answer.",
      }).state,
    ).toEqual({
      kind: "failed",
      id: "verify:credential:a",
      label: "Server error",
      message: "No answer.",
    });
    // A pick that says nothing leaves the row as it now is.
    expect(
      runEffectReducer(reducer, pending.state, {
        kind: "resolve",
      }).state,
    ).toEqual({ kind: "idle" });
  });
});
