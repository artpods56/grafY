import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import { IDLE_REVIEW_CELL, reduceReviewCellEdit } from "./review-cell-edit";

const target = {
  key: "a",
  rowIndex: 0,
  artifactId: "items",
  columnId: "notes",
  valueType: "mixed",
} as const;

describe("Review cell editing", () => {
  it("submits a structured override before the save intent", () => {
    const source = { ...target, value: { notes: ["x"] } };

    const result = runEffectSequence(reduceReviewCellEdit, IDLE_REVIEW_CELL, [
      { type: "begin", source },
      { type: "draft", text: '{"notes":["y"]}' },
      { type: "save" },
    ]);

    expect(result.effects).toEqual([
      { type: "edit", target, value: { notes: ["y"] } },
      { type: "save" },
    ]);
    expect(result.state.kind).toBe("idle");
  });

  it("rejects late replies even when the same cell was reopened", () => {
    const source = { ...target, value: undefined };
    const first = runEffectReducer(reduceReviewCellEdit, IDLE_REVIEW_CELL, {
      type: "begin",
      source,
    });
    if (first.state.kind !== "loading") throw new Error("Missing cell request");
    const reopened = runEffectSequence(reduceReviewCellEdit, first.state, [
      { type: "cancel" },
      { type: "begin", source },
    ]);

    const late = runEffectReducer(reduceReviewCellEdit, reopened.state, {
      type: "loaded",
      target: first.state.target,
      cell: {
        encoding: "native",
        value: "stale",
        column_id: "notes",
        row_index: 0,
      },
    });

    expect(late.state).toBe(reopened.state);
    expect(late.effects).toEqual([]);
  });
});
