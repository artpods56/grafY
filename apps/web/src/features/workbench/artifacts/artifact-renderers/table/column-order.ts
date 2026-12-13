/**
 * Which table columns are shown and in which order: the model behind the
 * `Columns` popover and behind the compare-first order a decision review opens
 * with (#459).
 *
 * Pure — no React, no DOM, no fetch — so the rules are unit-tested without a
 * renderer. Nothing here mutates what it is given. A change returns new arrays;
 * a change that would alter nothing returns the arrays it was given, which lets
 * the React host skip a re-render.
 *
 * Two lists describe a table's columns and have to agree:
 *
 * - `order` holds every column id of the schema, visible or not, in display
 *   order. A hidden column keeps its slot here, which is what lets a column
 *   switched off and back on come return where it was, not at the end.
 * - `visibleIds` holds the ids currently drawn, in display order too, so it is
 *   always a subsequence of `order`.
 */

import {
  DEFAULT_VISIBLE_COLUMN_COUNT,
  MAX_VISIBLE_COLUMN_COUNT,
} from "./constants";

/**
 * The part of a column this model reads. `TableSchema["columns"][number]`
 * satisfies it, and a test fixture or a saved View needs nothing more.
 */
export interface TableColumnMeta {
  readonly id: string;
  readonly title?: string | null;
  readonly value_type?: string;
}

/** Every column id of the schema exactly once, in display order. */
export type ColumnOrder = readonly string[];

/** The ids currently drawn, in display order — a subsequence of {@link ColumnOrder}. */
export type VisibleColumnIds = readonly string[];

/** A column change writes both lists, so a host stores them together. */
export interface ColumnPlacement {
  readonly order: ColumnOrder;
  readonly visibleIds: VisibleColumnIds;
}

/** The columns a review pane was configured against, from its decision config. */
export interface ReviewColumnContext {
  /** The column that identifies a record, so the person can find it again. */
  readonly keyColumn?: string | null;
  /** The value the person reads against the candidate. */
  readonly labelColumn?: string | null;
  readonly lonColumn?: string | null;
  readonly latColumn?: string | null;
  /** Where the candidate readings come from, such as a GeoNames response. */
  readonly candidateSourceColumn?: string | null;
  /** The algorithm's own verdict, which is not the person's decision. */
  readonly autoStatusColumn?: string | null;
  /** A map pane is linked, so raw coordinates repeat what its pin already says. */
  readonly hasLinkedMap?: boolean;
}

export interface ColumnVisibilityOptions {
  /** Upper bound on columns drawn at once; defaults to {@link MAX_VISIBLE_COLUMN_COUNT}. */
  readonly maxVisible?: number;
}

/**
 * A saved order against today's schema: the ids the saved list names come first
 * in exactly that order, then the columns the schema has gained, in schema
 * order. Ids the schema no longer has fall out, and an id saved twice is kept
 * once.
 */
export function reconcileColumnOrder(
  schemaColumns: readonly TableColumnMeta[],
  savedOrder?: ColumnOrder | null,
): ColumnOrder {
  const schemaIds = new Set<string>();
  for (const column of schemaColumns) schemaIds.add(column.id);

  const order: string[] = [];
  const placed = new Set<string>();
  for (const id of savedOrder ?? []) {
    if (!schemaIds.has(id) || placed.has(id)) continue;
    placed.add(id);
    order.push(id);
  }
  for (const column of schemaColumns) {
    if (placed.has(column.id)) continue;
    placed.add(column.id);
    order.push(column.id);
  }
  return order;
}

/**
 * The schema's columns in display order, hidden ones included: what the
 * `Columns` popover lists, so reordering there shows the reader the order the
 * table will come back in.
 */
export function orderedColumnsForPicker<T extends TableColumnMeta>(
  schemaColumns: readonly T[],
  columnOrder?: ColumnOrder | null,
): T[] {
  return orderedTableColumns(
    schemaColumns,
    reconcileColumnOrder(schemaColumns, columnOrder),
  );
}

