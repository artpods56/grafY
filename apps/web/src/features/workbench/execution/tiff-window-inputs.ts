import { t } from "@/lib/i18n";
import type { ArtifactRef, SavedGraphOrigin } from "@/lib/api/contract";
import {
  exceedsSingleCropLimit,
  singleCropError,
} from "../authoring/tiff-crop";
import { isSelectArea } from "../authoring/tiff-window-commands";
import type { WorkflowNode, WorkflowEdge } from "../authoring/types";

type Size = { width: number; height: number };
export type WindowSize = Size | "loading" | "failed";
export type WindowSizes = ReadonlyMap<string, WindowSize>;
type Split = { width: number; height: number; index?: number };
export type WindowRead = {
  id: string;
  page?: number;
  virtual?: boolean;
  splits?: Split[];
};
type Dimensions = Size & { col?: number; row?: number };
function splitSize(input: Dimensions, split: Split) {
  const { width, height, index } = split;
  const col = input.col ?? 0,
    row = input.row ?? 0;
  const columns = Math.ceil(((col % width) + input.width) / width);
  function span(start: number, length: number, step: number, at?: number) {
    const offset = start % step;
    const first = Math.min(length, step - offset);
    if (at === undefined)
      return { size: Math.max(first, Math.min(step, length - first)), start };
    const begin = at === 0 ? start : start - offset + at * step;
    return {
      start: begin,
      size: Math.min(at === 0 ? first : step, start + length - begin),
    };
  }
  const x = span(
    col,
    input.width,
    width,
    index === undefined ? undefined : index % columns,
  );
  const y = span(
    row,
    input.height,
    height,
    index === undefined ? undefined : Math.floor(index / columns),
  );
  return { col: x.start, row: y.start, width: x.size, height: y.size };
}
export function effectiveSize(
  size: Dimensions,
  splits: Split[] = [],
): Dimensions {
  return splits.reduce<Dimensions>(
    (area, split) => splitSize(area, split),
    size,
  );
}
export function readKey(read: WindowRead) {
  const key = read.page === undefined ? read.id : `${read.id}:${read.page}`;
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
            page: virtual && !page ? undefined : page,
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
    if (isSelectArea(spec)) return select(producer, splits);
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
      return Array.from(
        { length: Math.max(1, refs(selector.id, "tiff").length) },
        () => size,
      );
    }
    const requested =
      typeof page === "number" &&
      Number.isSafeInteger(page) &&
      page >= 0 &&
      !bound(selector.id, "page")
        ? page
        : undefined;
    return trace(selector.id, "tiff", requested, splits);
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
