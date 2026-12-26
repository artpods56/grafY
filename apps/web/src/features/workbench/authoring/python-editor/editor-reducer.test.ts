import { describe, expect, it } from "vitest";
import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";
import {
  canonicalManifest,
  editorReducer,
  initialEditor,
} from "./editor-reducer";

const manifest = canonicalManifest({ inputs: [], outputs: [] });
const source = { code: "original", sha256: "hash", manifest };
const head = { sequence: 1, room_epoch: "epoch" };
const initial = initialEditor(source, head);
const result = {
  code: "revised",
  code_sha256: "next",
  sequence: 2,
  room_epoch: "epoch",
  ports: { inputs: [], outputs: [] },
  diff: {
    added_inputs: ["text"],
    removed_inputs: [],
    added_outputs: [],
    removed_outputs: [],
    affected_edges: [
      {
        direction: "input",
        port: "old",
        new_port: null,
        id: "edge",
        action: "broken",
      },
    ],
  },
} as const;
const diagnostics = [
  {
    line: 2,
    column: 5,
    message: "Check this type",
    code: "unsupported_annotation",
  },
];

describe("Python authoring", () => {
  it("previews the draft without changing the saved code and discards obsolete diagnostics on edit", () => {
    const draft = { ...initial, draftCode: "draft", isDirty: true };

    const preview = runEffectReducer(editorReducer, draft, { kind: "preview" });

    expect(preview.state.phase).toBe("previewing");
    expect(preview.effects).toEqual([
      { kind: "preview", requestId: 1, code: "draft" },
    ]);

    const response = runEffectReducer(editorReducer, preview.state, {
      kind: "previewed",
      requestId: 1,
      result: { ...result, valid: false, diagnostics },
    });

    expect(response.state.appliedCode).toBe("original");
    expect(response.state.previewResult?.diff.affected_edges).toEqual(
      result.diff.affected_edges,
    );
    expect(response.state.diagnostics).toEqual(diagnostics);

    const edited = runEffectReducer(editorReducer, response.state, {
      kind: "edit",
      code: "revised",
    });

    expect(edited.state.previewResult).toBeNull();
    expect(edited.state.diagnostics).toEqual([]);
  });

  it("applies once while busy and clears dirty and stale state on acceptance", () => {
    const draft = runEffectSequence(editorReducer, initial, [
      { kind: "hash", code: "original", sha256: "different" },
      { kind: "edit", code: "revised" },
    ]);

    expect(draft.state.isDirty).toBe(true);
    expect(draft.state.isStaleSignature).toBe(true);

    const saving = runEffectSequence(editorReducer, draft.state, [
      { kind: "apply" },
      { kind: "apply" },
    ]);

    expect(saving.state.phase).toBe("applying");
    expect(saving.effects).toEqual([
      { kind: "apply", requestId: 1, code: "revised" },
    ]);

    const saved = runEffectReducer(editorReducer, saving.state, {
      kind: "applied",
      requestId: 1,
      result,
    });

    expect(saved.state).toMatchObject({
      appliedSha256: "next",
      appliedCode: "revised",
      draftCode: "revised",
      phase: "idle",
      isDirty: false,
      isStaleSignature: false,
    });
  });

  it("keeps a rejected draft until Revert", () => {
    const failed = runEffectSequence(editorReducer, initial, [
      { kind: "edit", code: "broken" },
      { kind: "apply" },
      {
        kind: "failed",
        requestId: 1,
        message: "Invalid",
        diagnostics,
        conflict: false,
      },
    ]);

    expect(failed.state).toMatchObject({
      draftCode: "broken",
      error: "Invalid",
      diagnostics,
    });

    const reverted = runEffectReducer(editorReducer, failed.state, {
      kind: "revert",
    });

    expect(reverted.state).toEqual({ ...initial, requestId: 1 });
    expect(reverted.effects).toEqual([]);
  });

  it("keeps the draft on conflict and requires another preview before retry", () => {
    const conflict = runEffectSequence(editorReducer, initial, [
      { kind: "edit", code: "local" },
      { kind: "apply" },
      {
        kind: "failed",
        requestId: 1,
        message: "Changed",
        diagnostics: [],
        conflict: true,
      },
      {
        kind: "sync",
        head: { ...head, sequence: 2 },
        source: { manifest, code: "remote", sha256: "remote" },
      },
    ]);

    const blocked = runEffectReducer(editorReducer, conflict.state, {
      kind: "apply",
    });

    expect(blocked.state).toMatchObject({
      appliedCode: "remote",
      draftCode: "local",
      conflict: true,
      isDirty: true,
    });
    expect(blocked.effects).toEqual([]);

    const retry = runEffectSequence(editorReducer, blocked.state, [
      { kind: "preview" },
      {
        kind: "previewed",
        requestId: 2,
        result: { ...result, valid: true, diagnostics: [] },
      },
      { kind: "apply" },
    ]);

    expect(retry.effects.at(-1)).toEqual({
      kind: "apply",
      requestId: 3,
      code: "local",
      previewHead: { sequence: 2, room_epoch: "epoch" },
    });
  });

  it("discards the preview if a collaborator changes the code in flight", () => {
    const preview = runEffectSequence(editorReducer, initial, [
      { kind: "edit", code: "draft" },
      { kind: "preview" },
    ]);

    const updated = runEffectSequence(editorReducer, preview.state, [
      {
        kind: "sync",
        head: { ...head, sequence: 2 },
        source: { manifest, code: "remote", sha256: "other" },
      },
      {
        kind: "previewed",
        requestId: 1,
        result: { ...result, valid: true, diagnostics: [] },
      },
    ]);

    expect(updated.state).toMatchObject({
      phase: "idle",
      conflict: true,
      draftCode: "draft",
      appliedCode: "remote",
      previewResult: null,
    });
  });

  it.each(["input", "output"] as const)(
    "tracks a %s rename and uses the server's rewritten source",
    (direction) => {
      const rename = { direction, old_name: "text", new_name: "message" };

      const pending = runEffectSequence(editorReducer, initial, [
        { kind: "expand", open: true },
        { kind: "editRename", rename },
        { kind: "rename", rename },
      ]);

      expect(pending.state).toMatchObject({
        pendingRenames: [rename],
        phase: "renaming",
      });
      expect(pending.effects).toEqual([
        { kind: "rename", requestId: 1, rename },
      ]);

      const accepted = runEffectReducer(editorReducer, pending.state, {
        kind: "applied",
        requestId: 1,
        result,
      });

      expect(accepted.state).toMatchObject({
        pendingRenames: [],
        expanded: true,
        draftCode: "revised",
      });
    },
  );
});

