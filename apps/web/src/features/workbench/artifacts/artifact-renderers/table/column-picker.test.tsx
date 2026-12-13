// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TableSchema } from "@/lib/api";

import { resetColumns } from "./column-order";
import { TableColumnPicker } from "./column-picker";
import {
  findReviewMatchColumnId,
  resolveColumnDropSide,
  resolveColumnDropTargetId,
  resolveTableColumnPlacement,
} from "./column-placement";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const COLUMNS: TableSchema["columns"] = [
  { id: "match_id", title: "Match ID", value_type: "text" },
  { id: "ocr_text", title: "OCR text", value_type: "text" },
  { id: "settlement", title: "Settlement", value_type: "text" },
  { id: "score", title: "Score", value_type: "number" },
];

const roots: Root[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) React.act(() => root.unmount());
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function mountPicker(props: React.ComponentProps<typeof TableColumnPicker>) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => {
    root.render(<TableColumnPicker {...props} />);
  });
  return {
    container,
    openPopover() {
      const trigger = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Choose visible table columns"]',
      );
      if (!trigger) throw new Error("Column picker trigger not found");
      React.act(() => {
        trigger.click();
      });
    },
  };
}

function rowIds(): string[] {
  return [...document.querySelectorAll("[data-column-picker-row]")].map(
    (row) => row.getAttribute("data-column-picker-row") ?? "",
  );
}

describe("column-placement pure helpers", () => {
  it("resolves drop side from pointer midpoint and falls back when rect is empty", () => {
    expect(resolveColumnDropSide(0, 2, 10, 0, 40)).toBe("before");
    expect(resolveColumnDropSide(0, 2, 30, 0, 40)).toBe("after");
    expect(resolveColumnDropSide(0, 2, 0, 0, 0)).toBe("after");
    expect(resolveColumnDropSide(3, 1, 0, 0, 0)).toBe("before");
  });

  it("translates visual before/after drop side to the exact move target id", () => {
    const ids = ["a", "b", "c", "d"];
    // Moving forward: before c lands in b's slot; after c lands in c's slot.
    expect(resolveColumnDropTargetId(ids, "a", "c", "before")).toBe("b");
    expect(resolveColumnDropTargetId(ids, "a", "c", "after")).toBe("c");
    // Adjacent no-op drops return null so no misleading drop bar paints.
    expect(resolveColumnDropTargetId(ids, "a", "b", "before")).toBeNull();
    // Moving backward: before b lands in b's slot; after b lands in c's slot.
    expect(resolveColumnDropTargetId(ids, "d", "b", "before")).toBe("b");
    expect(resolveColumnDropTargetId(ids, "d", "b", "after")).toBe("c");
    expect(resolveColumnDropTargetId(ids, "d", "c", "after")).toBeNull();
  });

  it("identifies the review match status column from config or standard headers", () => {
    expect(
      findReviewMatchColumnId(
        [
          { id: "id", title: "ID" },
          { id: "verdict_col", title: "Verdict" },
          { id: "status", title: "Status" },
        ],
        "verdict_col",
      ),
    ).toBe("verdict_col");
    expect(
      findReviewMatchColumnId(
        [
          { id: "col_1", title: "OCR" },
          { id: "col_2", title: "Match Status" },
        ],
        null,
      ),
    ).toBe("col_2");
    expect(
      findReviewMatchColumnId([{ id: "ocr_text", title: "OCR text" }], null),
    ).toBeNull();
  });

  it("preserves hidden column slots locally while letting a new Saved View order win", () => {
    const defaults = resetColumns(COLUMNS);
    // Hiding `ocr_text` keeps its slot between `match_id` and `settlement`.
    const withHidden = resolveTableColumnPlacement(
      COLUMNS,
      defaults,
      ["match_id", "ocr_text", "settlement", "score"],
      ["match_id", "settlement", "score"],
    );
    expect(withHidden).toEqual({
      order: ["match_id", "ocr_text", "settlement", "score"],
      visibleIds: ["match_id", "settlement", "score"],
    });

    // Opening a Saved View with a new display order puts the saved order first.
    const switchedView = resolveTableColumnPlacement(
      COLUMNS,
      defaults,
      withHidden.order,
      ["score", "settlement"],
    );
    expect(switchedView).toEqual({
      order: ["score", "settlement", "match_id", "ocr_text"],
      visibleIds: ["score", "settlement"],
    });

    // All-stale saved columns fall back cleanly to the table's defaults.
    const staleSaved = resolveTableColumnPlacement(COLUMNS, defaults, null, [
      "deleted_col",
    ]);
    expect(staleSaved).toEqual(defaults);
  });
});

