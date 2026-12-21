import { t } from "@/lib/i18n";
import type { ArtifactRef, SavedGraphOrigin } from "@/lib/api/contract";
import {
  exceedsSingleCropLimit,
  singleCropError,
} from "../authoring/tiff-crop";
import { isSelectArea } from "../authoring/tiff-window-commands";
import type { WorkflowNode, WorkflowEdge } from "../authoring/types";

type Size = { width: number; height: number };
export type WindowSize = Size | "loading" | "failed" | "deferred";
export type WindowSizes = ReadonlyMap<string, WindowSize>;
type Split = { width: number; height: number; index?: number };
export type WindowRead = {
  id: string;
  page: number | undefined;
  virtual?: boolean;
  splits?: Split[];
};
type Dimensions = Size & { col?: number; row?: number };

// Full cells are interchangeable only when they have the same alignment on
// every subsequent grid. Their origins repeat at the least common multiple.
function gridPeriod(step: number, downstream: number) {
  if (!Number.isFinite(downstream)) return Infinity;
  let a = step,
    b = downstream;
  while (b) [a, b] = [b, a % b];
  const period = (step / a) * downstream;
  return Number.isSafeInteger(period) ? period : Infinity;
}

function* spans(
  start: number,
  length: number,
  step: number,
  period: number,
  at?: number,
) {
  const end = start + length;
  const repeat = Math.ceil(start / step) * step + period;
  let cursor =
    at === undefined || at === 0 ? start : start - (start % step) + at * step;
  while (cursor < end) {
    const size = Math.min(end - cursor, step - (cursor % step));
    yield { start: cursor, size };
    if (at !== undefined) return;
    cursor += size;
    // The trailing partial cell can have a different column count.
    if (cursor >= repeat) cursor = Math.max(cursor, end - (end % step));
  }
}

export function effectiveSize(
  size: Dimensions,
  splits: Split[] = [],
): Size | "deferred" {
  if (!splits.length) return size;
  // Preflight runs during render. Bound recursion and charge both candidate
  // cells and boundary comparisons to the same per-evaluation budget.
  if (splits.length > 256) return "deferred";
  let budget = 4096;
  let xPeriod = 1,
    yPeriod = 1;
  const grids: { split: Split; xPeriod: number; yPeriod: number }[] = [];
  for (const split of [...splits].reverse()) {
    xPeriod = gridPeriod(split.width, xPeriod);
    yPeriod = gridPeriod(split.height, yPeriod);
    grids.push({ split, xPeriod, yPeriod });
  }
  grids.reverse();
  const maxWidth = Math.min(size.width, ...splits.map((split) => split.width));
  const maxHeight = Math.min(
    size.height,
    ...splits.map((split) => split.height),
  );
  const lastPick = splits.findLastIndex((split) => split.index !== undefined);
  const remaining = splits.slice(lastPick + 1);
  const widths = remaining.map((split) => split.width);
  const heights = remaining.map((split) => split.height);
  let largest: Size = { width: 0, height: 0 };

  // Successive unpicked grids cut each axis at the union of their page-aligned
  // boundaries. Scan those intervals independently instead of building every tile.
  function largestSpan(start: number, length: number, steps: number[]) {
    if (!steps.length) return length;
    const end = start + length;
    const limit = Math.min(length, ...steps);
    let largest = 0;
    for (let cursor = start; cursor < end;) {
      budget -= steps.length;
      if (budget < 0) return 0;
      let size = end - cursor;
      for (const step of steps) size = Math.min(size, step - (cursor % step));
      largest = Math.max(largest, size);
      if (largest === limit) break;
      cursor += size;
    }
    return largest;
  }

  // A row-major pick couples the axes through its parent's column count.
  // Visit possible parents lazily, preserving each cell's actual origin.
  function visit(
    { col = 0, row = 0, width, height }: Dimensions,
    depth: number,
  ) {
    const grid = grids[depth];
    if (!grid || depth > lastPick) {
      const w = largestSpan(col, width, widths);
      const h = largestSpan(row, height, heights);
      if (w * h > largest.width * largest.height)
        largest = { width: w, height: h };
      return;
    }
    const { split, xPeriod, yPeriod } = grid;
    const { index } = split;
    const columns = Math.ceil(((col % split.width) + width) / split.width);
    const xIndex = index === undefined ? undefined : index % columns;
    const yIndex =
      index === undefined ? undefined : Math.floor(index / columns);
    for (const y of spans(row, height, split.height, yPeriod, yIndex)) {
      if (--budget < 0) return;
      for (const x of spans(col, width, split.width, xPeriod, xIndex)) {
        if (--budget < 0) return;
        if (x.size * y.size <= largest.width * largest.height) continue;
        visit(
          { col: x.start, row: y.start, width: x.size, height: y.size },
          depth + 1,
        );
        if (budget < 0) return;
        if (largest.width === maxWidth && largest.height === maxHeight) return;
      }
    }
  }
  visit(size, 0);
  if (budget < 0 && !exceedsSingleCropLimit(largest)) return "deferred";
  return largest;
}

export function readKey(read: WindowRead) {
  const key = `${read.id}:${read.page ?? "wired"}`;
  return read.splits?.length ? key + JSON.stringify(read.splits) : key;
}

