import maplibregl from "maplibre-gl";

import { getArtifactGeoRender } from "@/lib/api/renders";

import "./maplibre-worker";
import { applyLayerOverrides } from "./layer-overrides";
import { cloneLayer } from "./layer-identity";
import type { MapFrameRequest } from "./map-snapshot-queue-reducer";
import { createGeoMapStyle, normalizedMapBounds } from "./map-style";
import { MAP_FIT_OPTIONS } from "./style-constants";

/** A frame still missing basemap tiles after this long is taken as it is. */
const FRAME_TIMEOUT_MS = 10_000;

/**
 * Draws a map artifact at its initial camera on a hidden map and returns the
 * picture as a PNG, or `null` when the map could not draw. The map and its
 * WebGL context are released before this returns.
 *
 * Loaded on demand: it carries MapLibre, which the workbench shell does not.
 */
export async function renderMapFrame(
  request: MapFrameRequest,
): Promise<Blob | null> {
  const descriptor = await getArtifactGeoRender(
    request.workspaceId,
    request.artifactId,
  );
  const container = document.createElement("div");
  container.setAttribute("aria-hidden", "true");
  Object.assign(container.style, {
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: `${request.width}px`,
    height: `${request.height}px`,
    pointerEvents: "none",
  });
  document.body.append(container);
  const layers = descriptor.layers.map(cloneLayer);
  const options: maplibregl.MapOptions = {
    container,
    style: createGeoMapStyle(request.workspaceId, descriptor, layers),
    attributionControl: false,
    interactive: false,
    trackResize: false,
    fadeDuration: 0,
    // The frame is read after the map goes idle, frames after it was drawn.
    preserveDrawingBuffer: true,
    // Sharp when the canvas is zoomed in a little past 100%.
    pixelRatio: Math.max(window.devicePixelRatio || 1, 2),
  };
  const bounds = normalizedMapBounds(descriptor.initial_bounds);
  if (bounds) {
    options.bounds = bounds;
    options.fitBoundsOptions = { ...MAP_FIT_OPTIONS, duration: 0 };
  } else {
    options.center = [0, 18];
    options.zoom = 1.25;
  }
  let map: maplibregl.Map | null = null;
  try {
    map = new maplibregl.Map(options);
    const drawn = await drawnMap(map, layers);
    if (!drawn) return null;
    return await new Promise<Blob | null>((resolve) =>
      map?.getCanvas().toBlob(resolve, "image/png"),
    );
  } catch {
    return null;
  } finally {
    map?.remove();
    container.remove();
  }
}

/** Resolves `true` once the style loaded and the map went idle (or timed out). */
function drawnMap(
  map: maplibregl.Map,
  layers: Parameters<typeof applyLayerOverrides>[1],
): Promise<boolean> {
  return new Promise((resolve) => {
    let loaded = false;
    const timer = window.setTimeout(() => resolve(loaded), FRAME_TIMEOUT_MS);
    map.once("load", () => {
      loaded = true;
      applyLayerOverrides(map, layers);
      map.once("idle", () => {
        window.clearTimeout(timer);
        resolve(true);
      });
    });
  });
}
