import { describe, expect, it, vi } from "vitest";
import {
  INITIAL_INLINE_SCHEMA_EDIT_SESSION,
  reduceInlineSchemaEditSession,
  type InlineSchemaEditAction,
} from "./inline-schema-edit-session";

const artifact = {
  artifact_id: "schema",
  artifact_type: "json.schema",
  schema_version: 1,
};
const start = (
  schemaText = '{"type":"object","properties":{"old":{"type":"string"}}}',
) =>
  reduceInlineSchemaEditSession(
    INITIAL_INLINE_SCHEMA_EDIT_SESSION,
    {
      type: "start",
      artifactId: artifact.artifact_id,
      schemaText,
    },
    vi.fn(),
  );
const save: InlineSchemaEditAction = {
  type: "save",
  workspaceId: "workspace",
  artifact,
};
const rename: InlineSchemaEditAction = {
  type: "edit",
  action: { type: "field-rename", id: "/properties/old", name: "new" },
};

describe("inline schema session", () => {
  it("refuses invalid drafts and exits without writing a clean save", () => {
    const exec = vi.fn();
    const session = start();
    const invalid = reduceInlineSchemaEditSession(
      session,
      {
        type: "edit",
        action: { type: "field-add", id: "new" },
      },
      exec,
    );
    expect(reduceInlineSchemaEditSession(invalid, save, exec)).toBe(invalid);
    expect(reduceInlineSchemaEditSession(session, save, exec)).toEqual(
      INITIAL_INLINE_SCHEMA_EDIT_SESSION,
    );
    expect(exec).not.toHaveBeenCalled();
  });

  it("keeps the draft and error after failure and retries the same value", () => {
    const exec = vi.fn();
    const edit = reduceInlineSchemaEditSession(start(), rename, exec);
    expect(exec).not.toHaveBeenCalled();
    const saving = reduceInlineSchemaEditSession(edit, save, exec);
    if (saving.kind !== "saving") throw new Error("Expected a save effect");
    const payload = {
      value: '{"type":"object","properties":{"new":{"type":"string"}}}',
    };
    expect(exec).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "workspace",
      artifact,
      payload,
    });
    const failed = reduceInlineSchemaEditSession(
      saving,
      { type: "save_failed", effect: saving.effect, message: "Offline" },
      exec,
    );
    expect(failed).toMatchObject({ kind: "editing", error: "Offline" });
    expect(reduceInlineSchemaEditSession(failed, save, exec)).toMatchObject({
      kind: "saving",
      effect: { payload },
    });
    expect(
      reduceInlineSchemaEditSession(
        saving,
        { type: "saved", effect: saving.effect, nextArtifactId: "next" },
        exec,
      ),
    ).toEqual({
      kind: "idle",
      lastSaved: { artifactId: "next", schemaText: payload.value },
    });
  });

  it("starts advanced and invalid payloads in JSON and leaves Cancel local", () => {
    const exec = vi.fn();
    expect(start('{"type":"object","allOf":[]}')).toMatchObject({
      editor: { mode: "json" },
    });
    const invalid = start("broken");
    expect(invalid).toMatchObject({ editor: { mode: "json" } });
    expect(
      reduceInlineSchemaEditSession(invalid, { type: "cancel" }, exec),
    ).toBe(INITIAL_INLINE_SCHEMA_EDIT_SESSION);
    expect(exec).not.toHaveBeenCalled();
  });
});
