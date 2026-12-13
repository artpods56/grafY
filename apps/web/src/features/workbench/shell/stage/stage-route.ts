/**
 * Stage's URL, parsed and written as plain data.
 *
 * `?view=<id>` opens a saved Named View, which the Graph's presentation holds,
 * so the URL names it and nothing else. `?review=&output=` still opens
 * sequence review. `?pane=` and `?layout=` open any other view. `?focus=` is the old one-or-two card link. Parsing the
 * same URL twice returns the same view: pane ids are `p0`, `p1`, … and split
 * ids are `s0`, `s1`, … in preorder.
 *
 * A field that may contain a colon is `encodeURIComponent`'d, so the colon
 * that separates fields is never one that belongs to an id.
 */

import {
  hrefWithParams,
  type HistoryParamWrite,
} from "@/lib/url/history-param";

import {
  FOCUS_PARAM,
  REVIEW_COMPARE_PARAM,
  REVIEW_HISTORY_PARAM,
  REVIEW_ITEM_PARAM,
  REVIEW_OUTPUT_PARAM,
  REVIEW_PARAM,
  STAGE_EXTRA_PARAM,
  STAGE_LAYOUT_PARAM,
  STAGE_PANE_PARAM,
  STAGE_VIEW_PARAM,
} from "../../routes";
import {
  MAX_STAGE_PANES,
  type LiveToolSource,
  type PaneSource,
  type SplitAxis,
  type SplitNode,
  type StageCoordinator,
  type StagePane,
  type StageView,
} from "./stage-types";
import {
  isSavedViewId,
  presentationToStageView,
  type SavedPresentationView,
} from "./stage-views-adapter";

const STAGE_VIEW_ID = "stage";
const PARSED_RATIO = 0.5;
/** A legacy `?focus=` link names at most two cards. */
const MAX_LEGACY_FOCUS = 2;

/** The card ids a `focus` parameter names: unique, non-empty, at most two. */
function parseFocusParam(value: string | null): string[] {
  if (!value) return [];
  const ids: string[] = [];
  for (const part of value.split(",")) {
    const id = part.trim();
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length === MAX_LEGACY_FOCUS) break;
  }
  return ids;
}

export type StageParams = Pick<URLSearchParams, "get" | "getAll">;

/** The saved view `?view=` names, or null when it names none. */
export function parseStageViewId(params: StageParams | null): string | null {
  const id = params?.get(STAGE_VIEW_PARAM)?.trim() ?? "";
  return isSavedViewId(id) ? id : null;
}

type LayoutNode =
  | { readonly kind: "leaf"; readonly index: number }
  | {
      readonly kind: "split";
      readonly axis: SplitAxis;
      readonly first: LayoutNode;
      readonly second: LayoutNode;
    };

/**
 * The view the URL opens. A `?view=` the resolver cannot find (not loaded yet,
 * or deleted) opens nothing; the caller decides whether to wait or clear it.
 */
export function parseStageUrl(
  params: StageParams | null,
  resolveLegacyFocusKind?: (id: string) => "card" | "node",
  resolveSavedView?: (viewId: string) => SavedPresentationView | null,
): StageView | null {
  if (!params) return null;
  const viewId = parseStageViewId(params);
  if (viewId !== null) {
    const saved = resolveSavedView?.(viewId) ?? null;
    return saved ? presentationToStageView(saved).view : null;
  }
  const review = parseReview(params);
  if (review) return review;
  if (paneParamPresent(params)) {
    const sources = decodeTokens(
      readTokens(params, STAGE_PANE_PARAM),
      MAX_STAGE_PANES,
    );
    if (sources.length === 0) return null;
    const rawLayout = params.get(STAGE_LAYOUT_PARAM);
    const layout =
      sources.length >= 2 && rawLayout
        ? (parseLayout(rawLayout, sources.length) ??
          defaultLayout(sources.length))
        : defaultLayout(sources.length);
    return buildView(sources, layout, decisionQueueCoordinator(sources));
  }
  return legacyFocusView(params, resolveLegacyFocusKind);
}

/**
 * Params for `hrefWithParams`. `null` deletes a param Stage owns. A param
 * Stage does not own, such as `graph`, is left out so it passes through.
 */
