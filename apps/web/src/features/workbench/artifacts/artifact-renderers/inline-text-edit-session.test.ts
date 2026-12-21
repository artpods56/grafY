import { describe, expect, it } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import {
  INITIAL_INLINE_TEXT_EDIT_SESSION,
  inlineTextBase,
  inlineTextPayloadField,
  isInlineEditableTextArtifact,
  isInlineTextDirty,
  reduceInlineTextEditSession,
  type InlineTextSaveEffect,
} from "./inline-text-edit-session";

function textRef(
  artifactId = "art-1",
  artifactType = "scalar.text",
  schemaVersion = 1,
): ArtifactRef {
  return {
    artifact_id: artifactId,
    artifact_type: artifactType,
    schema_version: schemaVersion,
  };
}

describe("isInlineEditableTextArtifact", () => {
  it("matches scalar.text@1 and text.markdown@1 only", () => {
    expect(isInlineEditableTextArtifact(textRef("a", "scalar.text", 1))).toBe(
      true,
    );
    expect(isInlineEditableTextArtifact(textRef("a", "text.markdown", 1))).toBe(
      true,
    );
    expect(isInlineEditableTextArtifact(textRef("a", "scalar.text", 2))).toBe(
      false,
    );
    expect(isInlineEditableTextArtifact(textRef("a", "json.raw", 1))).toBe(
      false,
    );
  });
});

describe("inlineTextPayloadField", () => {
  it("uses markdown for text.markdown and value for scalar.text", () => {
    expect(inlineTextPayloadField("text.markdown")).toBe("markdown");
    expect(inlineTextPayloadField("scalar.text")).toBe("value");
  });
});

