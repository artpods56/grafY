import type { InstanceStateName } from "@/lib/api";
import { t } from "@/lib/i18n";

import { readFailureCopy } from "../../run/read-failure";
import type {
  FailureAction,
  ServerFailureDetail,
} from "../../run/failure-copy";
import type {
  EngineKeyState,
  PreflightBlock,
  PreflightFix,
} from "../../run/run-preflight";

/**
 * The Steps panel (§7.5), pure: rows in topological order, engines folded into
 * their consumers, Needs attention, and the summary line. `interrupted` is a
 * Run-level failure and never appears here.
 */

export type StepNodeKind = "step" | "engine" | "call" | "input" | "output";

export interface StepsModelNode {
  readonly id: string;
  readonly title: string;
  readonly operatorId: string;
  readonly kind: StepNodeKind;
  readonly position: { readonly x: number; readonly y: number };
  /** A call step's Graph. */
  readonly calleeGraphId?: string;
  readonly calleeName?: string;
  /** An engine's service host ("api.mistral.ai"), when its settings name one. */
  readonly host?: string | null;
  /** An input's title on this step, for a failure that names a port. */
  readonly inputTitles?: Readonly<Record<string, string>>;
}

export interface StepsModelEdge {
  readonly source: string;
  readonly target: string;
  readonly enabled: boolean;
}

export interface StepsModelState {
  readonly state: InstanceStateName;
  readonly lastResultFingerprint: string | null;
  readonly errorCode?: string | null;
  readonly errorDetail?: ServerFailureDetail | null;
  readonly error?: string | null;
}

export interface StepsModelInput {
  readonly nodes: readonly StepsModelNode[];
  readonly edges: readonly StepsModelEdge[];
  /** Null while the instance states are still loading. */
  readonly states: Readonly<Record<string, StepsModelState>> | null;
  readonly keys: Readonly<Record<string, EngineKeyState>>;
  /** Before you run's blockers (missing engine, key, input; waits for). */
  readonly blocked: readonly PreflightBlock[];
  /** A working mapped step's item count. */
  readonly itemsOf?: (
    nodeId: string,
  ) => { readonly done: number; readonly total: number } | null;
  /** Whether a failed page of this step can be taken off its list. */
  readonly canRemoveItem?: (nodeId: string, itemIndex: number) => boolean;
  /** Steps that read a corrected output without its corrections. */
  readonly rawPortReads?: readonly StepsRawPortRead[];
}

export type StepChip =
  | "upToDate"
  | "outOfDate"
  | "notRun"
  | "waiting"
  | "working"
  | "failed"
  | "loading";

export interface EngineLine {
  readonly id: string;
  readonly title: string;
  readonly host: string | null;
  readonly key: EngineKeyState["kind"] | null;
  readonly text: string;
}

export interface SpineLane {
  /** Direct edge from the immediately previous row on the main spine. */
  readonly above: boolean;
  /** Direct edge to the immediately next row on the main spine. */
  readonly below: boolean;
  /** Skip-edge arriving from an earlier non-adjacent row via the bus lane. */
  readonly busIn: boolean;
  /** Skip-edge leaving to a later non-adjacent row via the bus lane. */
  readonly busOut: boolean;
  /** A skip-edge from above passes through this row on the bus lane. */
  readonly busThrough: boolean;
}

export interface StepRowModel {
  readonly id: string;
  readonly title: string;
  readonly kind: Exclude<StepNodeKind, "engine">;
  readonly chip: StepChip;
  readonly engines: readonly EngineLine[];
  /** "57 of 200 pages", or with failures "198 of 200 pages · 2 failed". */
  readonly progress: string | null;
  /** Active mapped-step item count (null unless working with known items). */
  readonly items: { readonly done: number; readonly total: number } | null;
  readonly reason: string | null;
  readonly calleeGraphId: string | null;
  readonly calleeName: string | null;
  readonly attention: boolean;
  /** Its stored output is from an earlier version of the step (dimmed). */
  readonly earlier: boolean;
  /** The stored output's fingerprint; null when nothing is stored. */
  readonly resultFingerprint: string | null;
  /** Failed on `items_failed` (Retry failed pages applies). */
  readonly itemsFailed: boolean;
  /** An engine of this step needs a key. */
  readonly engineMissingKey: string | null;
  /** The step has an empty engine input. */
  readonly needsEngine: boolean;
  /** DAG spine connector geometry for this row in unfiltered topological order. */
  readonly spine: SpineLane;
}

/** The command an attention row's button runs. */
export type AttentionAction =
  | FailureAction
  | PreflightFix
  /** Re-point a raw-port edge to the Corrections output (§8.3). */
  | "steps.useCorrected";