export function serializeStageUrl(
  view: StageView | null,
): Record<string, string | null> {
  if (!view) return cleared();
  if (isSavedViewId(view.id)) {
    return { ...cleared(), [STAGE_VIEW_PARAM]: view.id };
  }
  if (view.coordinator?.kind === "sequence-review") {
    return sequenceReviewParams(view, view.coordinator);
  }
  // A chooser pane is a question, not a view: a reload or a shared link opens
  // the panes that show something, as if the chooser had never been split off.
  const root = withoutChooserLeaves(view.root, view.panes);
  if (root === null) return cleared();
  const indexes = paneIndexes(root);
  const sources = sourcesInIndexOrder(view, indexes);
  const layout = layoutParam(root, indexes);
  return {
    ...cleared(),
    [STAGE_PANE_PARAM]: sources.length > 0 ? encodeSources(sources) : null,
    [STAGE_LAYOUT_PARAM]: layout,
  };
}

/**
 * The push / replace / back choice for one Stage write. Same rules as
 * `planHistoryParamWrite`: opening pushes, a change replaces, and closing
 * goes back only when this writer pushed the current entry.
 *
 * Stage is open when any of `review`, `pane`, `view`, or legacy `focus` parses, so
 * this cannot be one `createHistoryParamWriter` param. A change from a pane
 * to Review stays on the entry Stage already pushed.
 */
export function planStageUrlWrite({
  href,
  next,
  ownsEntry,
}: {
  readonly href: string;
  readonly next: StageView | null;
  readonly ownsEntry: boolean;
}): HistoryParamWrite {
  const wasOpen = stageUrlOpen(new URL(href).searchParams);
  const opening = next !== null;
  const url = hrefWithParams(href, serializeStageUrl(next));
  if (opening && !wasOpen) return { kind: "push", url };
  if (!opening && wasOpen && ownsEntry) return { kind: "back" };
  if (url === relativeHref(href)) return { kind: "none" };
  return { kind: "replace", url };
}

/** Whether the URL holds a Stage, counting a `?view=` not resolved yet. */
export function stageUrlOpen(params: StageParams): boolean {
  return parseStageViewId(params) !== null || parseStageUrl(params) !== null;
}

function sequenceReviewParams(
  view: StageView,
  coordinator: Extract<StageCoordinator, { kind: "sequence-review" }>,
): Record<string, string | null> {
  const extras = extraSources(view);
  return {
    ...cleared(),
    [REVIEW_PARAM]: coordinator.nodeId,
    [REVIEW_OUTPUT_PARAM]: coordinator.port,
    [REVIEW_ITEM_PARAM]: itemParam(coordinator.itemIndex),
    [REVIEW_COMPARE_PARAM]: coordinator.compare || null,
    [REVIEW_HISTORY_PARAM]: coordinator.history || null,
    [STAGE_EXTRA_PARAM]: extras.length > 0 ? encodeSources(extras) : null,
  };
}

function cleared(): Record<string, string | null> {
  return {
    [REVIEW_PARAM]: null,
    [REVIEW_OUTPUT_PARAM]: null,
    [REVIEW_ITEM_PARAM]: null,
    [REVIEW_COMPARE_PARAM]: null,
    [REVIEW_HISTORY_PARAM]: null,
    [FOCUS_PARAM]: null,
    [STAGE_PANE_PARAM]: null,
    [STAGE_LAYOUT_PARAM]: null,
    [STAGE_EXTRA_PARAM]: null,
    [STAGE_VIEW_PARAM]: null,
  };
}

function parseReview(params: StageParams): StageView | null {
  const nodeId = params.get(REVIEW_PARAM) ?? "";
  const port = params.get(REVIEW_OUTPUT_PARAM) ?? "";
  if (!nodeId || !port) return null;
  const extras = decodeTokens(
    readTokens(params, STAGE_EXTRA_PARAM),
    MAX_STAGE_PANES - 2,
  );
  const sources: PaneSource[] = [
    { kind: "review-slot", role: "source" },
    { kind: "review-slot", role: "output" },
    ...extras,
  ];
  const coordinator: StageCoordinator = {
    kind: "sequence-review",
    nodeId,
    port,
    itemIndex: itemIndexFrom(params.get(REVIEW_ITEM_PARAM)),
    compare: params.get(REVIEW_COMPARE_PARAM) || null,
    history: params.get(REVIEW_HISTORY_PARAM) || null,
  };
  return buildView(sources, reviewLayout(extras.length), coordinator);
}

