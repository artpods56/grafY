/**
 * Which table columns are shown and in which order: the model behind the
 * `Columns` popover and behind the compare-first order a decision review opens
 * with (#459).
 *
 * Pure — no React, no DOM, no fetch — so the rules are unit-tested without a
 * renderer. Nothing here mutates what it is given, and a move that would change
 * nothing answers with the array it was handed, which lets the React host skip a
 * re-render. The functions that reconcile the two lists always return fresh ones,
 * because a saved list rarely needs no repair.
 *
 * Two lists describe a table's columns and have to agree:
 *
 * - `order` holds every column id of the schema, visible or not, in display
 *   order. A hidden column keeps its slot here, which is what lets a column
 *   switched off and back on come return where it was, not at the end.
 * - `visibleIds` holds the ids currently drawn, in display order too, so it is
 *   always a subsequence of `order`.
 *
 * `order` is the canonical one. An id it does not name is a column this table no
 * longer has, and an id list going out as `column_ids` for a column the artifact
 * does not have is an error from the query, so every writer here drops such an
 * id rather than carrying it along.
 */

import type { TableIdentityHint } from "@/lib/api";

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
  readonly identity_hint?: TableIdentityHint;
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

/**
 * The columns a review pane was configured against, from its decision config.
 *
 * Each one names a column the way the config field stored it: its id, or its
 * title when only one column carries that title. A review reads its columns from
 * a stored artifact, so a config is often written against a title a later run
 * gave a different id to; {@link defaultReviewVisibleColumns} settles each
 * reference against the schema in front of it, as the server resolves one.
 */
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
 *
 * The drag is worked out on the lists as they stand, so an id this schema no
 * longer has cannot cancel a drag of a column that does exist. Both lists are
 * projected onto `order` afterwards, which is where such an id finally goes.
 */
export function moveVisibleColumn(
  order: ColumnOrder,
  visibleIds: VisibleColumnIds,
  fromId: string,
  toId: string,
): ColumnPlacement {
  const visible = distinct(visibleIds);
  if (visible.includes(fromId) && visible.includes(toId)) {
    // The moved sequence is kept as the drag put it: `order` still holds the old
    // one until refillVisibleSlots writes the new, so this only drops ids the
    // schema no longer has.
    const shown = dropUnknownIds(order, moveColumn(visible, fromId, toId));
    return { order: refillVisibleSlots(order, shown), visibleIds: shown };
  }
  const nextOrder = moveColumn(order, fromId, toId);
  return {
    order: nextOrder,
    visibleIds: visibleIdsInOrder(nextOrder, visible),
  };
}

/**
 * A saved View's two lists, made usable against today's schema: the order is
 * reconciled, a visible id this table no longer has drops out, what is left is
 * capped at `maxVisible`, and a saved selection that survived as nothing at all
 * falls back to the default columns.
 *
 * This is what a host calls when a table opens, and it is the one place a stale
 * column id is resolved: the other writers only keep the two lists in step, so a
 * drag here cannot be cancelled by a column the last run left behind.
 *
 * A host that stored only which columns were shown gets that selection back in
 * display order; a stored column order has to come along as `savedOrder` for the
 * row to keep it.
 */