/** A step reading a corrected output's raw port (`rawPortReads`). */
export interface StepsRawPortRead {
  readonly edgeId: string;
  readonly consumerId: string;
  readonly producerId: string;
}

export interface AttentionItem {
  readonly key: string;
  readonly nodeId: string;
  readonly sentence: string;
  /** What running again keeps ("198 pages are done…"). */
  readonly note: string | null;
  readonly action: AttentionAction | null;
  readonly actionLabel: string | null;
  readonly engineNodeId: string | null;
  /** The failed page (0-based) **Remove from the list** takes off, if it can. */
  readonly removeItemIndex: number | null;
  /** The raw-port edge **Use corrected text** re-points. */
  readonly edgeId?: string;
}

export interface StepsModel {
  /** Live operator positions for spatial previews, including service engines. */
  readonly nodes?: ReadonlyMap<string, StepsModelNode>;
  readonly rows: readonly StepRowModel[];
  /** Rebuild connectors within each graph after partitioning the ordered rows. */
  readonly edges?: readonly StepsModelEdge[];
  /** An engine can be outside the graph of every step using it. */
  readonly engines?: readonly StepsModelNode[];
  readonly attention: readonly AttentionItem[];
  readonly summary: string;
  readonly counts: {
    readonly steps: number;
    readonly outOfDate: number;
    readonly failed: number;
  };
}

export type StepsFilter = "all" | "attention" | "outOfDate";

/** The chip a step's instance state reads as (§10.5). */
export function stepChip(
  state: StepsModelState | undefined,
  loaded: boolean,
): StepChip {
  if (!state) return loaded ? "notRun" : "loading";
  switch (state.state) {
    case "fresh":
      return "upToDate";
    case "stale":
      return state.lastResultFingerprint === null ? "notRun" : "outOfDate";
    case "queued":
      return "waiting";
    case "running":
      return "working";
    case "failed":
      return "failed";
  }
  return "loading";
}

/**
 * Topological order over the rows, ties broken by canvas position: top to
 * bottom, then left to right. A cycle (never valid, but a document may hold
 * one mid-edit) falls back to position order for what is left.
 *
 * The node shape is structural — any graph node carrying `id` and `position`
 * can be ordered, so the Stage's source picker reuses the Steps panel's
 * reading order without mapping types first.
 */
export function topologicalOrder<
  Node extends {
    readonly id: string;
    readonly position: { readonly x: number; readonly y: number };
  },
>(
  nodes: readonly Node[],
  edges: readonly Pick<StepsModelEdge, "source" | "target" | "enabled">[],
): Node[] {
  const ids = new Set(nodes.map((node) => node.id));
  const indegree = new Map(nodes.map((node) => [node.id, 0]));
  const next = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge.enabled || !ids.has(edge.source) || !ids.has(edge.target))
      continue;
    if (edge.source === edge.target) continue;
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
    next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
  }
  const byPosition = (a: Node, b: Node) =>
    a.position.y - b.position.y ||
    a.position.x - b.position.x ||
    a.id.localeCompare(b.id);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const ready = nodes.filter((node) => indegree.get(node.id) === 0);
  const out: Node[] = [];
  const placed = new Set<string>();
  while (ready.length > 0) {
    ready.sort(byPosition);
    const node = ready.shift();
    if (!node) break;
    out.push(node);
    placed.add(node.id);
    for (const target of next.get(node.id) ?? []) {
      const left = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, left);
      const targetNode = byId.get(target);
      if (left === 0 && targetNode) ready.push(targetNode);
    }
  }
  const rest = nodes.filter((node) => !placed.has(node.id)).sort(byPosition);
  return [...out, ...rest];
}

/**
 * Computes two-lane DAG spine geometry over topologically ordered rows:
 * - Main lane: connects adjacent rows (i → i+1) when a direct enabled edge joins them.
 * - Bus lane: carries skip-edges (i → j where j > i+1) via out-elbow / through / in-elbow.
 * Edges involving engines or nodes outside `rows` are ignored.
 */
