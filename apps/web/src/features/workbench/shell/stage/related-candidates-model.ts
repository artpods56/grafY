/**
 * The related candidates a Review step can read beside its items.
 *
 * `table.apply_decisions` takes an optional `candidates` table: any number of
 * rows per item, tied to it by a foreign key (`candidate_key_column`, the
 * items' own `key_column` when unset) and told apart by an id unique within
 * the item (`candidate_id_column`, `candidate_id` when unset). A person
 * chooses one, and the decision keeps the unmodified id separately from
 * its "related" source.
 *
 * A picked candidate's cells stand in for the item's own cells under the same
 * column id, except the item's key and the candidate's foreign key; its
 * configured point becomes the decision's point. That mirrors what the step
 * resolves on the server, so Review shows the row it will write.
 *
 * No React, no DOM, and no fetch.
 */

import type { ReviewDecisionsResponse } from "@/lib/api";
import { stringifyLosslessJson } from "@/lib/lossless-json";
import type { PinnedLiveToolPhase } from "../../artifacts/presentation/pinned-live-tool-reducer";
import {
  parseTablePlaceCandidates,
  type ParsedPlaceCandidates,
} from "../../artifacts/presentation/place-candidates-model";
import {
  resolveColumnId,
  type TablePayload,
  type TablePayloadColumn,
} from "./decision-queue-model";

import type { RecordDecision } from "../../artifacts/presentation/shared-record-edit-reducer";

type CandidatePick = Pick<
  RecordDecision,
  "pickedCandidateSource" | "pickedCandidate"
>;

/** The id column a matcher writes, used when the step names none. */
export const DEFAULT_CANDIDATE_ID_COLUMN = "candidate_id";

/** Camel-case view of the step's `candidate_*` settings. */
export interface RelatedCandidatesConfig {
  /** The candidates' foreign key onto the items' key. */
  readonly keyColumn: string;
  readonly idColumn: string;
  readonly labelColumn: string | null;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
}

/**
 * A label read from the column names when the step names none. A matcher's
 * candidate is a reading, so its OCR text names it before any status column
 * the generic fallback (the first text column) would land on.
 */
const LABEL_COLUMN_NAMES = [
  "label",
  "name",
  "title",
  "ocr_name",
  "ocr_text",
  "toponym",
  "place",
] as const;

/** What a matcher writes that a person ranks candidates by. */
const RANK_COLUMN_NAMES = ["candidate_rank", "rank"] as const;
const SCORE_COLUMN_NAMES = ["match_score", "score"] as const;

/** The settings resolved against the columns the candidates table has. */
export interface ResolvedRelatedColumns {
  readonly keyColumn: string | null;
  readonly idColumn: string | null;
  readonly labelColumn: string | null;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
}