describe("Python editor collaboration", () => {
  const submitted = { code: result.code, sha256: result.code_sha256, manifest };
  const peer = { code: "peer", sha256: "peer-hash", manifest };
  const rename = {
    direction: "input",
    old_name: "text",
    new_name: "message",
  } as const;

  it.each([submitted.code, "next edit", source.code])(
    "keeps the accepted code and draft %s while the canvas catches up at the same sequence",
    (code) => {
      const acceptedHead = { ...head, sequence: result.sequence };
      const accepted = runEffectSequence(editorReducer, initial, [
        { kind: "edit", code: submitted.code },
        { kind: "apply" },
        { kind: "edit", code },
        { kind: "applied", requestId: 1, result },
      ]);

      expect(accepted.state).toMatchObject({
        appliedCode: submitted.code,
        draftCode: code,
        isDirty: code !== submitted.code,
        conflict: false,
        error: null,
      });

      const lagging = runEffectReducer(editorReducer, accepted.state, {
        kind: "sync",
        source,
        head: acceptedHead,
      });

      expect(lagging.state).toBe(accepted.state);

      const caughtUp = runEffectReducer(editorReducer, lagging.state, {
        kind: "sync",
        source: submitted,
        head: acceptedHead,
      });

      expect(caughtUp.state).toBe(accepted.state);
    },
  );

  it.each([
    { ...head, sequence: 3 },
    { room_epoch: "replacement", sequence: 0 },
  ])(
    "accepts a peer edit at $room_epoch sequence $sequence after apply",
    (nextHead) => {
      const accepted = runEffectSequence(editorReducer, initial, [
        { kind: "edit", code: submitted.code },
        { kind: "apply" },
        { kind: "applied", requestId: 1, result },
      ]);

      const updated = runEffectSequence(editorReducer, accepted.state, [
        { kind: "sync", source: submitted, head: nextHead },
        { kind: "sync", source: peer, head: nextHead },
      ]);

      expect(updated.state).toMatchObject({
        appliedCode: peer.code,
        draftCode: peer.code,
        isDirty: false,
        conflict: false,
      });
    },
  );

  it("keeps the peer edit when the apply response follows both room updates", () => {
    const saving = runEffectSequence(editorReducer, initial, [
      { kind: "edit", code: submitted.code },
      { kind: "apply" },
    ]);

    const updated = runEffectSequence(editorReducer, saving.state, [
      { kind: "sync", source: submitted, head: { ...head, sequence: 2 } },
      { kind: "sync", source: peer, head: { ...head, sequence: 3 } },
      { kind: "applied", requestId: 1, result },
    ]);

    expect(updated.state).toMatchObject({
      phase: "idle",
      appliedCode: peer.code,
      draftCode: peer.code,
      appliedSha256: peer.sha256,
      syncedHead: { ...head, sequence: 3 },
      isDirty: false,
      previewResult: null,
    });
  });

  it("keeps a replacement room's code even when its sequence restarted", () => {
    const renaming = runEffectSequence(editorReducer, initial, [
      { kind: "editRename", rename },
      { kind: "rename", rename },
    ]);

    const updated = runEffectSequence(editorReducer, renaming.state, [
      {
        kind: "sync",
        source: peer,
        head: { room_epoch: "replacement", sequence: 0 },
      },
      { kind: "applied", requestId: 1, result },
    ]);

    expect(updated.state).toMatchObject({
      phase: "idle",
      draftCode: peer.code,
      appliedCode: peer.code,
      pendingRenames: [],
    });
  });

  it("surfaces a rename conflict after a peer edit", () => {
    const renaming = runEffectSequence(editorReducer, initial, [
      { kind: "editRename", rename },
      { kind: "rename", rename },
    ]);

    const updated = runEffectReducer(editorReducer, renaming.state, {
      kind: "sync",
      source: peer,
      head: { ...head, sequence: 2 },
    });

    expect(updated.state).toMatchObject({
      phase: "renaming",
      requestId: 1,
      pendingRenames: [rename],
    });

    const rejected = runEffectReducer(editorReducer, updated.state, {
      kind: "failed",
      requestId: 1,
      conflict: true,
      message: "The Project changed.",
      diagnostics: [],
    });

    expect(rejected.state).toMatchObject({
      phase: "idle",
      appliedCode: peer.code,
      draftCode: peer.code,
      conflict: true,
      error: "The Project changed.",
    });
  });

  it.each(["next edit", source.code])(
    "preserves edits to %s made during apply",
    (code) => {
      const saving = runEffectSequence(editorReducer, initial, [
        { kind: "edit", code: submitted.code },
        { kind: "apply" },
      ]);

      const edited = runEffectSequence(editorReducer, saving.state, [
        { kind: "edit", code },
        { kind: "sync", source: submitted, head: { ...head, sequence: 2 } },
        { kind: "applied", requestId: 1, result },
      ]);

      expect(edited.state).toMatchObject({
        phase: "idle",
        appliedCode: submitted.code,
        draftCode: code,
        isDirty: true,
        conflict: false,
        previewResult: null,
      });
    },
  );

  it("ignores an earlier request's success and failure during a retry", () => {
    const retry = runEffectSequence(editorReducer, initial, [
      { kind: "apply" },
      {
        kind: "failed",
        requestId: 1,
        message: "Retry",
        conflict: false,
        diagnostics: [],
      },
      { kind: "apply" },
    ]);

    const updated = runEffectSequence(editorReducer, retry.state, [
      { kind: "applied", requestId: 1, result },
      {
        kind: "failed",
        requestId: 1,
        message: "Old failure",
        conflict: true,
        diagnostics: [],
      },
    ]);

    expect(updated.state).toBe(retry.state);
    expect(updated.state.requestId).toBe(2);
  });
});

