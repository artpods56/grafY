import { describe, expect, it } from "vitest";

import type { ArtifactRef } from "@/lib/api";
import { parseLosslessJson, stringifyLosslessJson } from "@/lib/lossless-json";
import {
  tableEditorPayload,
  type TableEditorCell,
  type TableValueType,
} from "../editors/table-editor-reducer";
import {
  hasTableDateWarning,
  INITIAL_INLINE_TABLE_EDIT_SESSION,
  INLINE_TABLE_MAX_CELLS,
  INLINE_TABLE_TOO_LARGE,
  isInlineEditableTableArtifact,
  isInlineTableDirty,
  moveTableCursor,
  reduceInlineTableEditSession,
  tableMismatchCount,
  type InlineTableEditAction,
  type InlineTableEditSession,
  type InlineTableEffect,
  type TableEditTarget,
} from "./inline-table-edit-session";

const artifact: ArtifactRef = {
  artifact_id: "table-1",
  artifact_type: "table.data",
  schema_version: 1,
};
const start = {
  type: "start",
  workspaceId: "workspace-1",
  artifactId: artifact.artifact_id,
  seed: null,
} satisfies InlineTableEditAction;
const save = {
  type: "save",
  workspaceId: "workspace-1",
  artifact,
} satisfies InlineTableEditAction;
const sample = {
  columns: [
    { id: "name", title: "Name", value_type: "text" },
    { id: "count", title: "Count", value_type: "integer" },
  ],
  rows: [
    { name: "Alpha", count: 1 },
    { name: "Beta", count: 2 },
  ],
};
const firstCell = { kind: "cell", row: 0, col: 0 };

function session() {
  let state: InlineTableEditSession = INITIAL_INLINE_TABLE_EDIT_SESSION;
  const effects: InlineTableEffect[] = [];
  const send = (...actions: InlineTableEditAction[]) => {
    for (const action of actions) {
      state = reduceInlineTableEditSession(state, action, (effect) =>
        effects.push(effect),
      );
    }
    return state;
  };
  function editing() {
    if (state.kind !== "editing")
      throw new Error(`Expected editing, got ${state.kind}`);
    return state;
  }
  return { send, editing, effects };
}

function load(
  payload: Record<string, unknown> = sample,
  seed: TableEditTarget | null = null,
) {
  const running = session();
  running.send({ ...start, seed }, { type: "loaded", payload });
  return running;
}

function oneColumn(value_type: TableValueType, value: TableEditorCell) {
  return {
    columns: [{ id: "value", title: "Value", value_type }],
    rows: [{ value }, { value: null }],
  };
}