function legacyFocusView(
  params: StageParams,
  resolveLegacyFocusKind?: (id: string) => "card" | "node",
): StageView | null {
  const ids = parseFocusParam(params.get(FOCUS_PARAM));
  if (ids.length === 0) return null;
  const sources = ids.map((id) => legacySource(id, resolveLegacyFocusKind));
  return buildView(sources, defaultLayout(sources.length), null);
}

function legacySource(
  id: string,
  resolveLegacyFocusKind?: (id: string) => "card" | "node",
): PaneSource {
  if ((resolveLegacyFocusKind?.(id) ?? "card") === "node") {
    return { kind: "node", nodeId: id };
  }
  return { kind: "card", cardId: id };
}

/**
 * A `?pane=` holding a decision queue is that queue's own coordinator, so a
 * reload or a shared link comes back with the header, the shortcuts and the
 * save. A view can hold one queue, and the first pane names it.
 */
function decisionQueueCoordinator(
  sources: readonly PaneSource[],
): StageCoordinator | null {
  for (const source of sources) {
    if (source.kind === "decision-queue") {
      return { kind: "decision-queue", nodeId: source.nodeId };
    }
  }
  return null;
}

function buildView(
  sources: readonly PaneSource[],
  layout: LayoutNode,
  coordinator: StageCoordinator | null,
): StageView {
  const panes: Record<string, StagePane> = {};
  sources.forEach((source, index) => {
    const id = `p${index}`;
    panes[id] = { id, source };
  });
  return {
    id: STAGE_VIEW_ID,
    root: compileLayout(layout),
    panes,
    activePaneId: "p0",
    maximizedPaneId: null,
    coordinator,
  };
}

function encodeSources(sources: readonly PaneSource[]): string {
  return sources.map(encodePaneSource).join(",");
}