export function restoreColumnPlacement(
  schemaColumns: readonly TableColumnMeta[],
  savedOrder?: ColumnOrder | null,
  savedVisibleIds?: VisibleColumnIds | null,
  options: ColumnVisibilityOptions = {},
): ColumnPlacement {
  const order = reconcileColumnOrder(schemaColumns, savedOrder);
  const visible = visibleIdsInOrder(order, savedVisibleIds ?? []);
  const maxVisible = visibleLimit(options.maxVisible);
  if (visible.length > 0) {
    return { order, visibleIds: visible.slice(0, maxVisible) };
  }
  return {
    order,
    visibleIds: order.slice(
      0,
      Math.min(DEFAULT_VISIBLE_COLUMN_COUNT, maxVisible),
    ),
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
  // An id the schema no longer has would otherwise go out in `column_ids` and
  // come back as a request for a column that is not there.
  const visible = visibleIdsInOrder(nextOrder, visibleIds);
  if (!nextOrder.includes(columnId)) {
    return { order: nextOrder, visibleIds: withOneColumn(nextOrder, visible) };
  }

  if (visible.includes(columnId)) {
    return {
      order: nextOrder,
      // Refuse to hide the last one: a table showing nothing is not a state a
      // reader can get out of by reading.
      visibleIds:
        visible.length <= 1 ? visible : visible.filter((id) => id !== columnId),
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
 * `defaultVisibleIds` is the set of columns to show, in the order to show them
 * in — the `visibleIds` of {@link defaultReviewVisibleColumns}, not its `order`,
 * which would put every hidden column on screen too. Those columns lead `order`
 * and are what is shown; the columns left over keep their schema order.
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
 * coordinates, geometry and technical identifiers last of all. Lower comes first.
 *
 * A column is placed by one tier rather than by a score several heuristics add
 * up. A name that means two things at once, `match_id` being a match and a key,
 * then has exactly one answer, the technical one, and a schema the words barely
 * reach still lands in a fixed place instead of a tie nobody can explain. Adding a
 * rule here means a tier or a word with a source, never a weight to re-tune.
 */
const REVIEW_TIER = {
  comparedLabel: 0,
  sourceText: 10,
  placeName: 20,
  otherReadableText: 30,
  matchVerdict: 40,
  notRecognised: 50,
  rawCoordinate: 60,
  rawGeometry: 65,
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
  const review = resolveReviewContext(schemaColumns, context);
  const ranked = distinctColumns(schemaColumns)
    .map((column, index) => ({
      id: column.id,
      index,
      tier: reviewColumnTier(column, review),
    }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index);
  const order = ranked.map((entry) => entry.id);

  const hidden = review.hideCoordinates
    ? spatialColumnsIn(schemaColumns, review)
    : new Set<string>();
  const visible = order
    .filter((id) => !hidden.has(id))
    .slice(0, visibleLimit(DEFAULT_VISIBLE_COLUMN_COUNT));
  // A table of nothing but coordinates still has to show one column.
  return { order, visibleIds: withOneColumn(order, visible) };
}

/**
 * Which tier a column falls in. The columns the review was configured against
 * answer for themselves; the rest are read from the words of their id and of
 * their header title, which is what a person sees.
 */
function reviewColumnTier(
  column: TableColumnMeta,
  review: ResolvedReviewContext,
): number {
  if (column.id === review.labelColumn) return REVIEW_TIER.comparedLabel;
  if (column.id === review.candidateSourceColumn) return REVIEW_TIER.sourceText;
  if (column.id === review.autoStatusColumn) return REVIEW_TIER.matchVerdict;
  if (column.id === review.lonColumn || column.id === review.latColumn) {
    return REVIEW_TIER.rawCoordinate;
  }
  if (column.id === review.keyColumn) return REVIEW_TIER.technicalIdentifier;

  const words = columnWords(column);
  const readsAs = (vocabulary: readonly string[]) =>
    words.some((word) => matchesWord(word, vocabulary));

  // A name can say two of these at once (`match_id` is both a match and a key),
  // so the technical readings come first: what a column is beats what it is about.
  if (readsAs(IDENTIFIER_WORDS)) return REVIEW_TIER.technicalIdentifier;
  if (readsAs(COORDINATE_WORDS)) return REVIEW_TIER.rawCoordinate;
  if (readsAs(GEOMETRY_WORDS)) return REVIEW_TIER.rawGeometry;
  if (readsAs(VERDICT_WORDS)) return REVIEW_TIER.matchVerdict;
  if (readsAs(SOURCE_TEXT_WORDS)) return REVIEW_TIER.sourceText;
  if (readsAs(PLACE_NAME_WORDS)) return REVIEW_TIER.placeName;
  if (isReadableText(column.value_type)) return REVIEW_TIER.otherReadableText;
  return REVIEW_TIER.notRecognised;
}

/**
 * The review's column references, each settled on a column of this schema. A
 * decision config holds what its picker wrote, which is an id or a title, and a
 * run can hand the same title to another id, so the reference is resolved before
 * it is compared — as `resolve_table_column` and `resolveColumnId` do.
 */
interface ResolvedReviewContext {
  readonly keyColumn: string | null;
  readonly labelColumn: string | null;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
  readonly candidateSourceColumn: string | null;
  readonly autoStatusColumn: string | null;
  readonly hideCoordinates: boolean;
}

function resolveReviewContext(
  schemaColumns: readonly TableColumnMeta[],
  context: ReviewColumnContext,
): ResolvedReviewContext {
  return {
    keyColumn: resolveColumnRef(schemaColumns, context.keyColumn),
    labelColumn: resolveColumnRef(schemaColumns, context.labelColumn),
    lonColumn: resolveColumnRef(schemaColumns, context.lonColumn),
    latColumn: resolveColumnRef(schemaColumns, context.latColumn),
    candidateSourceColumn: resolveColumnRef(
      schemaColumns,
      context.candidateSourceColumn,
    ),
    autoStatusColumn: resolveColumnRef(schemaColumns, context.autoStatusColumn),
    hideCoordinates: context.hasLinkedMap === true,
  };
}

/** An id, or the id of the one column carrying a unique title; otherwise nothing. */
function resolveColumnRef(
  schemaColumns: readonly TableColumnMeta[],
  ref: string | null | undefined,
): string | null {
  if (!ref) return null;
  for (const column of schemaColumns) {
    if (column.id === ref) return column.id;
  }
  const titled = schemaColumns.filter((column) => column.title === ref);
  if (titled.length !== 1) return null;
  return titled[0]?.id ?? null;
}

function spatialColumnsIn(
  schemaColumns: readonly TableColumnMeta[],
  review: ResolvedReviewContext,
): Set<string> {
  const spatial = new Set<string>();
  for (const column of schemaColumns) {
    if (reviewColumnTier(column, review) === REVIEW_TIER.rawCoordinate) {
      spatial.add(column.id);
    }
  }
  return spatial;
}

/**
 * Words that mark a column as a handle on the record rather than something to
 * read: `id`, `key` and `seat_id` are what the config UI offers for a decision key
 * (`config-ui/table-columns.ts`, `KEY_COLUMN_NAMES`), and `identyfikator` is the
 * same thing in a Polish header.
 */
const IDENTIFIER_WORDS: readonly string[] = [
  "id",
  "key",
  "uuid",
  "guid",
  "digest",
  "hash",
  "identyfikator",
];

/**
 * Coordinates a linked map already says. The names are those the config UI offers
 * for a decision's longitude and latitude (`config-ui/table-columns.ts`,
 * `LONGITUDE_NAMES` and `LATITUDE_NAMES`, `x` and `y` among them). A WKT shape is
 * a different thing and goes to {@link GEOMETRY_WORDS}: a map shows a pin, not a
 * boundary.
 */
const COORDINATE_WORDS: readonly string[] = [
  "latitude",
  "longitude",
  "lat",
  "lon",
  "lng",
  "x",
  "y",
];

/**
 * A geometry payload: WKT or GeoJSON text no reader reads in a cell. It is typed
 * `text`, so it would otherwise come out as prose to compare, and it stays where
 * it is rather than hiding behind a map pin. `isWktGeometryColumn` in
 * `shell/stage/decision-queue-model.ts` makes the same call from the values.
 */
const GEOMETRY_WORDS: readonly string[] = ["wkt", "geometry", "geojson"];

/**
 * What the matching said, which comes after the pair it judged. `match_status`
 * and `match_score` are the columns `table.match_places` writes; the rest are the
 * same thing under other headers.
 */
const VERDICT_WORDS: readonly string[] = [
  "score",
  "status",
  "match",
  "similarity",
  "confidence",
  "decision",
  "verdict",
  "verified",
];

/**
 * The reading of the source a reviewer compares: the OCR of the record and the
 * candidate readings it was matched against. `candidate_source`, which a decision
 * config names for the second of those, reaches here as `candidate`.
 */
const SOURCE_TEXT_WORDS: readonly string[] = [
  "ocr",
  "text",
  "transcription",
  "candidate",
];

/**
 * The subject of a review table: a place, and the divisions that hold it. The
 * first words are those the config UI offers as a decision label
 * (`config-ui/table-columns.ts`, `LABEL_COLUMN_NAMES`: `name`, `label`, `title`,
 * `seat_name`, `place_name`, `toponym`, which reach here split into those words);
 * `miejscowo` is what a `Miejscowość` header is reduced to once its diacritics go.
 * The rest are the divisions this app's records are filed under.
 */
const PLACE_NAME_WORDS: readonly string[] = [
  "settlement",
  "place",
  "seat",
  "toponym",
  "name",
  "label",
  "title",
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
];

/**
 * The `TableValueType`s a reader reads as prose, named by the contract in
 * `libs/core/src/grafy_core/table_contracts.py`, and the two an extractor falls
 * back to when it could not decide, which say nothing about the column either way.
 * A column carrying no type at all is read as prose too: the absence is not
 * evidence of a technical one.
 */
const READABLE_VALUE_TYPES: readonly string[] = [
  "text",
  "mixed",
  "unknown",
  "",
];

function isReadableText(valueType: string | null | undefined): boolean {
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
 * Whether one word of a column name is one of the listed things. A word matches
 * exactly, or stands for a listed thing of four letters or more that it begins
 * with: `candidates` for `candidate`, `miejscowo` for `Miejscowość`. The stem runs
 * from the column word onto the listed word and never the other way round, and a
 * short listed word (`id`, `lat`, `x`) matches only itself, so `idol` is not a key
 * and `state` is no `status`, nor `latvia` a `lat`.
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

/**
 * Kept between one and {@link MAX_VISIBLE_COLUMN_COUNT}. A caller can hand a
 * number it read off an input, so anything that is not a count falls back to the
 * cap instead of to a table showing nothing, or everything.
 */
function visibleLimit(maxVisible: number | undefined): number {
  if (maxVisible === undefined || !Number.isFinite(maxVisible)) {
    return MAX_VISIBLE_COLUMN_COUNT;
  }
  return Math.min(
    Math.max(Math.trunc(maxVisible), 1),
    MAX_VISIBLE_COLUMN_COUNT,
  );
}

/** A table with columns shows one of them, whatever the two lists held. */
function withOneColumn(order: ColumnOrder, visible: ColumnOrder): ColumnOrder {
  if (visible.length > 0 || order.length === 0) return visible;
  return order.slice(0, 1);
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
 * `ids` with every id `order` has no column for left out, in the order given.
 *
 * A list going out as `column_ids` with a column the artifact does not have is a
 * query error, so no placement this module hands back carries one. Settling such
 * an id against a schema is {@link restoreColumnPlacement}'s job; this keeps the
 * two lists in step afterwards.
 */
function dropUnknownIds(order: ColumnOrder, ids: readonly string[]): string[] {
  const known = new Set(order);
  return ids.filter((id) => known.has(id));
}

/**
 * `ids` projected onto `order`: each one kept once, in display order, an id
 * `order` does not name left out.
 */
function visibleIdsInOrder(
  order: ColumnOrder,
  ids: Iterable<string>,
): string[] {
  const position = new Map<string, number>();
  for (const [index, id] of order.entries()) {
    if (!position.has(id)) position.set(id, index);
  }
  const placed: { id: string; at: number }[] = [];
  for (const id of distinct(ids)) {
    const at = position.get(id);
    if (at === undefined) continue;
    placed.push({ id, at });
  }
  return placed.sort((a, b) => a.at - b.at).map((entry) => entry.id);
}

/**
 * `order` with its visible slots filled from `visible`, so a column passing a
 * hidden neighbour leaves that neighbour where it was. The result holds the ids
 * `order` already had, never more: `visible` is a subsequence of `order` by the
 * time it arrives.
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
    // An order that carried one column twice, which only a host could do, is not
    // answered with a different column twice.
    if (next !== undefined && !rebuilt.includes(next)) rebuilt.push(next);
  }
  return rebuilt;
}
