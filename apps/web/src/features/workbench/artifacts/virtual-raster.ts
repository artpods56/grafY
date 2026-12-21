import { readTiffWindow } from "./tiff-window";
import useSWR from "swr";

import type { ArtifactRef } from "@/lib/api/contract";
import { artifactInlineContentUrl } from "@/lib/api/artifacts";
import { record } from "./artifact-renderers/payload";

function invalid(): never {
  throw new Error("Invalid virtual raster");
}

function reference(value: unknown, type: string): ArtifactRef {
  const ref = record(value);
  if (
    !ref ||
    typeof ref.artifact_id !== "string" ||
    !ref.artifact_id.trim() ||
    ref.artifact_type !== type ||
    ref.schema_version !== 1
  )
    invalid();
  return {
    artifact_id: ref.artifact_id,
    ...(typeof ref.content_hash === "string"
      ? { content_hash: ref.content_hash }
      : {}),
    artifact_type: type,
    schema_version: 1,
  };
}

function step(value: unknown) {
  const item = record(value);
  if (
    !item ||
    typeof item.transform_id !== "string" ||
    !item.transform_id.trim()
  )
    invalid();
  const { transform_id, version = 1, config = {} } = item;
  const settings = record(config);
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !settings
  )
    invalid();
  return { transform_id, version, config: settings };
}

function mask(value: unknown) {
  const item = record(value);
  if (!item) invalid();
  const {
    page = 0,
    invert = false,
    simplify_tolerance_px = 0,
    fill = [255, 255, 255],
  } = item;
  if (
    typeof page !== "number" ||
    !Number.isSafeInteger(page) ||
    page < 0 ||
    typeof invert !== "boolean" ||
    typeof simplify_tolerance_px !== "number" ||
    !Number.isFinite(simplify_tolerance_px) ||
    simplify_tolerance_px < 0 ||
    simplify_tolerance_px > 1000 ||
    !Array.isArray(fill) ||
    fill.length !== 3 ||
    !fill.every(
      (channel: unknown): channel is number =>
        typeof channel === "number" &&
        Number.isInteger(channel) &&
        channel >= 0 &&
        channel <= 255,
    )
  )
    invalid();
  return {
    features: reference(item.features, "geo.feature_collection"),
    page,
    invert,
    simplify_tolerance_px,
    fill,
  };
}

export function parseVirtualRaster(value: unknown) {
  const item = record(value);
  if (!item) invalid();
  if (
    Object.keys(item).some(
      (k) => !["source", "steps", "masks", "window"].includes(k),
    )
  )
    invalid();
  const window = readTiffWindow(item.window);
  if (item.window != null && (!window || Object.keys(item.window).length !== 5))
    invalid();
  const { steps = [], masks = [] } = item;
  if (
    !Array.isArray(steps) ||
    steps.length > 32 ||
    !Array.isArray(masks) ||
    masks.length > 8
  )
    invalid();
  return {
    window,
    source: reference(item.source, "file.tiff"),
    steps: steps.map(step),
    masks: masks.map(mask),
  };
}

export type VirtualRaster = ReturnType<typeof parseVirtualRaster>;

export function hasEffectiveLayers(raster: VirtualRaster, page: number) {
  return (
    raster.steps.length > 0 || raster.masks.some((mask) => mask.page === page)
  );
}

export async function fetchVirtualRaster(url: string) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Layer details unavailable");
  return parseVirtualRaster(await response.json());
}
export function useVirtualRaster(workspaceId: string, rasterId?: string) {
  return useSWR(
    rasterId ? artifactInlineContentUrl(workspaceId, rasterId) : null,
    fetchVirtualRaster,
    {
      keepPreviousData: false,
      revalidateIfStale: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      shouldRetryOnError: false,
    },
  );
}