export function spineLanes(
  rows: readonly { readonly id: string }[],
  edges: readonly StepsModelEdge[],
): SpineLane[] {
  const indexById = new Map(rows.map((row, index) => [row.id, index]));
  const lanes = rows.map(() => ({
    above: false,
    below: false,
    busIn: false,
    busOut: false,
    busThrough: false,
  }));
  for (const edge of edges) {
    if (!edge.enabled) continue;
    const from = indexById.get(edge.source);
    const to = indexById.get(edge.target);
    if (from === undefined || to === undefined || from >= to) continue;
    if (to === from + 1) {
      const sourceLane = lanes[from];
      const targetLane = lanes[to];
      if (sourceLane) sourceLane.below = true;
      if (targetLane) targetLane.above = true;
    } else {
      const sourceLane = lanes[from];
      const targetLane = lanes[to];
      if (sourceLane) sourceLane.busOut = true;
      if (targetLane) targetLane.busIn = true;
      for (let k = from + 1; k < to; k += 1) {
        const throughLane = lanes[k];
        if (throughLane) throughLane.busThrough = true;
      }
    }
  }
  return lanes;
}

function keyWord(key: EngineKeyState | undefined): string | null {
  if (!key) return null;
  if (key.kind === "configured") return t("steps.key.ok");
  return key.kind === "missing"
    ? t("steps.key.missing")
    : t("steps.key.saving");
}

function rawIndex(
  detail: ServerFailureDetail | null | undefined,
): number | null {
  if (!detail) return null;
  if (typeof detail.first === "number") return detail.first;
  const items = detail.items;
  if (Array.isArray(items)) {
    const first = items[0] as { index?: unknown } | undefined;
    if (first && typeof first.index === "number") return first.index;
  }
  return null;
}

function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fixLabel(fix: PreflightFix): string {
  if (fix === "step.addKey") return t("failure.action.addKey");
  if (fix === "step.pickEngine") return t("failure.action.pickEngine");
  return t("failure.action.showStep");
}

/** The blocker kinds Needs attention lists before a Run (§7.5). */
const ATTENTION_BLOCKS = new Set([
  "missing_engine",
  "missing_key",
  "missing_input",
]);

