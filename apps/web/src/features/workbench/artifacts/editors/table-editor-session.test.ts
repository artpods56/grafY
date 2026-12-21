import { describe, expect, it } from "vitest";

import { runEffectSequence } from "@/lib/state/effect-reducer";

import { createTableEditorState } from "./table-editor-reducer";
import { reduceTableEditorSession } from "./table-editor-session";

describe("standalone table commits", () => {
  it("publishes and saves one final value for multiple keystrokes", () => {
    const columns = [{ id: "cost", title: "Cost", value_type: "decimal" }];
    const table = createTableEditorState({ columns, rows: [{ cost: "0" }] });
    const draft = { type: "draft", row: 0, columnId: "cost" } as const;

    const result = runEffectSequence(
      reduceTableEditorSession,
      { table, draft: null },
      [{ ...draft, text: "1." }, { ...draft, text: "1.250" }, { type: "save" }],
    );

    const payload = { columns, rows: [{ cost: "1.250" }] };
    expect(result.effects).toEqual([
      { type: "publish", payload },
      { type: "save", payload },
    ]);
    expect(result.state.table.past).toHaveLength(1);
    expect(result.state.draft).toBeNull();
  });

  it("retains a failed draft without publishing a partial payload or altering history", () => {
    const table = createTableEditorState({
      columns: [{ id: "count", title: "Count", value_type: "integer" }],
      rows: [{ count: 1 }],
    });

    const result = runEffectSequence(
      reduceTableEditorSession,
      { table, draft: null },
      [
        { type: "draft", row: 0, columnId: "count", text: "1.5" },
        { type: "save" },
      ],
    );

    expect(result.effects).toEqual([{ type: "save-rejected" }]);
    expect(result.state.table).toBe(table);
    expect(result.state.draft).toMatchObject({
      text: "1.5",
      error: "Whole number expected",
    });
  });

  it.each([
    { valueType: "date" as const, text: "2026-02-31" },
    { valueType: "datetime" as const, text: "not-a-datetime" },
    { valueType: "binary" as const, text: "%%%" },
  ])("rejects invalid $valueType drafts", ({ valueType, text }) => {
    const table = createTableEditorState({
      columns: [{ id: "field", title: "Field", value_type: valueType }],
      rows: [{ field: null }],
    });

    const result = runEffectSequence(
      reduceTableEditorSession,
      { table, draft: null },
      [{ type: "draft", row: 0, columnId: "field", text }, { type: "save" }],
    );

    expect(result.effects).toEqual([{ type: "save-rejected" }]);
    expect(result.state.draft?.error).toBeTruthy();
  });

  it("blocks saving when a column-type change leaves an incompatible existing cell", () => {
    const table = createTableEditorState({
      columns: [{ id: "field", title: "Field", value_type: "text" }],
      rows: [{ field: "abc" }],
    });

    const result = runEffectSequence(
      reduceTableEditorSession,
      { table, draft: null },
      [
        {
          type: "table",
          action: {
            type: "set-column-type",
            columnId: "field",
            value_type: "integer",
          },
        },
        { type: "save" },
      ],
    );

    expect(result.effects.map((effect) => effect.type)).toEqual([
      "publish",
      "save-rejected",
    ]);
    expect(result.state.tableError).toContain("1 cell does not match");
  });

  it("reverts an invalid open draft on undo without popping committed history", () => {
    const table = createTableEditorState({
      columns: [{ id: "count", title: "Count", value_type: "integer" }],
      rows: [{ count: 1 }],
    });
    const committed = runEffectSequence(
      reduceTableEditorSession,
      { table, draft: null },
      [
        { type: "draft", row: 0, columnId: "count", text: "2" },
        { type: "commit" },
      ],
    );

    const undone = runEffectSequence(
      reduceTableEditorSession,
      committed.state,
      [
        { type: "draft", row: 0, columnId: "count", text: "1.5" },
        { type: "save" },
        { type: "table", action: { type: "undo" } },
      ],
    );

    expect(undone.state.draft).toBeNull();
    expect(undone.state.table.rows).toEqual([{ count: 2 }]);
    expect(undone.state.table.past).toHaveLength(1);
  });

  it.each(["json", "mixed", "unknown"])(
    "blocks an already rounded integer in an untouched %s cell",
    (value_type) => {
      const table = createTableEditorState({
        columns: [
          { id: "meta", title: "Meta", value_type },
          { id: "label", title: "Label", value_type: "text" },
        ],
        rows: [{ meta: { id: 9007199254740992 }, label: "a" }],
      });

      const result = runEffectSequence(
        reduceTableEditorSession,
        { table, draft: null },
        [
          { type: "draft", row: 0, columnId: "label", text: "b" },
          { type: "save" },
        ],
      );

      expect(result.effects.filter((effect) => effect.type === "save")).toEqual(
        [],
      );
      expect(result.state.tableError).toContain("1 cell does not match");
    },
  );
});