/**
 * The schema entries behind `visibleIds`, in exactly that order. Picking the
 * visible columns by filtering the schema instead throws the custom order away,
 * and does it quietly whenever the response comes back in schema order.
 */
export function orderedTableColumns<T extends TableColumnMeta>(
  schemaColumns: readonly T[],
  visibleIds: VisibleColumnIds,
): T[] {
  const byId = new Map<string, T>();
  for (const column of schemaColumns) {
    if (!byId.has(column.id)) byId.set(column.id, column);
  }
  const columns: T[] = [];
  const taken = new Set<string>();
  for (const id of visibleIds) {
    if (taken.has(id)) continue;
    const column = byId.get(id);
    if (!column) continue;
    taken.add(id);
    columns.push(column);
  }
  return columns;
}

/**
 * `fromId` taking `toId`'s slot: the moved column ends up where `toId` was and
 * everything between shifts one place. An unknown id, or a column moved onto
 * itself, returns the given array.
 */
export function moveColumn(
  order: ColumnOrder,
  fromId: string,
  toId: string,
): ColumnOrder {
  if (fromId === toId) return order;
  const from = order.indexOf(fromId);
  const to = order.indexOf(toId);
  if (from < 0 || to < 0) return order;
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, fromId);
  return next;
}

/**
 * One slot back (`-1`) or on (`1`), for the keyboard and for a pair of buttons.
 * A column already at either end stays put.
 */
export function moveColumnByStep(
  order: ColumnOrder,
  columnId: string,
  delta: -1 | 1,
): ColumnOrder {
  const index = order.indexOf(columnId);
  if (index < 0) return order;
  const neighbour = order[index + delta];
  if (neighbour === undefined) return order;
  return moveColumn(order, columnId, neighbour);
}

/**
 * A column the reader dragged, applied to both lists.
 *
 * Between two visible columns — a header dragged along the table, a row dragged
 * in the popover — only the visible ones pass each other: the hidden columns
 * keep the slots they hold in `order`. Anything else, a hidden column moved
 * inside the popover list or a visible one dropped onto a hidden one, moves
 * within `order` and leaves the visible set as it was.
 */
export function moveVisibleColumn(
  order: ColumnOrder,
  visibleIds: VisibleColumnIds,
  fromId: string,
  toId: string,
): ColumnPlacement {
  const visible = visibleIdsInOrder(order, visibleIds);
  if (visible.includes(fromId) && visible.includes(toId)) {
    const nextVisible = moveColumn(visible, fromId, toId);
    if (nextVisible === visible) return { order, visibleIds };
    return {
      order: refillVisibleSlots(order, nextVisible),
      visibleIds: nextVisible,
    };
  }
  const nextOrder = moveColumn(order, fromId, toId);
  if (nextOrder === order) return { order, visibleIds };
  return {
    order: nextOrder,
    visibleIds: visibleIdsInOrder(nextOrder, visible),
  };
}

/**
 * Turn one column off or back on.
 *
 * Hiding keeps the column's slot in `order` and never empties the table: the
 * last visible column cannot be hidden. Showing puts a column back at the slot
 * it kept in `order` rather than at the end of the row, and stops when the table
 * already shows `maxVisible` columns.
 */