export function tiffWindowInputs(
  node: WorkflowNode,
  byId: ReadonlyMap<string, WorkflowNode>,
  edges: readonly WorkflowEdge[],
  origins: readonly SavedGraphOrigin[],
): readonly (WindowRead | Size)[] {
  const { spec, config } = node.data;
  if (
    spec.operator_id !== "ocr.detect_tiff_text" ||
    config.strategy !== "Single crop" ||
    ![1, 2].includes(spec.operator_version)
  )
    return [];
  function incoming(id: string, port: string) {
    return edges.find(
      (e) =>
        e.data?.enabled !== false && e.target === id && e.targetPort === port,
    );
  }
  function origin(id: string, port: string) {
    return origins.find((o) => o.to_node === id && o.to_port === port);
  }
  function bound(id: string, field: string) {
    return !!(incoming(id, "config." + field) || origin(id, "config." + field));
  }
  if (bound(node.id, "strategy")) return [];
  function refs(id: string, port: string): readonly ArtifactRef[] {
    const edge = incoming(id, port);
    const producer = edge ? byId.get(edge.source) : null;
    const fresh =
      producer?.data.execution.status === "succeeded" &&
      producer.data.run?.status === "succeeded";
    const value = edge
      ? fresh
        ? producer.data.run?.outputs.find((o) => o.port === edge.sourcePort)
            ?.value
        : null
      : origin(id, port)?.value;
    if (!value) return [];
    return "item_refs" in value ? value.item_refs : [value];
  }
  const seen = new Set<string>();
  function trace(
    id: string,
    port: string,
    page: number | undefined,
    splits: Split[] = [],
    pick?: number,
  ): readonly (WindowRead | Size)[] {
    if (seen.has(id)) return [];
    seen.add(id);
    const values = refs(id, port);
    if (values.length) {
      const chosen = pick === undefined ? values : values.slice(pick, pick + 1);
      return chosen.flatMap((ref): WindowRead[] => {
        const virtual = ref.artifact_type === "image.virtual_raster";
        if (!virtual && page === undefined) return [];
        return [
          {
            id: ref.artifact_id,
            virtual,
            page,
            splits,
          },
        ];
      });
    }
    const edge = incoming(id, port);
    const producer = edge ? byId.get(edge.source) : undefined;
    if (!producer) return [];
    const key = producer.id;
    const { spec, config } = producer.data;
    if (isSelectArea(spec)) return select(producer, splits, pick);
    if (spec.operator_id === "image.preprocess")
      return trace(key, "tiff", page, splits, pick);
    if (spec.operator_id === "gis.raster.mask")
      return trace(key, "raster", page, splits, pick);
    if (spec.operator_id === "sequence.item_at") {
      const index = config.index ?? 0;
      if (
        bound(key, "index") ||
        typeof index !== "number" ||
        !Number.isSafeInteger(index) ||
        index < 0
      )
        return [];
      return trace(key, "items", page, splits, index);
    }
    if (
      spec.operator_id === "ocr.split_tiff_windows" &&
      spec.operator_version === 2
    ) {
      if (bound(key, "tile_width") || bound(key, "tile_height")) return [];
      const width = Number(config.tile_width ?? 12000),
        height = Number(config.tile_height ?? 12000);
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 600 ||
        height < 600
      )
        return [];
      // Transparent cells can disappear. Only materialized results reveal their indices.
      const split = {
        width: Math.floor(width / 600) * 600,
        height: Math.floor(height / 600) * 600,
        index: config.skip_empty === false ? pick : undefined,
      };
      return trace(key, "window", 0, [split, ...splits]);
    }
    return [];
  }
  function select(
    selector: WorkflowNode,
    splits: Split[],
    pick?: number,
  ): readonly (WindowRead | Size)[] {
    const { width, height, col, row, page = 0, scope } = selector.data.config;
    if (bound(selector.id, "scope")) return [];
    if (
      scope === "Selected area" ||
      (selector === node && scope === undefined)
    ) {
      if (
        bound(selector.id, "width") ||
        bound(selector.id, "height") ||
        typeof width !== "number" ||
        typeof height !== "number" ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1
      )
        return [];
      const size = effectiveSize(
        { width, height, col: Number(col ?? 0), row: Number(row ?? 0) },
        splits,
      );
      if (size === "deferred") return [];
      const count = refs(selector.id, "tiff").length;
      if (pick !== undefined) return count > 0 && pick >= count ? [] : [size];
      return Array.from({ length: Math.max(1, count) }, () => size);
    }
    const requested =
      typeof page === "number" &&
      Number.isSafeInteger(page) &&
      page >= 0 &&
      !bound(selector.id, "page")
        ? page
        : undefined;
    return trace(selector.id, "tiff", requested, splits, pick);
  }
  return spec.operator_version === 1
    ? select(node, [])
    : trace(node.id, "window", 0);
}

export function tiffWindowIssue(
  node: WorkflowNode,
  byId: ReadonlyMap<string, WorkflowNode>,
  edges: readonly WorkflowEdge[],
  origins: readonly SavedGraphOrigin[],
  sizes?: WindowSizes,
) {
  const inputs = tiffWindowInputs(node, byId, edges, origins);
  const dimensions = inputs.map((item) =>
    "id" in item ? sizes?.get(readKey(item)) : item,
  );
  if (dimensions.includes("failed")) return t("preflight.tiffReadFailed");
  if (dimensions.some((size) => !size || size === "loading"))
    return t("preflight.checkingTiff");
  const over = dimensions.flatMap((size, index) =>
    typeof size === "object" && exceedsSingleCropLimit(size)
      ? [{ size, index }]
      : [],
  );
  const first = over[0];
  if (!first) return null;
  const prefix =
    inputs.length > 1
      ? t("preflight.oversizedWindows", {
          count: over.length,
          index: first.index + 1,
        }) + " "
      : "";
  return prefix + singleCropError(first.size);
}