describe("Python signature checks", () => {
  const input = {
    name: "text",
    artifact_type: { id: "scalar.text", schema_version: 1 },
    required: true,
    shape: "one",
  } as const;
  const preview = {
    ...result,
    code_sha256: source.sha256,
    valid: true,
    diagnostics: [],
    ports: { inputs: [input], outputs: [] },
  };

  it("keeps a client hash mismatch when the preview manifest matches", () => {
    const saved = { ...source, manifest: canonicalManifest(preview.ports) };
    const hashed = runEffectReducer(editorReducer, initialEditor(saved, head), {
      kind: "hash",
      code: saved.code,
      sha256: "different",
    });

    const checked = runEffectSequence(editorReducer, hashed.state, [
      { kind: "preview" },
      { kind: "previewed", requestId: 1, result: preview },
    ]);

    expect(checked.state.isStaleSignature).toBe(true);
  });

  it("retains manifest drift when the matching client hash arrives last", () => {
    const checked = runEffectSequence(editorReducer, initial, [
      { kind: "preview" },
      { kind: "previewed", requestId: 1, result: preview },
    ]);

    expect(checked.state.isStaleSignature).toBe(true);

    const hashed = runEffectReducer(editorReducer, checked.state, {
      kind: "hash",
      code: source.code,
      sha256: source.sha256,
    });

    expect(hashed.state.isStaleSignature).toBe(true);
  });

  it("compares the latest saved manifest with the preview even when only key order changed", () => {
    const reordered = {
      outputs: [],
      inputs: [
        {
          shape: "one",
          required: true,
          name: "text",
          artifact_type: { schema_version: 1, id: "scalar.text" },
        },
      ],
    };
    const saved = { ...source, manifest: canonicalManifest(reordered) };

    const checked = runEffectSequence(
      editorReducer,
      initialEditor(saved, head),
      [
        { kind: "preview" },
        { kind: "previewed", requestId: 1, result: preview },
      ],
    );

    expect(checked.state.isStaleSignature).toBe(false);

    const tampered = runEffectReducer(editorReducer, checked.state, {
      kind: "sync",
      head: { ...head, sequence: 3 },
      source,
    });

    expect(tampered.state.isStaleSignature).toBe(true);

    const restored = runEffectReducer(editorReducer, tampered.state, {
      kind: "sync",
      head: { ...head, sequence: 4 },
      source: saved,
    });

    expect(restored.state.isStaleSignature).toBe(false);
  });

  it("does not compare an unrelated draft's preview with the saved manifest", () => {
    const draft = runEffectSequence(editorReducer, initial, [
      { kind: "edit", code: "draft" },
      { kind: "preview" },
    ]);

    const checked = runEffectReducer(editorReducer, draft.state, {
      kind: "previewed",
      requestId: 1,
      result: { ...preview, code_sha256: "draft" },
    });

    expect(checked.state.isStaleSignature).toBe(false);
  });
});