export function toggleColumnVisibility(
  schemaColumns: readonly TableColumnMeta[],
  order: ColumnOrder,
  visibleIds: VisibleColumnIds,
  columnId: string,
  options: ColumnVisibilityOptions = {},
): ColumnPlacement {
  const nextOrder = reconcileColumnOrder(schemaColumns, order);
  // A column id the schema no longer has would otherwise go out in `column_ids`
  // and come back as a request for a column that is not there.
  const schemaIds = new Set(nextOrder);
  const visible = visibleIdsInOrder(
    nextOrder,
    visibleIds.filter((id) => schemaIds.has(id)),
  );
  if (!nextOrder.includes(columnId)) {
    return { order: nextOrder, visibleIds: visible };
  }

  if (visible.includes(columnId)) {
    // A table with no columns at all has nothing to read, so the last one stays.
    if (visible.length <= 1) return { order: nextOrder, visibleIds: visible };
    return {
      order: nextOrder,
      visibleIds: visible.filter((id) => id !== columnId),
    };
  }

  const maxVisible = visibleLimit(options.maxVisible);
  if (visible.length >= maxVisible) {
    return { order: nextOrder, visibleIds: visible };
  }
  return {
    order: nextOrder,
    visibleIds: visibleIdsInOrder(nextOrder, [...visible, columnId]),
  };
}

/** Every column the schema has, in the current order, up to `maxVisible`. */
export function showAllColumns(
  schemaColumns: readonly TableColumnMeta[],
  order?: ColumnOrder | null,
  maxVisible?: number,
): ColumnPlacement {
  const nextOrder = reconcileColumnOrder(schemaColumns, order);
  return {
    order: nextOrder,
    visibleIds: nextOrder.slice(0, visibleLimit(maxVisible)),
  };
}

/**
 * Back to the schema's own order and the default columns.
 *
 * A review passes the compare-first ids from {@link defaultReviewVisibleColumns}
 * as `defaultVisibleIds`: those lead `order` and are what is shown, and the
 * columns left over keep their schema order.
 */
export function resetColumns(
  schemaColumns: readonly TableColumnMeta[],
  defaultVisibleIds?: VisibleColumnIds | null,
): ColumnPlacement {
  const schemaOrder = distinct(schemaColumns.map((column) => column.id));
  const known = new Set(schemaOrder);
  const defaults = distinct(
    (defaultVisibleIds ?? []).filter((id) => known.has(id)),
  );
  if (defaults.length === 0) {
    return {
      order: schemaOrder,
      visibleIds: schemaOrder.slice(
        0,
        visibleLimit(DEFAULT_VISIBLE_COLUMN_COUNT),
      ),
    };
  }
  return {
    order: [...defaults, ...schemaOrder.filter((id) => !defaults.includes(id))],
    visibleIds: defaults.slice(0, visibleLimit(MAX_VISIBLE_COLUMN_COUNT)),
  };
}

/**
 * Where one column belongs in a review table: the pair under review first, then
 * what the algorithm made of it, then the record's plain values, and the raw
 * coordinates and the technical identifiers last of all. Lower comes first.
 *
 * A column is placed by one tier rather than by a score several heuristics add
 * up. A name that means two things at once, `match_id` being a match and a key,
 * then has exactly one answer, the technical one, and a schema the words barely
 * reach still lands in a fixed place instead of a tie nobody can explain. Adding
 * a rule here means a tier or a word, never a weight to re-tune.
 */
const REVIEW_TIER = {
  comparedLabel: 0,
  sourceText: 10,
  placeName: 20,
  otherReadableText: 30,
  matchVerdict: 40,
  notRecognised: 50,
  rawCoordinate: 60,
  technicalIdentifier: 70,
} as const;

/**
 * The columns a decision review opens with (#459).
 *
 * Reading a record left to right should need no horizontal scan: `OCR text` and
 * `Settlement` come before `Score` and `Status`, and `Match ID` goes last, where
 * a reader who wants it will still find it. Next to a linked map the raw
 * coordinates repeat the pin, so they start out hidden — held in `order`, never
 * removed, so `Columns` can bring any of them back.
 *
 * A table with nothing recognisable in it keeps its schema order and shows its
 * first {@link DEFAULT_VISIBLE_COLUMN_COUNT} columns, as anywhere else. Because
 * every column takes one tier from {@link REVIEW_TIER} and columns of one tier
 * keep their schema order, the same schema and the same review config always
 * open the same way, with no tie left to chance.
 */