function encodePaneSource(source: PaneSource): string {
  switch (source.kind) {
    case "card":
      return `card:${encodePart(source.cardId)}`;
    case "node":
      return `node:${encodePart(source.nodeId)}`;
    case "output": {
      const base = `output:${encodePart(source.nodeId)}:${encodePart(source.port)}`;
      return source.historyId
        ? `${base}:${encodePart(source.historyId)}`
        : base;
    }
    case "artifact":
      return `artifact:${encodePart(source.ref.artifact_id)}:${encodePart(source.ref.artifact_type)}:${encodePart(String(source.ref.schema_version))}`;
    case "decision-queue":
      return `decision-queue:${encodePart(source.nodeId)}`;
    case "live-tool":
      return encodeLiveTool(source);
    case "review-slot":
      return `review-slot:${source.role}`;
    case "flow":
      return "flow";
    case "chooser":
      // Never reached: serialization drops chooser panes before encoding.
      return "";
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

/**
 * `live-tool:<nodeId>` for a local node with nothing else set, else
 * `live-tool:v2:` and a tuple. The four result-column overrides are appended
 * only when one is set, so a link without them stays the 8-element tuple.
 */
function encodeLiveTool(source: LiveToolSource): string {
  const outputColumns = [
    source.outputIdColumn,
    source.outputLabelColumn,
    source.outputLonColumn,
    source.outputLatColumn,
  ];
  const namesOutputColumn = outputColumns.some(Boolean);
  if (
    source.nodeId &&
    !source.graphId &&
    !source.paused &&
    source.targetMapPaneIds == null &&
    !source.queryNameColumn &&
    !source.queryLonColumn &&
    !source.queryLatColumn &&
    !source.outputPort &&
    !namesOutputColumn
  ) {
    return `live-tool:${encodePart(source.nodeId)}`;
  }
  const tuple: unknown[] = [
    source.graphId,
    source.nodeId,
    source.paused ?? false,
    source.queryNameColumn,
    source.queryLonColumn,
    source.queryLatColumn,
    source.outputPort,
    source.targetMapPaneIds,
  ];
  if (namesOutputColumn) tuple.push(...outputColumns);
  return `live-tool:v2:${encodePart(JSON.stringify(tuple))}`;
}

/** A name in a `live-tool` tuple: absent, or a string that names something. */
function isOptionalName(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && value.length > 0);
}

function decodeLiveTool(encoded: string): LiveToolSource | null {
  let value: unknown;
  try {
    value = JSON.parse(encoded);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || (value.length !== 8 && value.length !== 12)) {
    return null;
  }
  const [
    graphId,
    nodeId,
    paused,
    queryNameColumn,
    queryLonColumn,
    queryLatColumn,
    outputPort,
    targetMapPaneIds,
    ...outputColumns
  ] = value;
  if (!graphId && !nodeId) return null;
  const names = [
    graphId,
    nodeId,
    queryNameColumn,
    queryLonColumn,
    queryLatColumn,
    outputPort,
    ...outputColumns,
  ];
  if (!names.every(isOptionalName)) return null;
  if (typeof paused !== "boolean") return null;
  if (
    targetMapPaneIds !== null &&
    (!Array.isArray(targetMapPaneIds) ||
      !targetMapPaneIds.every((id) => typeof id === "string"))
  )
    return null;
  const source = {
    kind: "live-tool" as const,
    graphId,
    nodeId,
    paused,
    queryNameColumn,
    queryLonColumn,
    queryLatColumn,
    outputPort,
    targetMapPaneIds,
  };
  if (outputColumns.length === 0) return source;
  const [outputIdColumn, outputLabelColumn, outputLonColumn, outputLatColumn] =
    outputColumns;
  return {
    ...source,
    outputIdColumn,
    outputLabelColumn,
    outputLonColumn,
    outputLatColumn,
  };
}

function decodePaneSource(token: string): PaneSource | null {
  const parts = token.split(":");
  const kind = parts[0];
  if (!kind) return null;
  const fields = parts.slice(1).map(decodePart);
  const first = fields[0] ?? "";
  const second = fields[1] ?? "";
  const third = fields[2] ?? "";
  if (kind === "card" && fields.length === 1 && first) {
    return { kind: "card", cardId: first };
  }
  if (kind === "node" && fields.length === 1 && first) {
    return { kind: "node", nodeId: first };
  }
  if (
    kind === "output" &&
    (fields.length === 2 || fields.length === 3) &&
    first &&
    second
  ) {
    if (fields.length === 3 && third) {
      return { kind: "output", nodeId: first, port: second, historyId: third };
    }
    return { kind: "output", nodeId: first, port: second };
  }
  if (kind === "artifact" && fields.length === 3 && first && second && third) {
    const schemaVersion = Number(third);
    if (!Number.isInteger(schemaVersion)) return null;
    return {
      kind: "artifact",
      ref: {
        artifact_id: first,
        artifact_type: second,
        schema_version: schemaVersion,
      },
    };
  }
  if (kind === "flow" && fields.length === 0) {
    return { kind: "flow" };
  }
  if (kind === "decision-queue" && fields.length === 1 && first) {
    return { kind: "decision-queue", nodeId: first };
  }
  if (kind === "live-tool" && fields.length === 2 && first === "v2") {
    return decodeLiveTool(second);
  }
  if (kind === "live-tool" && fields.length === 1 && first) {
    return { kind: "live-tool", nodeId: first };
  }
  if (
    kind === "review-slot" &&
    fields.length === 1 &&
    (first === "source" || first === "output")
  ) {
    return { kind: "review-slot", role: first };
  }
  return null;
}

function encodePart(value: string): string {
  return encodeURIComponent(value);
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function paneParamPresent(params: StageParams): boolean {
  return params.getAll(STAGE_PANE_PARAM).some((value) => value.trim() !== "");
}

function readTokens(params: StageParams, name: string): string[] {
  const tokens: string[] = [];
  for (const value of params.getAll(name)) {
    for (const part of value.split(",")) {
      const token = part.trim();
      if (token) tokens.push(token);
    }
  }
  return tokens;
}

function decodeTokens(tokens: readonly string[], limit: number): PaneSource[] {
  const sources: PaneSource[] = [];
  for (const token of tokens) {
    const source = decodePaneSource(token);
    if (!source) continue;
    sources.push(source);
    if (sources.length === limit) break;
  }
  return sources;
}

function extraSources(view: StageView): PaneSource[] {
  const indexes = new Map<string, number>();
  for (const id of leafPaneIds(view.root)) {
    const source = view.panes[id]?.source;
    if (source && source.kind !== "review-slot" && source.kind !== "chooser")
      indexes.set(id, indexes.size);
  }
  return sourcesInIndexOrder(view, indexes, 2);
}

function itemIndexFrom(raw: string | null): number {
  const item = Number.parseInt(raw ?? "1", 10);
  return Number.isFinite(item) && item > 0 ? item - 1 : 0;
}

function itemParam(index: number): string {
  const zeroBased = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  return String(zeroBased + 1);
}

/**
 * Panes in a row while there are few: `0`, `r(0,1)`, `r(0,r(1,2))`. Four or more
 * fill a grid instead of thin columns: the panes split in half, the halves
 * stacked, and each half cut the other way again (`c(r(0,1),r(2,3))`), so up to
 * {@link MAX_STAGE_PANES} panes each keep a usable share of the Stage.
 */
function defaultLayout(count: number): LayoutNode {
  const total = Math.max(1, count);
  if (total <= 3) return rowOfPanes(0, total);
  return balancedLayout(0, total, "col");
}

/** `count` panes from `start`, side by side: `r(0,r(1,2))`. */
function rowOfPanes(start: number, count: number): LayoutNode {
  let node: LayoutNode = { kind: "leaf", index: start + count - 1 };
  for (let index = start + count - 2; index >= start; index -= 1) {
    node = {
      kind: "split",
      axis: "row",
      first: { kind: "leaf", index },
      second: node,
    };
  }
  return node;
}

/** Halves on `axis`, each halved the other way, until a half is one pane. */
function balancedLayout(
  start: number,
  count: number,
  axis: SplitAxis,
): LayoutNode {
  if (count === 1) return { kind: "leaf", index: start };
  const firstCount = Math.ceil(count / 2);
  const next: SplitAxis = axis === "row" ? "col" : "row";
  return {
    kind: "split",
    axis,
    first: balancedLayout(start, firstCount, next),
    second: balancedLayout(start + firstCount, count - firstCount, next),
  };
}

/** Review's source and output stay paired. Each extra pane is a row to the right. */
function reviewLayout(extraCount: number): LayoutNode {
  let node: LayoutNode = {
    kind: "split",
    axis: "row",
    first: { kind: "leaf", index: 0 },
    second: { kind: "leaf", index: 1 },
  };
  for (let index = 0; index < extraCount; index += 1) {
    node = {
      kind: "split",
      axis: "row",
      first: node,
      second: { kind: "leaf", index: index + 2 },
    };
  }
  return node;
}

function parseLayout(input: string, count: number): LayoutNode | null {
  let cursor = 0;

  function skipSpace(): void {
    while (input[cursor] === " " || input[cursor] === "\t") cursor += 1;
  }

  function parseExpr(): LayoutNode | null {
    skipSpace();
    const marker = input[cursor];
    if (marker === "r" || marker === "c") {
      cursor += 1;
      skipSpace();
      if (input[cursor] !== "(") return null;
      cursor += 1;
      const first = parseExpr();
      if (!first) return null;
      skipSpace();
      if (input[cursor] !== ",") return null;
      cursor += 1;
      const second = parseExpr();
      if (!second) return null;
      skipSpace();
      if (input[cursor] !== ")") return null;
      cursor += 1;
      return {
        kind: "split",
        axis: marker === "r" ? "row" : "col",
        first,
        second,
      };
    }
    if (marker === undefined || marker < "0" || marker > "9") return null;
    const start = cursor;
    while (cursor < input.length) {
      const digit = input[cursor];
      if (digit === undefined || digit < "0" || digit > "9") break;
      cursor += 1;
    }
    const index = Number(input.slice(start, cursor));
    if (!Number.isInteger(index) || index < 0 || index >= count) return null;
    return { kind: "leaf", index };
  }

  const expr = parseExpr();
  skipSpace();
  if (!expr || cursor !== input.length || !usesEachIndexOnce(expr, count)) {
    return null;
  }
  return expr;
}

function usesEachIndexOnce(node: LayoutNode, count: number): boolean {
  const seen = new Set<number>();
  const visit = (current: LayoutNode): boolean => {
    if (current.kind === "leaf") {
      if (seen.has(current.index)) return false;
      seen.add(current.index);
      return true;
    }
    return visit(current.first) && visit(current.second);
  };
  return visit(node) && seen.size === count;
}

function compileLayout(layout: LayoutNode): SplitNode {
  let nextSplit = 0;
  const visit = (node: LayoutNode): SplitNode => {
    if (node.kind === "leaf") return { kind: "leaf", paneId: `p${node.index}` };
    const id = `s${nextSplit}`;
    nextSplit += 1;
    return {
      kind: "split",
      id,
      axis: node.axis,
      ratio: PARSED_RATIO,
      first: visit(node.first),
      second: visit(node.second),
    };
  };
  return visit(layout);
}

function layoutParam(
  root: SplitNode,
  indexes: ReadonlyMap<string, number>,
): string | null {
  const text = formatLayout(root, indexes);
  if (text === null) return null;
  const count = leafPaneIds(root).length;
  if (count > 2) return text;
  if (count === 2 && text !== "r(0,1)") return text;
  return null;
}

function formatLayout(
  node: SplitNode,
  indexes: ReadonlyMap<string, number>,
): string | null {
  if (node.kind === "leaf") {
    const index = indexes.get(node.paneId);
    if (index === undefined) return null;
    return String(index);
  }
  const first = formatLayout(node.first, indexes);
  const second = formatLayout(node.second, indexes);
  if (first === null || second === null) return null;
  const axis = node.axis === "row" ? "r" : "c";
  return `${axis}(${first},${second})`;
}

/**
 * Parsed views number panes `p0`… in param order, and layout indexes use
 * those numbers, so `r(1,0)` survives a round trip. Any other id falls back
 * to leaf order.
 */
function paneIndexes(root: SplitNode): Map<string, number> {
  const leaves = leafPaneIds(root);
  const numeric = new Map<string, number>();
  const seen = new Set<number>();
  for (const paneId of leaves) {
    const index = numericIndex(paneId);
    if (index === null || seen.has(index)) return leafOrderIndexes(leaves);
    seen.add(index);
    numeric.set(paneId, index);
  }
  for (let index = 0; index < leaves.length; index += 1) {
    if (!seen.has(index)) return leafOrderIndexes(leaves);
  }
  return numeric;
}

function numericIndex(paneId: string): number | null {
  const match = /^p(\d+)$/.exec(paneId);
  const raw = match?.[1];
  if (raw === undefined) return null;
  return Number(raw);
}

function leafOrderIndexes(leaves: readonly string[]): Map<string, number> {
  const indexes = new Map<string, number>();
  leaves.forEach((paneId, index) => indexes.set(paneId, index));
  return indexes;
}

function sourcesInIndexOrder(
  view: StageView,
  indexes: ReadonlyMap<string, number>,
  offset = 0,
): PaneSource[] {
  const ordered: PaneSource[] = [];
  for (const [paneId, index] of indexes) {
    const source = view.panes[paneId]?.source;
    if (!source) continue;
    // URL panes reopen as p0, p1, ... after dropping choosers.
    if (source.kind === "live-tool" && source.targetMapPaneIds) {
      const targetMapPaneIds = source.targetMapPaneIds.flatMap((id) => {
        const target = indexes.get(id);
        return target == null ? [] : [`p${target + offset}`];
      });
      ordered[index] = { ...source, targetMapPaneIds };
    } else ordered[index] = source;
  }
  return ordered;
}

/**
 * The tree without its chooser leaves. A split that loses one side collapses
 * into the side it keeps; null when every pane is a chooser.
 */
function withoutChooserLeaves(
  node: SplitNode,
  panes: Readonly<Record<string, StagePane>>,
): SplitNode | null {
  if (node.kind === "leaf") {
    return panes[node.paneId]?.source.kind === "chooser" ? null : node;
  }
  const first = withoutChooserLeaves(node.first, panes);
  const second = withoutChooserLeaves(node.second, panes);
  if (first === null) return second;
  if (second === null) return first;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function leafPaneIds(node: SplitNode): string[] {
  if (node.kind === "leaf") return [node.paneId];
  return [...leafPaneIds(node.first), ...leafPaneIds(node.second)];
}

function relativeHref(href: string): string {
  const url = new URL(href);
  return `${url.pathname}${url.search}${url.hash}`;
}
