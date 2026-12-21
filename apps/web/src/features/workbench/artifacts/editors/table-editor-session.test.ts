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

    expect(result.effects).toEqual([]);
    expect(result.state.table).toBe(table);
    expect(result.state.draft).toMatchObject({
      text: "1.5",
      error: "Whole number expected",
    });
  });
});