/** The candidates table grouped by the item each row belongs to. */
export interface RelatedCandidatesIndex {
  readonly table: TablePayload;
  readonly columns: ResolvedRelatedColumns;
  readonly ids: ReadonlyMap<Record<string, unknown>, string | null>;
  readonly byKey: ReadonlyMap<string, readonly Record<string, unknown>[]>;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * Read the step's `candidate_*` settings. The foreign key falls back to the
 * items' `key_column`; with neither there is nothing to match on.
 */
export function parseRelatedCandidatesConfig(
  rawConfig: Readonly<Record<string, unknown>> | null | undefined,
  itemKeyId?: string | null,
): RelatedCandidatesConfig | null {
  if (!rawConfig) return null;
  const keyColumn =
    text(rawConfig.candidate_key_column) ??
    itemKeyId ??
    text(rawConfig.key_column);
  if (!keyColumn) return null;
  return {
    keyColumn,
    idColumn:
      text(rawConfig.candidate_id_column) ?? DEFAULT_CANDIDATE_ID_COLUMN,
    labelColumn: text(rawConfig.candidate_label_column),
    lonColumn: text(rawConfig.candidate_lon_column),
    latColumn: text(rawConfig.candidate_lat_column),
  };
}

function resolved(
  columns: readonly TablePayloadColumn[],
  ref: string | null,
): string | null {
  return ref === null ? null : resolveColumnId(columns, ref);
}

function namedColumn(
  columns: readonly TablePayloadColumn[],
  names: readonly string[],
): string | null {
  for (const name of names) {
    const found = columns.find((column) => column.id.toLowerCase() === name);
    if (found) return found.id;
  }
  return null;
}

/** Group the candidates table by its foreign key, keeping row order. */
export function indexRelatedCandidates(
  table: TablePayload,
  config: RelatedCandidatesConfig,
  keys: ReviewDecisionsResponse["related_candidate_keys"],
): RelatedCandidatesIndex {
  const columns: ResolvedRelatedColumns = {
    keyColumn: resolved(table.columns, config.keyColumn),
    idColumn: resolved(table.columns, config.idColumn),
    labelColumn:
      resolved(table.columns, config.labelColumn) ??
      namedColumn(table.columns, LABEL_COLUMN_NAMES),
    lonColumn: resolved(table.columns, config.lonColumn),
    latColumn: resolved(table.columns, config.latColumn),
  };
  const byKey = new Map<string, Record<string, unknown>[]>();
  const ids = new Map<Record<string, unknown>, string | null>();
  if (columns.keyColumn !== null) {
    for (const [i, row] of table.rows.entries()) {
      const [key, id] = keys[i]!;
      if (key === null) continue;
      ids.set(row, id);
      const group = byKey.get(key);
      if (group) group.push(row);
      else byKey.set(key, [row]);
    }
  }
  return { table, columns, byKey, ids };
}

/**
 * One item's candidates as lookup rows, in table order. The configured id,
 * label and point win; an unset label or point is read from the column names
 * the way a lookup answer is. With no point at all a row is still a candidate.
 */
export function relatedCandidateRows(
  index: RelatedCandidatesIndex,
  itemKey: string | null,
): ParsedPlaceCandidates {
  const rows = itemKey === null ? [] : (index.byKey.get(itemKey) ?? []);
  const { columns } = index;
  const parsed = parseTablePlaceCandidates(
    { columns: index.table.columns, rows },
    {
      overrides: {
        idColumn: columns.idColumn,
        labelColumn: columns.labelColumn,
        lonColumn: columns.lonColumn,
        latColumn: columns.latColumn,
      },
    },
  );
  if (!columns.idColumn) return parsed;
  // Display labels may be trimmed. Candidate identifiers are exact cell values.
  return {
    ...parsed,
    rows: parsed.rows.map((row) => ({
      ...row,
      id: index.ids.get(rows[row.index - 1]!) ?? row.id,
    })),
  };
}

export function relatedPickCandidateId(
  pick: CandidatePick | null | undefined,
): string | null {
  return pick?.pickedCandidateSource === "related"
    ? pick.pickedCandidate
    : null;
}

/**
 * The item columns a picked candidate stands in for: every column id the two
 * tables share, but the item's key and the candidate's foreign key.
 */
export function reflectedColumnIds(
  itemColumns: readonly TablePayloadColumn[],
  index: RelatedCandidatesIndex,
  itemKeyColumn: string | null,
): string[] {
  const candidateIds = new Set(index.table.columns.map((column) => column.id));
  const reflected: string[] = [];
  for (const column of itemColumns) {
    if (column.id === itemKeyColumn) continue;
    if (column.id === index.columns.keyColumn) continue;
    if (candidateIds.has(column.id)) reflected.push(column.id);
  }
  return reflected;
}

/** The candidate row a related pick names within one item's group. */
export function pickedRelatedRow(
  index: RelatedCandidatesIndex,
  itemKey: string,
  pickedCandidate: CandidatePick | null | undefined,
): Record<string, unknown> | null {
  const candidateId = relatedPickCandidateId(pickedCandidate);
  if (candidateId === null) return null;
  const idColumn = index.columns.idColumn;
  if (idColumn === null) return null;
  let found: Record<string, unknown> | null = null;
  for (const row of index.byKey.get(itemKey) ?? []) {
    if (index.ids.get(row) !== candidateId) continue;
    // Two rows under one id are no answer: the pick cannot say which.
    if (found) return null;
    found = row;
  }
  return found;
}

/**
 * The 1-based positions of an item's candidates a person may choose: those
 * whose id cell is filled and unique within the item. A row without one is
 * still shown, but a `row-7` the table never wrote is no id to keep.
 */
export function choosableRelatedIndices(
  index: RelatedCandidatesIndex,
  itemKey: string | null,
): ReadonlySet<number> {
  const idColumn = index.columns.idColumn;
  const rows = itemKey === null ? [] : (index.byKey.get(itemKey) ?? []);
  if (idColumn === null) return new Set();
  const counts = new Map<string, number>();
  const ids = rows.map((row) => index.ids.get(row) ?? null);
  for (const id of ids) {
    if (id !== null && id !== "") counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const choosable = new Set<number>();
  ids.forEach((id, position) => {
    if (id !== null && id !== "" && counts.get(id) === 1)
      choosable.add(position + 1);
  });
  return choosable;
}

/**
 * The columns shown before a person picks their own: the label, then the
 * rank, the score and any sheet a matcher wrote. A table with none of those
 * shows every column but the ones that tie a row to its item and its point.
 */
export function defaultRelatedColumns(index: RelatedCandidatesIndex): string[] {
  const columns = index.table.columns;
  const { labelColumn, keyColumn, idColumn, lonColumn, latColumn } =
    index.columns;
  const ranked = [
    namedColumn(columns, RANK_COLUMN_NAMES),
    namedColumn(columns, SCORE_COLUMN_NAMES),
    ...columns
      .filter((column) => column.id.toLowerCase().includes("sheet"))
      .map((column) => column.id),
  ].filter((id): id is string => id !== null && id !== labelColumn);
  const lead = labelColumn === null ? [] : [labelColumn];
  if (ranked.length > 0) return [...lead, ...ranked];
  const hidden = new Set(
    [keyColumn, idColumn, lonColumn, latColumn, labelColumn].filter(
      (id): id is string => id !== null,
    ),
  );
  return [
    ...lead,
    ...columns.filter((column) => !hidden.has(column.id)).map((c) => c.id),
  ];
}

/**
 * The item columns whose field edits a new related pick makes stale: the
 * reflected ones whose value differs between the item's candidates, and the
 * item's own point. A column every candidate of the item copies through
 * unchanged (a reference field such as the seat as read) is the item's, not
 * the candidate's, so an edit to it survives a change of choice.
 */
export function staleOverrideColumns(
  index: RelatedCandidatesIndex,
  itemKey: string,
  reflectedIds: readonly string[],
  itemPointColumns: readonly (string | null)[],
): string[] {
  const group = index.byKey.get(itemKey) ?? [];
  const varies = (id: string) => {
    const first = group[0]?.[id];
    return group.some((row) => !sameCell(row[id], first));
  };
  const stale = reflectedIds.filter(varies);
  for (const id of itemPointColumns) {
    if (id === null || stale.includes(id)) continue;
    if (reflectedIds.includes(id) && !varies(id)) continue;
    stale.push(id);
  }
  return stale;
}

function sameCell(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left == null || right == null) return left == right;
  if (typeof left === "object" || typeof right === "object")
    return stringifyLosslessJson(left) === stringifyLosslessJson(right);
  return false;
}

/** The values a picked candidate puts over its item, by item column id. */
export function reflectedValues(
  candidate: Readonly<Record<string, unknown>>,
  reflectedIds: readonly string[],
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const id of reflectedIds) values[id] = candidate[id];
  return values;
}