describe("TableColumnPicker", () => {
  it("lists columns in custom display order and supports up/down step buttons", () => {
    const onMoveColumnByStep = vi.fn();
    const { openPopover } = mountPicker({
      columns: COLUMNS,
      columnOrder: ["ocr_text", "settlement", "score", "match_id"],
      visibleColumnIds: ["ocr_text", "settlement", "score"],
      onToggleColumn: vi.fn(),
      onMoveColumn: vi.fn(),
      onMoveColumnByStep,
      onShowAll: vi.fn(),
      onReset: vi.fn(),
    });
    openPopover();

    expect(rowIds()).toEqual(["ocr_text", "settlement", "score", "match_id"]);

    const firstUp = document.querySelector<HTMLButtonElement>(
      '[data-column-move-up="ocr_text"]',
    );
    const lastDown = document.querySelector<HTMLButtonElement>(
      '[data-column-move-down="match_id"]',
    );
    expect(firstUp?.disabled).toBe(true);
    expect(lastDown?.disabled).toBe(true);

    const moveSettlementUp = document.querySelector<HTMLButtonElement>(
      '[data-column-move-up="settlement"]',
    );
    const moveSettlementDown = document.querySelector<HTMLButtonElement>(
      '[data-column-move-down="settlement"]',
    );
    React.act(() => {
      moveSettlementUp?.click();
      moveSettlementDown?.click();
    });
    expect(onMoveColumnByStep).toHaveBeenNthCalledWith(1, "settlement", -1);
    expect(onMoveColumnByStep).toHaveBeenNthCalledWith(2, "settlement", 1);
  });

  it("supports Alt+ArrowUp and Alt+ArrowDown keyboard reordering", () => {
    const onMoveColumnByStep = vi.fn();
    const { openPopover } = mountPicker({
      columns: COLUMNS,
      columnOrder: ["match_id", "ocr_text", "settlement", "score"],
      visibleColumnIds: ["match_id", "ocr_text", "settlement", "score"],
      onToggleColumn: vi.fn(),
      onMoveColumn: vi.fn(),
      onMoveColumnByStep,
    });
    openPopover();

    const row = document.querySelector<HTMLElement>(
      '[data-column-picker-row="settlement"]',
    );
    React.act(() => {
      row?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowUp",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      row?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(onMoveColumnByStep).toHaveBeenNthCalledWith(1, "settlement", -1);
    expect(onMoveColumnByStep).toHaveBeenNthCalledWith(2, "settlement", 1);
  });

  it("reorders rows on drag-and-drop and calls toggle, show all, and reset", () => {
    const onMoveColumn = vi.fn();
    const onToggleColumn = vi.fn();
    const onShowAll = vi.fn();
    const onReset = vi.fn();
    const { openPopover } = mountPicker({
      columns: COLUMNS,
      columnOrder: ["match_id", "ocr_text", "settlement", "score"],
      visibleColumnIds: ["match_id", "ocr_text", "settlement"],
      onToggleColumn,
      onMoveColumn,
      onMoveColumnByStep: vi.fn(),
      onShowAll,
      onReset,
    });
    openPopover();

    const sourceRow = document.querySelector<HTMLElement>(
      '[data-column-picker-row="score"]',
    );
    const targetRow = document.querySelector<HTMLElement>(
      '[data-column-picker-row="ocr_text"]',
    );
    React.act(() => {
      sourceRow?.dispatchEvent(new Event("dragstart", { bubbles: true }));
      targetRow?.dispatchEvent(
        new Event("dragover", { bubbles: true, cancelable: true }),
      );
    });
    expect(targetRow?.getAttribute("data-column-drop")).toBe("before");

    React.act(() => {
      targetRow?.dispatchEvent(
        new Event("drop", { bubbles: true, cancelable: true }),
      );
    });
    expect(onMoveColumn).toHaveBeenCalledWith("score", "ocr_text");

    const checkbox = targetRow?.querySelector<HTMLElement>('[role="checkbox"]');
    React.act(() => {
      checkbox?.click();
    });
    expect(onToggleColumn).toHaveBeenCalledWith("ocr_text");

    const buttons = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-column-picker-popup] button",
      ),
    ];
    React.act(() => {
      buttons.find((button) => button.textContent === "Show all")?.click();
      buttons.find((button) => button.textContent === "Reset")?.click();
    });
    expect(onShowAll).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