export function stepsModel(input: StepsModelInput): StepsModel {
  const { nodes, edges, states, keys, blocked } = input;
  const loaded = states !== null;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const live = edges.filter((edge) => edge.enabled);
  const rowNodes = nodes.filter((node) => node.kind !== "engine");
  const ordered = topologicalOrder(rowNodes, edges);

  const enginesOf = (nodeId: string) =>
    live.flatMap((edge) => {
      const source = byId.get(edge.source);
      return edge.target === nodeId && source?.kind === "engine"
        ? [source]
        : [];
    });

  const blocksOf = new Map<string, PreflightBlock[]>();
  for (const block of blocked) {
    blocksOf.set(block.nodeId, [...(blocksOf.get(block.nodeId) ?? []), block]);
  }

  const lanes = spineLanes(ordered, edges);
  const rows: StepRowModel[] = [];
  const attention: AttentionItem[] = [];
  for (const [rowIdx, node] of ordered.entries()) {
    const state = states?.[node.id];
    const chip = stepChip(state, loaded);
    const engines = enginesOf(node.id);
    const engineLines = engines.map((engine) => ({
      id: engine.id,
      title: engine.title,
      host: engine.host ?? null,
      key: keys[engine.id]?.kind ?? null,
      text: [engine.title, keyWord(keys[engine.id]), engine.host ?? null]
        .filter((part): part is string => Boolean(part))
        .join(" · "),
    }));
    const engineMissingKey =
      engines.find((engine) => keys[engine.id]?.kind === "missing")?.id ?? null;
    const own = blocksOf.get(node.id) ?? [];
    const kind = node.kind === "engine" ? "step" : node.kind;

    let progress: string | null = null;
    let reason: string | null = null;
    const waits = own.find((block) => block.kind === "upstream");
    if (waits && chip !== "failed") reason = waits.sentence;

    let itemsFailed = false;
    let needsAttention = false;
    if (chip === "failed" && state) {
      const copy = readFailureCopy(
        {
          code: state.errorCode,
          detail: state.errorDetail,
          message: state.error,
        },
        {
          step: node.title,
          nodeId: node.id,
          titleOf: (id) => byId.get(id)?.title,
          inputTitleOf: (id, port) => byId.get(id)?.inputTitles?.[port],
          engines: engines.map((engine) => ({
            id: engine.id,
            title: engine.title,
          })),
        },
      );
      // A Run-level stop never shows as a step's failure (§7.4).
      if (copy.code !== "interrupted") {
        itemsFailed = copy.code === "items_failed";
        const index = itemsFailed ? rawIndex(state.errorDetail) : null;
        if (itemsFailed) {
          const detail = state.errorDetail ?? {};
          const total = numberOf(detail.total);
          const failed = numberOf(detail.count);
          const attempted = numberOf(detail.attempted) ?? total;
          if (total !== null && failed !== null && attempted !== null) {
            progress = t("steps.progressFailed", {
              done: Math.max(0, attempted - failed),
              total,
              failed,
            });
          }
        }
        needsAttention = true;
        attention.push({
          key: `${node.id}:failed`,
          nodeId: node.id,
          sentence: copy.sentence,
          note: copy.note ?? null,
          action: copy.action === "run.again" ? null : copy.action,
          actionLabel: copy.action === "run.again" ? null : copy.actionLabel,
          engineNodeId: copy.engineNodeId ?? engines[0]?.id ?? null,
          removeItemIndex:
            index !== null && (input.canRemoveItem?.(node.id, index) ?? false)
              ? index
              : null,
        });
      }
    } else {
      for (const [at, block] of own.entries()) {
        if (!ATTENTION_BLOCKS.has(block.kind)) continue;
        needsAttention = true;
        attention.push({
          key: `${node.id}:${block.kind}:${at}`,
          nodeId: node.id,
          sentence: block.sentence,
          note: null,
          action: block.fix,
          actionLabel: block.fix ? fixLabel(block.fix) : null,
          engineNodeId: block.engineNodeId ?? null,
          removeItemIndex: null,
        });
      }
    }

    for (const read of input.rawPortReads ?? []) {
      if (read.consumerId !== node.id) continue;
      needsAttention = true;
      attention.push({
        key: `${node.id}:rawPort:${read.edgeId}`,
        nodeId: node.id,
        sentence: t("steps.rawPort", {
          step: node.title,
          producer: byId.get(read.producerId)?.title ?? "",
        }),
        note: null,
        action: "steps.useCorrected",
        actionLabel: t("steps.useCorrected"),
        engineNodeId: null,
        removeItemIndex: null,
        edgeId: read.edgeId,
      });
    }

    rows.push({
      id: node.id,
      title: node.title,
      kind,
      chip,
      engines: engineLines,
      progress,
      items: null,
      reason,
      calleeGraphId: node.calleeGraphId ?? null,
      calleeName: node.calleeName ?? null,
      attention: needsAttention,
      earlier: chip === "outOfDate" || chip === "failed",
      resultFingerprint: state?.lastResultFingerprint ?? null,
      itemsFailed,
      engineMissingKey,
      needsEngine: own.some((block) => block.kind === "missing_engine"),
      spine: lanes[rowIdx] ?? {
        above: false,
        below: false,
        busIn: false,
        busOut: false,
        busThrough: false,
      },
    });
  }

  const counted = rows.filter(
    (row) => row.kind === "step" || row.kind === "call",
  );
  const counts = {
    steps: counted.length,
    outOfDate: counted.filter(
      (row) => row.chip === "outOfDate" || row.chip === "notRun",
    ).length,
    failed: counted.filter((row) => row.chip === "failed").length,
  };
  const parts = [t("steps.count", { count: counts.steps })];
  if (counts.outOfDate > 0)
    parts.push(t("steps.outOfDateCount", { count: counts.outOfDate }));
  if (counts.failed > 0)
    parts.push(t("steps.failedCount", { count: counts.failed }));

  return {
    rows: input.itemsOf ? withStepItems(rows, input.itemsOf) : rows,
    nodes: byId,
    edges: live,
    engines: nodes.filter((node) => node.kind === "engine"),
    attention,
    summary: parts.join(" · "),
    counts,
  };
}

/** Live counters do not affect topology, attention, or the summary. */
export function withStepItems(
  rows: readonly StepRowModel[],
  itemsOf: NonNullable<StepsModelInput["itemsOf"]>,
): readonly StepRowModel[] {
  return rows.map((row) => {
    if (row.chip !== "working") return row;
    const items = itemsOf(row.id);
    return items
      ? { ...row, items, progress: t("steps.progress", items) }
      : row;
  });
}

/** The rows a filter keeps. */
export function filterRows(
  rows: readonly StepRowModel[],
  filter: StepsFilter,
): readonly StepRowModel[] {
  if (filter === "attention") return rows.filter((row) => row.attention);
  if (filter === "outOfDate")
    return rows.filter(
      (row) => row.chip === "outOfDate" || row.chip === "notRun",
    );
  return rows;
}

/** The host of an engine's service address, from its settings, if any. */
export function engineHost(
  config: Readonly<Record<string, unknown>> | null | undefined,
): string | null {
  if (!config) return null;
  for (const field of ["base_url", "endpoint", "api_base", "url", "host"]) {
    const value = config[field];
    if (typeof value !== "string" || value.trim() === "") continue;
    try {
      return new URL(value).host || null;
    } catch {
      return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(value) ? value : null;
    }
  }
  return null;
}