/**
 * The item's configured coordinate cells under a related pick, as the step
 * resolves them: the configured candidate column, else the candidates' column
 * with the item's id, else empty. Every configured key is written, so the
 * item's own coordinate never stands in for one the candidate lacks (#600).
 */
export function relatedCoordinateCells(
  index: RelatedCandidatesIndex,
  row: Readonly<Record<string, unknown>>,
  lonId: string | null,
  latId: string | null,
): Record<string, unknown> {
  const cells: Record<string, unknown> = {};
  for (const [itemColumn, mapped] of [
    [lonId, index.columns.lonColumn],
    [latId, index.columns.latColumn],
  ] as const) {
    if (itemColumn === null) continue;
    const source = mapped ?? itemColumn;
    cells[itemColumn] = Object.hasOwn(row, source)
      ? (row[source] ?? null)
      : null;
  }
  return cells;
}

/** The item cells an item's related pick writes, or null without one. */
export function relatedReflector(
  index: RelatedCandidatesIndex,
  itemColumns: readonly TablePayloadColumn[],
  config: {
    readonly keyColumn: string;
    readonly lonColumn: string | null;
    readonly latColumn: string | null;
  },
): (
  itemKey: string,
  pick: CandidatePick | null | undefined,
) => Record<string, unknown> | null {
  const shared = reflectedColumnIds(
    itemColumns,
    index,
    resolved(itemColumns, config.keyColumn),
  );
  const lonId = resolved(itemColumns, config.lonColumn);
  const latId = resolved(itemColumns, config.latColumn);
  return (itemKey, pick) => {
    const row = pickedRelatedRow(index, itemKey, pick);
    if (!row) return null;
    return {
      ...reflectedValues(row, shared),
      ...relatedCoordinateCells(index, row, lonId, latId),
    };
  };
}

