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
export type WindowRead = { id: string; page?: number };
export function readKey(read: WindowRead) {
  return read.page === undefined ? read.id : `${read.id}:${read.page}`;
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
  function read(ref: ArtifactRef, page: number): WindowRead {
    return ref.artifact_type === "image.tiff_window"
      ? { id: ref.artifact_id }
      : { id: ref.artifact_id, page };
  }
  const edge = incoming(node.id, "window");
  const upstream = edge ? byId.get(edge.source) : null;
  const selector =
    spec.operator_version === 1
      ? node
      : upstream && isSelectArea(upstream.data.spec)
        ? upstream
        : null;
  if (selector) {
    const { width, height, page = 0, scope } = selector.data.config;
    if (bound(selector.id, "scope")) return [];
    if (
      scope === "Selected area" ||
      (spec.operator_version === 1 && scope === undefined)
    ) {
      if (bound(selector.id, "width") || bound(selector.id, "height"))
        return [];
      if (
        typeof width !== "number" ||
        typeof height !== "number" ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1
      )
        return [];
      const count = Math.max(1, refs(selector.id, "tiff").length);
      return Array.from({ length: count }, () => ({ width, height }));
    }
    const inputs = refs(selector.id, "tiff");
    // A window supplies its own page even if the page config has a wire.
    if (inputs.every((ref) => ref.artifact_type === "image.tiff_window"))
      return inputs.map((ref) => ({ id: ref.artifact_id }));
    if (
      typeof page !== "number" ||
      !Number.isSafeInteger(page) ||
      page < 0 ||
      bound(selector.id, "page")
    )
      return [];
    return inputs.map((ref) => read(ref, page));
  }
  return refs(node.id, "window").map((ref) => read(ref, 0));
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
