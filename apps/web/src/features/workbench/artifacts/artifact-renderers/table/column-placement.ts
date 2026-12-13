/**
 * Pure table-column placement, header/list drag math, and review match-column
 * identification. Zero React, zero DOM, zero fetch so every edge case is
 * unit-tested directly without jsdom.
 */

import {
  reconcileColumnOrder,
  type ColumnOrder,
  type ColumnPlacement,
  type TableColumnMeta,
  type VisibleColumnIds,
} from "./column-order";
import { MAX_VISIBLE_COLUMN_COUNT } from "./constants";

/** Custom drag-and-drop payload type so external drags never trigger column drop lines. */
export const TABLE_COLUMN_DRAG_MIME = "application/x-grafy-table-column";

export type ColumnDropSide = "before" | "after";

/**
 * Decides whether a dragged column lands before or after the hovered slot.
 * Falls back to drag direction when layout geometry is unavailable (e.g.
 * synthetic drag events in jsdom).
 */
export function resolveColumnDropSide(
  fromIndex: number,
  overIndex: number,
  pointerCoord: number,
  rectStart: number,
  rectSize: number,
): ColumnDropSide {
  if (rectSize > 0 && Number.isFinite(pointerCoord)) {
    return pointerCoord < rectStart + rectSize / 2 ? "before" : "after";
  }
  return fromIndex < overIndex ? "after" : "before";
}

/**
 * Translates a visual before/after drop indicator on `overId` into the target
 * id passed to `moveColumn` / `moveVisibleColumn`. Returns `null` when dropping
 * there would leave `fromId` in its current slot.
 */
export function resolveColumnDropTargetId(
  ids: readonly string[],
  fromId: string,
  overId: string,
  side: ColumnDropSide,
): string | null {
  const fromIndex = ids.indexOf(fromId);
  const overIndex = ids.indexOf(overId);
  if (fromIndex < 0 || overIndex < 0 || fromIndex === overIndex) {
    return null;
  }
  const targetIndex =
    side === "before"
      ? fromIndex < overIndex
        ? overIndex - 1
        : overIndex
      : fromIndex < overIndex
        ? overIndex
        : overIndex + 1;
  if (targetIndex === fromIndex) return null;
  return ids[targetIndex] ?? null;
}

function normalizeColumnToken(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Finds the algorithm's match-status data column in a review table so it reads
 * as plain text labeled `Match` rather than competing with the sticky
 * `Your decision` status column (#459).
 */
export function findReviewMatchColumnId(
  columns: readonly TableColumnMeta[],
  autoStatusColumn?: string | null,
): string | null {
  if (autoStatusColumn) {
    const exact = columns.find((column) => column.id === autoStatusColumn);
    if (exact) return exact.id;
    const byTitle = columns.filter(
      (column) => column.title === autoStatusColumn,
    );
    if (byTitle.length === 1 && byTitle[0]) return byTitle[0].id;
  }
  for (const column of columns) {
    const idToken = normalizeColumnToken(column.id);
    const titleToken = normalizeColumnToken(column.title);
    if (
      idToken === "status" ||
      idToken === "match_status" ||
      titleToken === "status" ||
      titleToken === "match_status"
    ) {
      return column.id;
    }
  }
  return null;
}

/**
 * Combines the table's default placement, any local full-schema column order
 * (which remembers hidden columns' slots), and an optional persisted/controlled
 * visible-column list (from a Saved View or local edit).
 *
 * When `savedVisible` agrees with the relative order of `baseOrder`, hidden
 * columns retain their exact slots; when `savedVisible` brings a new order
 * (such as switching Saved Views), its order wins immediately.
 */
export function resolveTableColumnPlacement(
  schemaColumns: readonly TableColumnMeta[],
  defaultPlacement: ColumnPlacement,
  localOrder: ColumnOrder | null,
  savedVisible: VisibleColumnIds | null | undefined,
): ColumnPlacement {
  if (schemaColumns.length === 0) {
    return { order: [], visibleIds: [] };
  }
  const baseOrder = reconcileColumnOrder(
    schemaColumns,
    localOrder ?? defaultPlacement.order,
  );
  if (!savedVisible || savedVisible.length === 0) {
    if (localOrder === null) return defaultPlacement;
    const defaultVisibleSet = new Set(defaultPlacement.visibleIds);
    const visibleIds = baseOrder.filter((id) => defaultVisibleSet.has(id));
    return {
      order: baseOrder,
      visibleIds:
        visibleIds.length > 0 ? visibleIds : defaultPlacement.visibleIds,
    };
  }
  const known = new Set(baseOrder);
  const validSaved: string[] = [];
  const seen = new Set<string>();
  for (const id of savedVisible) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    validSaved.push(id);
  }
  if (validSaved.length === 0) {
    return defaultPlacement;
  }
  const inBaseOrder = baseOrder.filter((id) => seen.has(id));
  const agreesWithBase =
    inBaseOrder.length === validSaved.length &&
    inBaseOrder.every((id, index) => id === validSaved[index]);
  const order = agreesWithBase
    ? baseOrder
    : reconcileColumnOrder(schemaColumns, [...validSaved, ...baseOrder]);
  return {
    order,
    visibleIds: validSaved.slice(0, MAX_VISIBLE_COLUMN_COUNT),
  };
}
