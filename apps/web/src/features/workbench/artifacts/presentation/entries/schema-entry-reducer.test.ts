import { describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import {
  initialSchemaEditorState,
  reduceSchemaEditor,
} from "../../editors/schema-editor-reducer";
import {
  SchemaDraftStore,
  initialSchemaEntrySession,
  reduceSchemaEntrySession,
  schemaEntryCanSave,
  schemaEntryDirty,
  schemaEntryStatus,
  type SchemaEntrySessionEffect,
} from "./schema-entry-reducer";

function format(field: string): string {
  return JSON.stringify({
    type: "object",
    properties: { [field]: { type: "string" } },
    required: [field],
  });
}

function ref(artifactId: string): ArtifactRef {
  return {
    artifact_id: artifactId,
    artifact_type: "json.schema",
    schema_version: 1,
  };
}

describe("schema-entry-reducer", () => {
  it("runs loading -> editing -> saving -> committed -> adopted save lifecycle", () => {
    const effects: SchemaEntrySessionEffect[] = [];
    const exec = (effect: SchemaEntrySessionEffect) => effects.push(effect);

    let state = initialSchemaEntrySession("art-a", null, null);
    expect(state.phase).toBe("loading");

    state = reduceSchemaEntrySession(
      state,
      {
        type: "card-sync",
        artifactId: "art-a",
        text: format("entry"),
        restoredDraft: null,
      },
      exec,
    );
    expect(state.phase).toBe("editing");
    expect(schemaEntryDirty(state)).toBe(false);
    expect(schemaEntryCanSave(state)).toBe(false);

    state = reduceSchemaEntrySession(
      state,
      {
        type: "edit",
        action: {
          type: "field-rename",
          id: "/properties/entry",
          name: "event",
        },
      },
      exec,
    );
    expect(schemaEntryDirty(state)).toBe(true);
    expect(schemaEntryCanSave(state)).toBe(true);
    expect(effects.at(-1)?.type).toBe("sync-draft");

    state = reduceSchemaEntrySession(
      state,
      { type: "save-requested", requestId: "req-1" },
      exec,
    );
    expect(state.phase).toBe("saving");
    expect(schemaEntryStatus(state)).toBe("Saving…");
    expect(effects.at(-1)).toMatchObject({
      type: "create-artifact",
      requestId: "req-1",
      baselineArtifactId: "art-a",
    });

    const created = ref("art-b");
    state = reduceSchemaEntrySession(
      state,
      { type: "save-created", requestId: "req-1", createdRef: created },
      exec,
    );
    expect(effects.at(-1)).toMatchObject({
      type: "commit-replace",
      requestId: "req-1",
      baselineArtifactId: "art-a",
      createdRef: created,
    });

    // Stale completion for another request is ignored.
    const unchanged = reduceSchemaEntrySession(
      state,
      {
        type: "save-committed",
        requestId: "req-stale",
        createdRef: ref("art-z"),
        result: { ok: true },
      },
      exec,
    );
    expect(unchanged).toBe(state);

    state = reduceSchemaEntrySession(
      state,
      {
        type: "save-committed",
        requestId: "req-1",
        createdRef: created,
        result: { ok: true },
      },
      exec,
    );
    expect(state.phase).toBe("editing");
    expect(schemaEntryDirty(state)).toBe(false);
    expect(effects.at(-1)).toEqual({
      type: "sync-draft",
      baselineArtifactId: "art-a",
      editor: null,
    });

    // When the card reflects the newly saved artifact, the session adopts it without resetting.
    state = reduceSchemaEntrySession(
      state,
      {
        type: "card-sync",
        artifactId: "art-b",
        text: null,
        restoredDraft: null,
      },
      exec,
    );
    expect(state.phase).toBe("editing");
    if (state.phase === "editing") {
      expect(state.baselineArtifactId).toBe("art-b");
      expect(state.savedAs).toBeNull();
    }
  });

  it("refuses commit and enters conflict when the card changes during an in-flight save", () => {
    const effects: SchemaEntrySessionEffect[] = [];
    const exec = (effect: SchemaEntrySessionEffect) => effects.push(effect);

    let state = initialSchemaEntrySession("art-a", format("entry"), null);
    state = reduceSchemaEntrySession(state, {
      type: "edit",
      action: { type: "field-rename", id: "/properties/entry", name: "event" },
    });
    state = reduceSchemaEntrySession(
      state,
      { type: "save-requested", requestId: "req-1" },
      exec,
    );

    // Collaborator replaces art-a with art-b while createArtifact is still pending.
    state = reduceSchemaEntrySession(state, {
      type: "card-sync",
      artifactId: "art-b",
      text: format("person"),
      restoredDraft: null,
    });
    effects.length = 0;

    state = reduceSchemaEntrySession(
      state,
      { type: "save-created", requestId: "req-1", createdRef: ref("art-c") },
      exec,
    );
    expect(effects).toEqual([]);
    expect(state.phase).toBe("conflict");
    expect(schemaEntryDirty(state)).toBe(true);
    expect(schemaEntryCanSave(state)).toBe(false);
    expect(schemaEntryStatus(state)).toBe(
      "This card now shows a different format.",
    );

    // Discarding loads the collaborator's format cleanly.
    state = reduceSchemaEntrySession(state, { type: "discard" }, exec);
    expect(state.phase).toBe("editing");
    expect(schemaEntryDirty(state)).toBe(false);
    if (state.phase === "editing") {
      expect(state.baselineArtifactId).toBe("art-b");
      expect(state.editor.baselineText).toBe(format("person"));
    }
  });

  it("keeps edits dirty and enters conflict when commit-replace rejects on live state", () => {
    const effects: SchemaEntrySessionEffect[] = [];
    const exec = (effect: SchemaEntrySessionEffect) => effects.push(effect);

    let state = initialSchemaEntrySession("art-a", format("entry"), null);
    state = reduceSchemaEntrySession(state, {
      type: "edit",
      action: { type: "field-rename", id: "/properties/entry", name: "event" },
    });
    state = reduceSchemaEntrySession(state, {
      type: "save-requested",
      requestId: "req-1",
    });
    state = reduceSchemaEntrySession(
      state,
      {
        type: "save-committed",
        requestId: "req-1",
        createdRef: ref("art-c"),
        result: { ok: false, reason: "conflict" },
      },
      exec,
    );
    expect(state.phase).toBe("conflict");
    expect(schemaEntryDirty(state)).toBe(true);
    expect(effects).toEqual([]);
  });

  it("keeps edits dirty with an error message when permissions were revoked mid-save", () => {
    let state = initialSchemaEntrySession("art-a", format("entry"), null);
    state = reduceSchemaEntrySession(state, {
      type: "edit",
      action: { type: "field-rename", id: "/properties/entry", name: "event" },
    });
    state = reduceSchemaEntrySession(state, {
      type: "save-requested",
      requestId: "req-1",
    });
    state = reduceSchemaEntrySession(state, {
      type: "save-committed",
      requestId: "req-1",
      createdRef: ref("art-c"),
      result: { ok: false, reason: "forbidden" },
    });
    expect(state.phase).toBe("editing");
    expect(schemaEntryDirty(state)).toBe(true);
    expect(schemaEntryStatus(state)).toBe(
      "You can no longer edit this format.",
    );
  });
});

describe("SchemaDraftStore", () => {
  it("isolates drafts across independent cards referencing the same artifact and cleans up on project switch", () => {
    const store = new SchemaDraftStore();
    const cardA = {
      workspaceId: "ws-1",
      projectId: "proj-1",
      graphId: "main",
      cardId: "card-a",
    };
    const cardB = {
      workspaceId: "ws-1",
      projectId: "proj-1",
      graphId: "main",
      cardId: "card-b",
    };
    const dirty = reduceSchemaEditor(
      initialSchemaEditorState(format("entry")),
      {
        type: "field-rename",
        id: "/properties/entry",
        name: "event",
      },
    );

    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const unsubA = store.subscribe(cardA, listenerA);
    const unsubB = store.subscribe(cardB, listenerB);

    store.set(cardA, "shared-art", dirty);
    expect(store.get(cardA, "shared-art")).toBe(dirty);
    expect(store.get(cardB, "shared-art")).toBeNull();
    expect(listenerA).toHaveBeenCalledWith({
      baselineArtifactId: "shared-art",
      editor: dirty,
    });
    expect(listenerB).not.toHaveBeenCalled();

    // Switching to another project prunes proj-1 drafts.
    store.pruneOtherProjects("ws-1", "proj-2");
    expect(store.get(cardA, "shared-art")).toBeNull();
    expect(listenerA).toHaveBeenLastCalledWith({
      baselineArtifactId: "shared-art",
      editor: null,
    });

    unsubA();
    unsubB();
  });
});