describe("inline table edit session", () => {
  it("only accepts version 1 table data", () => {
    expect(isInlineEditableTableArtifact(artifact)).toBe(true);
    expect(
      isInlineEditableTableArtifact({ ...artifact, schema_version: 2 }),
    ).toBe(false);
    expect(
      isInlineEditableTableArtifact({
        ...artifact,
        artifact_type: "scalar.text",
      }),
    ).toBe(false);
  });

  it("loads by Workspace and artifact, retries, and resolves a source-row seed", () => {
    const { send, editing, effects } = session();
    const seed = {
      kind: "cell",
      rowIndex: 300,
      columnId: "count",
    } satisfies TableEditTarget;
    expect(send({ ...start, seed })).toEqual({
      kind: "loading",
      artifactId: "table-1",
      seed,
    });
    expect(effects).toEqual([
      { kind: "load", workspaceId: "workspace-1", artifactId: "table-1" },
    ]);
    expect(send({ type: "load_failed", message: "Unavailable" })).toEqual({
      kind: "load_failed",
      artifactId: "table-1",
      seed,
      message: "Unavailable",
    });
    expect(send({ type: "retry", workspaceId: "workspace-1" })).toMatchObject({
      kind: "loading",
      seed,
    });
    expect(effects).toHaveLength(2);
    send({ type: "loaded", payload: sample });
    expect(editing().cursor).toEqual({ kind: "cell", row: 1, col: 1 });
    expect(editing().edit).toEqual({
      on: "cell",
      draft: { text: "2", error: null },
    });
    expect(
      load(sample, { kind: "header", columnId: "count" }).editing().cursor,
    ).toEqual({ kind: "header", col: 1 });
    expect(
      load(sample, {
        kind: "cell",
        rowIndex: 50,
        columnId: "missing",
      }).editing().cursor,
    ).toEqual(firstCell);
    expect(load({ ...sample, rows: [] }).editing().cursor).toEqual({
      kind: "header",
      col: 0,
    });
  });

  it("accepts exactly 5,000 cells and rejects larger tables without a retry", () => {
    const payload = (length: number) => ({
      ...sample,
      rows: Array.from({ length }, () => sample.rows[0]),
    });
    expect(
      load(payload(INLINE_TABLE_MAX_CELLS / 2)).editing().table.rows,
    ).toHaveLength(2500);
    const { send, effects } = load(payload(INLINE_TABLE_MAX_CELLS / 2 + 1));
    expect(send({ type: "retry", workspaceId: "workspace-1" })).toMatchObject({
      kind: "load_failed",
      message: INLINE_TABLE_TOO_LARGE,
    });
    expect(effects).toHaveLength(1);
    expect(send({ type: "cancel" })).toEqual({ kind: "idle" });
  });

  it("moves through headers and cells with arrows and wraps Tab in either direction", () => {
    const { send, editing } = load();
    send({ type: "move", dRow: -1, dCol: 0 });
    expect(editing().cursor).toEqual({ kind: "header", col: 0 });
    expect(
      moveTableCursor(editing().table, editing().cursor, 0, -1, true),
    ).toBeNull();
    send({ type: "move", dRow: 1, dCol: 0 });
    expect(editing().cursor).toEqual(firstCell);
    send({ type: "move", dRow: 0, dCol: -1, wrap: true });
    expect(editing().cursor).toEqual({ kind: "header", col: 1 });
    send({ type: "move", dRow: 0, dCol: 1, wrap: true });
    expect(editing().cursor).toEqual(firstCell);
    send({ type: "focus", cursor: { kind: "cell", row: 8, col: 9 } });
    expect(editing().cursor).toEqual({ kind: "cell", row: 1, col: 1 });
    expect(
      moveTableCursor(editing().table, editing().cursor, 0, 1, true),
    ).toBeNull();
    send({ type: "move", dRow: 0, dCol: 1, wrap: true });
    expect(editing().cursor).toEqual({ kind: "cell", row: 1, col: 1 });
  });

  it.each([
    {
      type: "integer",
      bad: "1.5",
      error: "Whole number expected",
      good: "-2",
      value: -2,
    },
    {
      type: "number",
      bad: "1e999",
      error: "JSON numbers must be finite",
      good: "1.5",
      value: 1.5,
    },
    {
      type: "decimal",
      bad: "0xff",
      error: "Number expected",
      good: "0.1234567890123456789",
      value: "0.1234567890123456789",
    },
    {
      type: "boolean",
      bad: "yes",
      error: "Use true or false",
      good: "false",
      value: false,
    },
    {
      type: "json",
      bad: '"plain string"',
      error: "JSON array or object expected",
      good: "[1]",
      value: [1],
    },
  ] satisfies {
    type: TableValueType;
    bad: string;
    error: string;
    good: string;
    value: TableEditorCell;
  }[])(
    "keeps a failed $type draft open, then commits the corrected value and moves",
    ({ type, bad, error, good, value }) => {
      const { send, editing } = load(oneColumn(type, null));
      send(
        { type: "begin_edit", replaceWith: bad },
        { type: "commit_edit", then: "down" },
      );
      expect(editing().cursor).toEqual(firstCell);
      expect(editing().edit?.draft).toMatchObject({ text: bad, error });
      expect(editing().table.rows[0]).toEqual({ value: null });
      send(
        { type: "draft", text: good },
        { type: "commit_edit", then: "down" },
      );
      expect(editing().edit).toBeNull();
      expect(editing().table.rows[0]).toEqual({ value });
      expect(editing().cursor).toEqual({ kind: "cell", row: 1, col: 0 });
      expect(tableMismatchCount(editing().table)).toBe(0);
    },
  );

  it("opens a value sheet for JSON, nested values, or text too long for a cell", () => {
    const json = load(oneColumn("json", { page: [1] }));
    json.send({ type: "begin_edit" });
    expect(json.editing().edit).toEqual({
      on: "sheet",
      draft: { as: "json", text: '{\n  "page": [\n    1\n  ]\n}', error: null },
    });
    json.send(
      { type: "draft", text: '{"unfinished":' },
      { type: "commit_edit", then: "right" },
    );
    expect(json.editing().edit?.draft).toMatchObject({
      error: expect.any(String),
    });
    json.send(
      { type: "draft", text: "[1e999]" },
      { type: "commit_edit", then: "down" },
    );
    expect(json.editing().edit?.draft).toMatchObject({
      error: "JSON numbers must be finite",
    });
    json.send(
      { type: "draft", text: " " },
      { type: "commit_edit", then: "stay" },
    );
    expect(json.editing().table.rows[0]).toEqual({ value: null });

    const mixed = load(oneColumn("mixed", [1]));
    mixed.send(
      { type: "begin_edit" },
      { type: "draft", text: '{"a":1}' },
      { type: "commit_edit", then: "stay" },
    );
    expect(mixed.editing().table.rows[0]).toEqual({ value: { a: 1 } });

    for (const value of ["First\nSecond", "x".repeat(121)]) {
      const text = load(oneColumn("text", value));
      text.send({ type: "begin_edit" });
      expect(text.editing().edit).toEqual({
        on: "sheet",
        draft: { as: "text", text: value, error: null },
      });
    }
    const pasted = load(oneColumn("text", ""));
    pasted.send(
      { type: "begin_edit" },
      { type: "draft", text: "First\nSecond" },
    );
    expect(pasted.editing().edit?.on).toBe("sheet");
  });

  it.each([
    "text",
    "date",
    "datetime",
    "unknown",
    "mixed",
  ] satisfies TableValueType[])(
    "commits free-form %s drafts and leaves invalid dates visible for correction",
    (type) => {
      const { send, editing } = load(oneColumn(type, null));
      send(
        { type: "begin_edit", replaceWith: "next week" },
        { type: "commit_edit", then: "stay" },
      );
      expect(editing().edit).toBeNull();
      expect(editing().table.rows[0]).toEqual({ value: "next week" });
      const temporal = type === "date" || type === "datetime";
      expect(hasTableDateWarning("next week", type)).toBe(temporal);
      expect(tableMismatchCount(editing().table)).toBe(temporal ? 1 : 0);
    },
  );

  it("flags impossible dates and preserves valid compact or extended ISO forms", () => {
    expect(
      tableMismatchCount(load(oneColumn("date", "2024-02-29")).editing().table),
    ).toBe(0);
    expect(
      tableMismatchCount(load(oneColumn("date", "2023-02-29")).editing().table),
    ).toBe(1);
    expect(
      tableMismatchCount(load(oneColumn("date", "20240229")).editing().table),
    ).toBe(0);
    expect(
      tableMismatchCount(
        load(oneColumn("datetime", "2024-02-29T12:45:00+01:00")).editing()
          .table,
      ),
    ).toBe(0);
    expect(
      tableMismatchCount(
        load(oneColumn("datetime", "2024-02-29T26:00")).editing().table,
      ),
    ).toBe(1);
  });

  it("toggles boolean cells, clears values, and keeps binary cells read-only", () => {
    const { send, editing } = load(oneColumn("boolean", null));
    send({ type: "toggle_boolean" });
    expect(editing().table.rows[0]).toEqual({ value: true });
    send({ type: "toggle_boolean" });
    expect(editing().table.rows[0]).toEqual({ value: false });
    send({ type: "clear_cell" });
    expect(editing().table.rows[0]).toEqual({ value: null });
    const binary = load(oneColumn("binary", "YQ=="));
    binary.send({ type: "begin_edit" }, { type: "clear_cell" });
    expect(binary.editing().edit).toBeNull();
    expect(binary.editing().table.rows[0]).toEqual({ value: "YQ==" });
  });

  it("inserts below the cursor, deletes rows, appends columns, and opens their title", () => {
    const { send, editing } = load();
    send({ type: "table", action: { type: "add-row" } });
    expect(editing().cursor).toEqual({ kind: "cell", row: 1, col: 0 });
    expect(editing().table.rows).toEqual([
      sample.rows[0],
      { name: null, count: null },
      sample.rows[1],
    ]);
    send({ type: "table", action: { type: "delete-row", row: 1 } });
    send({ type: "table", action: { type: "add-column" } });
    expect(editing().cursor).toEqual({ kind: "header", col: 2 });
    expect(editing().edit).toEqual({
      on: "header",
      draft: { title: "Column 3" },
    });
    send(
      { type: "draft", text: "Notes" },
      { type: "commit_edit", then: "stay" },
    );
    expect(editing().table.columns[2]).toEqual({
      id: "column_3",
      title: "Notes",
      value_type: "text",
    });
    send({ type: "table", action: { type: "add-row" } });
    expect(editing().cursor).toEqual({ kind: "cell", row: 2, col: 2 });
    send(
      { type: "table", action: { type: "delete-row", row: 2 } },
      {
        type: "table",
        action: { type: "delete-column", columnId: "column_3" },
      },
    );
    expect(editing().cursor).toEqual({ kind: "cell", row: 1, col: 1 });
    expect(tableEditorPayload(editing().table)).toEqual(sample);
  });

  it("closes a draft on undo and becomes clean again after undoing the only change", () => {
    const { send, editing, effects } = load();
    send({ type: "table", action: { type: "add-column" } });
    expect(isInlineTableDirty(editing().table)).toBe(true);
    send({ type: "draft", text: "Uncommitted rename" });
    send({ type: "table", action: { type: "undo" } }, save);
    expect(editing().edit).toBeNull();
    expect(isInlineTableDirty(editing().table)).toBe(false);
    expect(effects).toHaveLength(1);
  });

  it("leaves an opened JSON sheet untouched when it contains an exact large integer", () => {
    const original = '{"id":9007199254740993}';
    const value = parseLosslessJson(original) as TableEditorCell;
    const { send, editing } = load(oneColumn("mixed", value));
    send({ type: "begin_edit" });

    send({ type: "commit_edit", then: "stay" });

    expect(editing().edit).toBeNull();
    expect(editing().table.past).toHaveLength(0);
    expect(stringifyLosslessJson(editing().table.rows[0]?.value)).toBe(
      original,
    );
  });

  it("keeps an untouched large integer inside the edited JSON cell", () => {
    const original = '{"id":9007199254740993,"label":"a"}';
    const value = parseLosslessJson(original) as TableEditorCell;
    const { send, effects } = load(oneColumn("json", value));
    const text = '{"id":9007199254740993,"label":"b"}';

    send(
      { type: "begin_edit" },
      { type: "draft", text },
      { type: "commit_edit", then: "stay" },
      save,
    );

    const saved = effects[1];
    if (saved?.kind !== "save") throw new Error("Expected save effect");
    expect(stringifyLosslessJson(saved.payload.rows)).toContain(text);
  });

  it("blocks save for mismatched columns and invalid drafts", () => {
    const { send, editing, effects } = load();
    send(
      {
        type: "table",
        action: {
          type: "set-column-type",
          columnId: "name",
          value_type: "integer",
        },
      },
      save,
    );
    expect(tableMismatchCount(editing().table)).toBe(2);
    expect(effects).toHaveLength(1);
    send(
      { type: "focus", cursor: { kind: "cell", row: 0, col: 0 } },
      { type: "clear_cell" },
      { type: "focus", cursor: { kind: "cell", row: 1, col: 0 } },
      { type: "clear_cell" },
      { type: "begin_edit", replaceWith: "1.25" },
      { type: "commit_edit", then: "down" },
      save,
    );
    expect(tableMismatchCount(editing().table)).toBe(0);
    expect(effects).toHaveLength(1);
    send({ type: "cancel_edit" }, save);
    expect(effects[1]?.kind).toBe("save");
  });

  it("saves the full edited payload and handles a failed save and stale completions", () => {
    const { send, editing, effects } = load();
    send(
      { type: "begin_edit", replaceWith: "Gamma" },
      { type: "commit_edit", then: "stay" },
    );
    const saving = send(save);
    const effect = effects[1];
    if (effect?.kind !== "save") throw new Error("Expected save effect");
    expect(effect).toEqual({
      kind: "save",
      workspaceId: "workspace-1",
      artifact,
      payload: {
        ...sample,
        rows: [{ name: "Gamma", count: 1 }, sample.rows[1]],
      },
    });
    expect(send({ type: "saved", effect: { ...effect } })).toBe(saving);
    expect(send(save)).toBe(saving);
    send({ type: "save_failed", effect, message: "Try again" });
    expect(editing().saveError).toBe("Try again");
    expect(isInlineTableDirty(editing().table)).toBe(true);
    send(save);
    const retry = effects[2];
    if (retry?.kind !== "save") throw new Error("Expected retry");
    expect(send({ type: "saved", effect: retry })).toEqual({ kind: "idle" });
  });

  it("preserves arbitrary column ids and JSON keys when saving", () => {
    const payload: unknown = JSON.parse(
      '{"columns":[{"id":"__proto__","title":"Value","value_type":"json"}],"rows":[{"__proto__":{"__proto__":[1]}}]}',
    );
    if (typeof payload !== "object" || payload === null)
      throw new Error("Expected JSON object");
    const { send, effects } = load({ ...payload });
    send({ type: "table", action: { type: "add-row" } }, save);
    const effect = effects[1];
    if (effect?.kind !== "save") throw new Error("Expected save effect");
    expect(JSON.stringify(effect.payload)).toBe(
      '{"columns":[{"id":"__proto__","title":"Value","value_type":"json"}],"rows":[{"__proto__":{"__proto__":[1]}},{"__proto__":null}]}',
    );
  });

  it("escapes the draft first, then arms discard until a second Escape or another action", () => {
    const clean = load();
    expect(clean.send({ type: "escape" })).toEqual({ kind: "idle" });
    const { send, editing } = load();
    send(
      { type: "table", action: { type: "add-row" } },
      { type: "begin_edit", replaceWith: "Typing" },
    );
    send({ type: "escape" });
    expect(editing().edit).toBeNull();
    expect(editing().discardArmed).toBe(false);
    send({ type: "escape" });
    expect(editing().discardArmed).toBe(true);
    send({ type: "move", dRow: 0, dCol: 1 }, { type: "escape" });
    expect(editing().discardArmed).toBe(true);
    expect(send({ type: "escape" })).toEqual({ kind: "idle" });
  });
});