export function defaultReviewVisibleColumns(
  schemaColumns: readonly TableColumnMeta[],
  context: ReviewColumnContext = {},
): ColumnPlacement {
  const ranked = distinctColumns(schemaColumns)
    .map((column, index) => ({
      id: column.id,
      index,
      tier: reviewColumnTier(column, context),
    }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index);
  const order = ranked.map((entry) => entry.id);

  const hidden = context.hasLinkedMap
    ? coordinatesHiddenIn(schemaColumns, context)
    : new Set<string>();
  const visible = order
    .filter((id) => !hidden.has(id))
    .slice(0, visibleLimit(DEFAULT_VISIBLE_COLUMN_COUNT));
  if (visible.length > 0 || order.length === 0) {
    return { order, visibleIds: visible };
  }
  // A table of nothing but coordinates still has to show one column.
  return { order, visibleIds: order.slice(0, 1) };
}

/**
 * Which tier a column falls in. The columns the review was configured against
 * answer for themselves; the rest are read from the words of their id and of
 * their header title, which is what a person sees.
 */
function reviewColumnTier(
  column: TableColumnMeta,
  context: ReviewColumnContext,
): number {
  if (column.id === context.labelColumn) return REVIEW_TIER.comparedLabel;
  if (column.id === context.candidateSourceColumn)
    return REVIEW_TIER.sourceText;
  if (column.id === context.autoStatusColumn) return REVIEW_TIER.matchVerdict;
  if (column.id === context.lonColumn || column.id === context.latColumn) {
    return REVIEW_TIER.rawCoordinate;
  }
  if (column.id === context.keyColumn) return REVIEW_TIER.technicalIdentifier;

  const words = columnWords(column);
  const readsAs = (vocabulary: readonly string[]) =>
    words.some((word) => matchesWord(word, vocabulary));

  // A name can say two of these at once (`match_id` is both a match and a key),
  // so the technical readings come first: what a column is beats what it is about.
  if (readsAs(IDENTIFIER_WORDS)) return REVIEW_TIER.technicalIdentifier;
  if (readsAs(COORDINATE_WORDS)) return REVIEW_TIER.rawCoordinate;
  if (readsAs(VERDICT_WORDS)) return REVIEW_TIER.matchVerdict;
  if (readsAs(SOURCE_TEXT_WORDS)) return REVIEW_TIER.sourceText;
  if (readsAs(PLACE_NAME_WORDS)) return REVIEW_TIER.placeName;
  if (isReadableText(column.value_type)) return REVIEW_TIER.otherReadableText;
  return REVIEW_TIER.notRecognised;
}

function coordinatesHiddenIn(
  schemaColumns: readonly TableColumnMeta[],
  context: ReviewColumnContext,
): Set<string> {
  const coordinates = new Set<string>();
  for (const column of schemaColumns) {
    if (reviewColumnTier(column, context) === REVIEW_TIER.rawCoordinate) {
      coordinates.add(column.id);
    }
  }
  return coordinates;
}

/** Identifiers exist to be joined on, not to be read; they go last. */
const IDENTIFIER_WORDS: readonly string[] = [
  "id",
  "key",
  "uuid",
  "guid",
  "digest",
  "hash",
  "identyfikator",
];

/** Raw coordinates, which a linked map already says. */
const COORDINATE_WORDS: readonly string[] = [
  "latitude",
  "longitude",
  "coordinate",
  "lat",
  "lon",
  "lng",
];

/** What the matching said, which comes after the pair it judged. */
const VERDICT_WORDS: readonly string[] = [
  "score",
  "status",
  "match",
  "similarity",
  "confidence",
  "distance",
  "decision",
  "verdict",
  "verified",
];

/** A reading of the source: prose a reviewer compares, not a number. */
const SOURCE_TEXT_WORDS: readonly string[] = [
  "ocr",
  "text",
  "transcription",
  "reading",
  "candidate",
  "source",
];

/** Places and the divisions that hold them, the usual subject of a review. */
const PLACE_NAME_WORDS: readonly string[] = [
  "settlement",
  "place",
  "locality",
  "seat",
  "miejscowo",
  "volost",
  "powiat",
  "gmina",
  "district",
  "county",
  "province",
  "city",
  "town",
  "village",
  "name",
  "label",
  "title",
];

const READABLE_VALUE_TYPES: readonly string[] = [
  "text",
  "string",
  "varchar",
  "char",
  "",
];

function isReadableText(valueType: string | null | undefined): boolean {
  // A column that does not say what it holds is not evidence of a technical one.
  if (valueType === undefined || valueType === null) return true;
  return READABLE_VALUE_TYPES.includes(valueType.trim().toLowerCase());
}

/** The words of a column's id and of its title, as one lowercase list. */
function columnWords(column: TableColumnMeta): string[] {
  return [columnName(column.id), columnName(column.title)]
    .join("_")
    .split("_")
    .filter((word) => word.length > 0);
}

/**
 * Whether one word of a column name means one of the listed things. A word of
 * four letters or more also stands for its own stem, which is what lets
 * `candidates` read as a candidate and the ASCII shell of `Miejscowość` read as
 * a settlement. A short one (`id`, `lat`) may not: it would take `population`
 * for a coordinate and `idol` for a key.
 */
function matchesWord(word: string, vocabulary: readonly string[]): boolean {
  for (const name of vocabulary) {
    if (word === name) return true;
    if (name.length >= 4 && word.startsWith(name)) return true;
  }
  return false;
}

/** An id or a header title, lowercased and cut to the words it is made of. */
function columnName(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Kept between one and {@link MAX_VISIBLE_COLUMN_COUNT}. */
function visibleLimit(maxVisible: number | undefined): number {
  const requested = maxVisible ?? MAX_VISIBLE_COLUMN_COUNT;
  return Math.min(Math.max(Math.trunc(requested), 1), MAX_VISIBLE_COLUMN_COUNT);
}

function distinct(ids: Iterable<string>): string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

function distinctColumns(
  columns: readonly TableColumnMeta[],
): readonly TableColumnMeta[] {
  const seen = new Set<string>();
  return columns.filter((column) => {
    if (seen.has(column.id)) return false;
    seen.add(column.id);
    return true;
  });
}

/**
 * `ids` as a subsequence of `order`: each one kept once, in display order, and
 * any id `order` does not mention kept at the end in the order it came in.
 */
function visibleIdsInOrder(
  order: ColumnOrder,
  ids: Iterable<string>,
): string[] {
  const position = new Map<string, number>();
  for (const [index, id] of order.entries()) {
    if (!position.has(id)) position.set(id, index);
  }
  // One past every known slot, so unknown ids sort after the rest and tie among
  // themselves, where the stable sort leaves them as they came.
  const unknown = position.size;
  return distinct(ids).sort((a, b) => {
    const from = position.get(a) ?? unknown;
    const to = position.get(b) ?? unknown;
    return from - to;
  });
}

/**
 * `order` with its visible slots filled from `visible`, so a column passing a
 * hidden neighbour leaves that neighbour where it was.
 */
function refillVisibleSlots(
  order: ColumnOrder,
  visible: ColumnOrder,
): string[] {
  const visibleSet = new Set(visible);
  const rebuilt: string[] = [];
  let slot = 0;
  for (const id of order) {
    if (!visibleSet.has(id)) {
      rebuilt.push(id);
      continue;
    }
    const next = visible[slot];
    slot += 1;
    if (next !== undefined) rebuilt.push(next);
  }
  for (; slot < visible.length; slot += 1) {
    const rest = visible[slot];
    if (rest !== undefined && !rebuilt.includes(rest)) rebuilt.push(rest);
  }
  return rebuilt;
}