describe("reduceInlineTextEditSession", () => {
  it("distinguishes an empty saved document from an unrelated pending load", () => {
    const saved = {
      kind: "idle",
      lastSaved: { artifactId: "b", text: "" },
    } as const;

    const matching = inlineTextBase(saved, "b", null);
    const pending = inlineTextBase(saved, "a", null);

    expect(matching).toBe("");
    expect(pending).toBeNull();
  });

  it("never saves an existing draft against a replacement artifact", () => {
    const effects: InlineTextSaveEffect[] = [];
    const editing = reduceInlineTextEditSession(
      INITIAL_INLINE_TEXT_EDIT_SESSION,
      { type: "change", artifactId: "a", initialText: "before", text: "after" },
      (effect) => effects.push(effect),
    );

    const next = reduceInlineTextEditSession(
      editing,
      { type: "save", workspaceId: "ws", artifact: textRef("b") },
      (effect) => effects.push(effect),
    );

    expect(next).toBe(editing);
    expect(effects).toEqual([]);
  });

  it("edits, saves with the right payload field, and retains lastSaved until synced", () => {
    const effects: InlineTextSaveEffect[] = [];
    const exec = (effect: InlineTextSaveEffect) => {
      effects.push(effect);
    };

    let state = reduceInlineTextEditSession(
      INITIAL_INLINE_TEXT_EDIT_SESSION,
      {
        type: "change",
        artifactId: "art-1",
        initialText: "Original text",
        text: "Updated text",
      },
      exec,
    );
    expect(state.kind).toBe("editing");
    expect(isInlineTextDirty(state)).toBe(true);

    const ref = textRef("art-1", "scalar.text");
    state = reduceInlineTextEditSession(
      state,
      { type: "save", workspaceId: "ws-1", artifact: ref },
      exec,
    );
    expect(state.kind).toBe("saving");
    expect(effects).toHaveLength(1);
    expect(effects[0]).toEqual({
      workspaceId: "ws-1",
      artifact: ref,
      payload: { value: "Updated text" },
    });

    state = reduceInlineTextEditSession(
      state,
      { type: "saved", effect: effects[0]!, nextArtifactId: "art-2" },
      exec,
    );
    expect(state).toEqual({
      kind: "idle",
      lastSaved: { artifactId: "art-2", text: "Updated text" },
    });

    state = reduceInlineTextEditSession(
      state,
      { type: "synced", artifactId: "art-2" },
      exec,
    );
    expect(state).toEqual(INITIAL_INLINE_TEXT_EDIT_SESSION);
  });

  it("uses markdown payload field for text.markdown artifacts", () => {
    const effects: InlineTextSaveEffect[] = [];
    let state = reduceInlineTextEditSession(
      INITIAL_INLINE_TEXT_EDIT_SESSION,
      { type: "start", artifactId: "md-1", text: "# Title" },
      (effect) => effects.push(effect),
    );
    state = reduceInlineTextEditSession(
      state,
      {
        type: "change",
        artifactId: "md-1",
        initialText: "# Title",
        text: "# Updated",
      },
      (effect) => effects.push(effect),
    );
    reduceInlineTextEditSession(
      state,
      {
        type: "save",
        workspaceId: "ws-1",
        artifact: textRef("md-1", "text.markdown"),
      },
      (effect) => effects.push(effect),
    );
    expect(effects[0]?.payload).toEqual({ markdown: "# Updated" });
  });

  it("does not emit a save effect when text is unchanged", () => {
    const effects: InlineTextSaveEffect[] = [];
    const started = reduceInlineTextEditSession(
      INITIAL_INLINE_TEXT_EDIT_SESSION,
      { type: "start", artifactId: "art-1", text: "Same" },
      (effect) => effects.push(effect),
    );
    const saved = reduceInlineTextEditSession(
      started,
      { type: "save", workspaceId: "ws-1", artifact: textRef("art-1") },
      (effect) => effects.push(effect),
    );
    expect(effects).toHaveLength(0);
    expect(saved).toEqual(INITIAL_INLINE_TEXT_EDIT_SESSION);
  });

  it("preserves the draft and surfaces an error when saving fails", () => {
    const effects: InlineTextSaveEffect[] = [];
    const edited = reduceInlineTextEditSession(
      INITIAL_INLINE_TEXT_EDIT_SESSION,
      {
        type: "change",
        artifactId: "art-1",
        initialText: "Before",
        text: "After",
      },
      (effect) => effects.push(effect),
    );
    const saving = reduceInlineTextEditSession(
      edited,
      { type: "save", workspaceId: "ws-1", artifact: textRef("art-1") },
      (effect) => effects.push(effect),
    );
    const failed = reduceInlineTextEditSession(
      saving,
      {
        type: "save_failed",
        effect: effects[0]!,
        message: "Network offline",
      },
      (effect) => effects.push(effect),
    );
    expect(failed).toEqual({
      kind: "editing",
      artifactId: "art-1",
      initialText: "Before",
      draftText: "After",
      error: "Network offline",
    });
  });

  it("reverts to idle on cancel", () => {
    const edited = reduceInlineTextEditSession(
      INITIAL_INLINE_TEXT_EDIT_SESSION,
      {
        type: "change",
        artifactId: "art-1",
        initialText: "Before",
        text: "After",
      },
      () => undefined,
    );
    const cancelled = reduceInlineTextEditSession(
      edited,
      { type: "cancel" },
      () => undefined,
    );
    expect(cancelled).toEqual(INITIAL_INLINE_TEXT_EDIT_SESSION);
  });
});

it("passes an explicit JSON object to the save effect without wrapping it", () => {
  const effects: InlineTextSaveEffect[] = [];
  const exec = (effect: InlineTextSaveEffect) => effects.push(effect);
  const artifact = textRef("json-1", "json.raw");
  const state = reduceInlineTextEditSession(
    INITIAL_INLINE_TEXT_EDIT_SESSION,
    {
      type: "change",
      artifactId: artifact.artifact_id,
      initialText: "{}",
      text: '{"data":"[1,2]"}',
    },
    exec,
  );
  reduceInlineTextEditSession(
    state,
    {
      type: "save",
      workspaceId: "ws",
      artifact,
      payload: { data: "[1,2]" },
    },
    exec,
  );
  expect(effects).toEqual([
    { artifact, workspaceId: "ws", payload: { data: "[1,2]" } },
  ]);
});