/**
 * Whether the item's decision names a related candidate the table no longer
 * holds: re-run matching dropped or renumbered it.
 */
export function isStaleRelatedPick(
  index: RelatedCandidatesIndex,
  itemKey: string,
  pickedCandidate: CandidatePick | null | undefined,
): boolean {
  if (relatedPickCandidateId(pickedCandidate) === null) return false;
  return pickedRelatedRow(index, itemKey, pickedCandidate) === null;
}

/** The tool id the related candidates go by where a lookup's would. */
export const RELATED_CANDIDATES_TOOL = "related-candidates";

export const RELATED_CANDIDATES_TITLE = "Match candidates";

/**
 * The related candidates of the record in hand, in the phases a lookup pane
 * reads, with the sentence its live region says. Nothing here is fetched per
 * record: the whole table loads once.
 */
export function relatedCandidatesPhase(input: {
  readonly loading: boolean;
  readonly error: string | null;
  readonly item: { readonly key: string; readonly title: string } | null;
  readonly candidates: ParsedPlaceCandidates;
}): { readonly phase: PinnedLiveToolPhase; readonly statusLine: string } {
  const { loading, error, item, candidates } = input;
  if (!item) {
    return {
      phase: { kind: "idle" },
      statusLine: "Select a record to see its candidates.",
    };
  }
  const base = {
    recordKey: item.key,
    recordLabel: item.title,
    toolNodeId: RELATED_CANDIDATES_TOOL,
    toolTitle: RELATED_CANDIDATES_TITLE,
  };
  if (error) {
    return {
      phase: { kind: "error", ...base, reason: "failed", message: error },
      statusLine: error,
    };
  }
  if (loading) {
    return {
      phase: { kind: "loading", ...base, requestId: 0 },
      statusLine: "Loading candidates…",
    };
  }
  const count = candidates.rows.length;
  if (count === 0) {
    return {
      phase: { kind: "empty", ...base, query: null },
      statusLine: `No candidates for ${item.title}.`,
    };
  }
  return {
    phase: { kind: "ready", ...base, candidates, artifactRef: null },
    statusLine: `${count} ${count === 1 ? "candidate" : "candidates"} for ${item.title}.`,
  };
}
