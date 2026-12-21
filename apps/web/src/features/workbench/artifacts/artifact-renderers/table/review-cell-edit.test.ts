import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import { stringifyLosslessJson } from "@/lib/lossless-json";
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

  it("loads the full cell when an inline JSON container holds an unsafe integer", () => {
    const source = {
      ...target,
      valueType: "json" as const,
      value: { id: 9007199254740992 },
    };

    const result = runEffectReducer(reduceReviewCellEdit, IDLE_REVIEW_CELL, {
      type: "begin",
      source,
    });

    expect(result.state.kind).toBe("loading");
    expect(result.effects).toEqual([
      { type: "load", target: sourceTarget(source) },
    ]);
  });

  it.each([
    { valueType: "json", literal: "9007199254740993e0" },
    { valueType: "mixed", literal: "9007199254740993.0" },
    { valueType: "unknown", literal: "-9.007199254740993E+15" },
  ] as const)(
    "rejects an unsafe $literal in a $valueType edit",
    ({ valueType, literal }) => {
      const source = { ...target, valueType, value: { ids: [1] } };
      const text = `{"ids":[${literal}]}`;

      const result = runEffectSequence(reduceReviewCellEdit, IDLE_REVIEW_CELL, [
        { type: "begin", source },
        { type: "draft", text },
        { type: "save" },
      ]);

      expect(result.effects).toEqual([]);
      expect(result.state).toMatchObject({
        kind: "editing",
        text,
        error: expect.stringContaining("safe range"),
      });
    },
  );

  it("rejects a number edit that parses to an unsafe integer", () => {
    const source = { ...target, valueType: "number" as const, value: 1 };

    const result = runEffectSequence(reduceReviewCellEdit, IDLE_REVIEW_CELL, [
      { type: "begin", source },
      { type: "draft", text: "9007199254740993e0" },
      { type: "save" },
    ]);

    expect(result.effects).toEqual([]);
    expect(result.state).toMatchObject({
      kind: "editing",
      error: expect.any(String),
    });
  });

  it("preserves an unchanged large integer from a full cell read when editing another field", () => {
    const source = { ...target, valueType: "json" as const, value: undefined };
    const loading = runEffectReducer(reduceReviewCellEdit, IDLE_REVIEW_CELL, {
      type: "begin",
      source,
    });
    if (loading.state.kind !== "loading") throw new Error("Expected loading");

    const result = runEffectSequence(reduceReviewCellEdit, loading.state, [
      {
        type: "loaded",
        target: loading.state.target,
        cell: {
          encoding: "json",
          value: '{"id":9007199254740993,"name":"a"}',
          column_id: "notes",
          row_index: 0,
        },
      },
      { type: "draft", text: '{"id":9007199254740993,"name":"b"}' },
      { type: "commit" },
    ]);

    const edit = result.effects[0];
    if (edit?.type !== "edit") throw new Error("Expected an edit");
    expect(stringifyLosslessJson(edit.value)).toBe(
      '{"id":9007199254740993,"name":"b"}',
    );
  });

  it("rejects a changed unsafe token even when both integers round to the same value", () => {
    const source = { ...target, valueType: "json" as const, value: undefined };
    const loading = runEffectReducer(reduceReviewCellEdit, IDLE_REVIEW_CELL, {
      type: "begin",
      source,
    });
    if (loading.state.kind !== "loading") throw new Error("Expected loading");

    const result = runEffectSequence(reduceReviewCellEdit, loading.state, [
      {
        type: "loaded",
        target: loading.state.target,
        cell: {
          encoding: "json",
          value: '{"id":9007199254740993,"name":"a"}',
          column_id: "notes",
          row_index: 0,
        },
      },
      { type: "draft", text: '{"id":9007199254740992,"name":"a"}' },
      { type: "commit" },
    ]);

    expect(result.effects).toEqual([]);
    expect(result.state).toMatchObject({
      kind: "editing",
      error: expect.stringContaining("safe range"),
    });
  });

  it.each([
    { valueType: "integer" as const, value: 42, text: "042" },
    { valueType: "boolean" as const, value: true, text: "TRUE" },
    {
      valueType: "json" as const,
      value: { a: 1 },
      text: '{ "a" : 1 }',
    },
  ])(
    "emits no phantom edit when $valueType text represents the same value",
    ({ valueType, value, text }) => {
      const source = { ...target, valueType, value };

      const result = runEffectSequence(reduceReviewCellEdit, IDLE_REVIEW_CELL, [
        { type: "begin", source },
        { type: "draft", text },
        { type: "commit" },
      ]);

      expect(result.effects).toEqual([]);
      expect(result.state.kind).toBe("idle");
    },
  );

  it("opens a native large numeric response after loading without reloading forever", () => {
    const source = {
      ...target,
      valueType: "number" as const,
      value: undefined,
    };
    const loading = runEffectReducer(reduceReviewCellEdit, IDLE_REVIEW_CELL, {
      type: "begin",
      source,
    });
    if (loading.state.kind !== "loading") throw new Error("Expected loading");

    const loaded = runEffectReducer(reduceReviewCellEdit, loading.state, {
      type: "loaded",
      target: loading.state.target,
      cell: {
        encoding: "native",
        value: 1e20,
        column_id: "notes",
        row_index: 0,
      },
    });

    expect(loaded.state.kind).toBe("editing");
    expect(loaded.effects).toEqual([]);
  });

  it("normalizes a string-encoded integer from full-cell read so 042 emits no phantom edit", () => {
    const source = {
      ...target,
      valueType: "integer" as const,
      value: undefined,
    };
    const loading = runEffectReducer(reduceReviewCellEdit, IDLE_REVIEW_CELL, {
      type: "begin",
      source,
    });
    if (loading.state.kind !== "loading") throw new Error("Expected loading");

    const result = runEffectSequence(reduceReviewCellEdit, loading.state, [
      {
        type: "loaded",
        target: loading.state.target,
        cell: {
          encoding: "native",
          value: "42",
          column_id: "notes",
          row_index: 0,
        },
      },
      { type: "draft", text: "042" },
      { type: "commit" },
    ]);

    expect(result.effects).toEqual([]);
    expect(result.state.kind).toBe("idle");
  });
});

function sourceTarget({
  value: _value,
  ...rest
}: {
  artifactId: string;
  key: string;
  rowIndex: number;
  columnId: string;
  valueType: "json";
  value: unknown;
}) {
  return rest;
}
