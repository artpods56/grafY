/**
 * The map's half of Stage brushing and linking (ADR 0031): which stored
 * features a lineage answer names in each layer, the overlay that rings them,
 * and where the camera goes to show them. No React and no DOM; MapLibre only
 * through the map handle a caller passes in.
 */

import type { FeatureCollection, Geometry } from "geojson";
import type maplibregl from "maplibre-gl";

import type { GeoRenderLayer } from "@/lib/api";

import type { ArtifactLineageFeatureMatch } from "../artifact-interactions";
import { sourceArtifactIdFromGeoJsonUrl } from "./map-style";

/** The property the feature route stamps on each feature with `include_indices`. */
export const FEATURE_INDEX_PROPERTY = "__grafy_feature_index";

/** Matches beyond this are not fetched for the highlight; a filter still shows them all. */
export const MAX_LINEAGE_HIGHLIGHT_FEATURES = 25;

export const LINEAGE_HIGHLIGHT_SOURCE_ID = "grafy-lineage-highlight";
const LINEAGE_HALO = "grafy-lineage-highlight-halo";
const LINEAGE_FILL = "grafy-lineage-highlight-fill";
const LINEAGE_CASING = "grafy-lineage-highlight-casing";
const LINEAGE_LINE = "grafy-lineage-highlight-line";
const LINEAGE_POINT = "grafy-lineage-highlight-point";
export const LINEAGE_HIGHLIGHT_LAYER_IDS = [
  LINEAGE_HALO,
  LINEAGE_FILL,
  LINEAGE_CASING,
  LINEAGE_LINE,
  LINEAGE_POINT,
] as const;

/**
 * MapLibre paints take concrete colours, not CSS `light-dark()`: the same amber
 * and near-black the existing highlight uses, which read on a scan and on OSM.
 */
const LINEAGE_AMBER = "#f59e0b";
const LINEAGE_INK = "#111827";

const POINTS: maplibregl.FilterSpecification = [
  "==",
  ["geometry-type"],
  "Point",
];
const POLYGONS: maplibregl.FilterSpecification = [
  "==",
  ["geometry-type"],
  "Polygon",
];
const NOT_POINTS: maplibregl.FilterSpecification = [
  "!=",
  ["geometry-type"],
  "Point",
];

export const LINEAGE_HIGHLIGHT_LAYERS: maplibregl.LayerSpecification[] = [
  {
    id: LINEAGE_HALO,
    type: "circle",
    source: LINEAGE_HIGHLIGHT_SOURCE_ID,
    filter: POINTS,
    paint: {
      "circle-radius": 14,
      "circle-color": LINEAGE_AMBER,
      "circle-opacity": 0.22,
      "circle-blur": 0.6,
      "circle-pitch-scale": "viewport",
    },
  },
  {
    id: LINEAGE_FILL,
    type: "fill",
    source: LINEAGE_HIGHLIGHT_SOURCE_ID,
    filter: POLYGONS,
    paint: { "fill-color": LINEAGE_AMBER, "fill-opacity": 0.16 },
  },
  {
    id: LINEAGE_CASING,
    type: "line",
    source: LINEAGE_HIGHLIGHT_SOURCE_ID,
    filter: NOT_POINTS,
    paint: { "line-color": LINEAGE_INK, "line-width": 5, "line-opacity": 0.5 },
  },
  {
    id: LINEAGE_LINE,
    type: "line",
    source: LINEAGE_HIGHLIGHT_SOURCE_ID,
    filter: NOT_POINTS,
    paint: { "line-color": LINEAGE_AMBER, "line-width": 3 },
  },
  {
    id: LINEAGE_POINT,
    type: "circle",
    source: LINEAGE_HIGHLIGHT_SOURCE_ID,
    filter: POINTS,
    paint: {
      "circle-radius": 8,
      "circle-color": "rgba(0,0,0,0)",
      "circle-stroke-color": LINEAGE_AMBER,
      "circle-stroke-width": 3,
      "circle-pitch-scale": "viewport",
    },
  },
];

/** Whether a lineage match names a feature this layer draws. */
export function matchBelongsToLayer(
  match: ArtifactLineageFeatureMatch,
  layer: GeoRenderLayer,
): boolean {
  if (match.layerId !== null && match.layerId === layer.id) return true;
  if (layer.source.kind !== "geojson") return false;
  return (
    sourceArtifactIdFromGeoJsonUrl(layer.source.data_url) === match.artifactId
  );
}

/** Each feature layer's matched indices, in the order the answer gave them. */
export function lineageIndicesByLayer(
  layers: readonly GeoRenderLayer[],
  matches: readonly ArtifactLineageFeatureMatch[],
): Map<string, number[]> {
  const byLayer = new Map<string, number[]>();
  for (const layer of layers) {
    if (layer.style.kind === "raster") continue;
    const indices: number[] = [];
    for (const match of matches) {
      if (!matchBelongsToLayer(match, layer)) continue;
      if (!indices.includes(match.featureIndex))
        indices.push(match.featureIndex);
    }
    byLayer.set(layer.id, indices);
  }
  return byLayer;
}

/** Keeps only the features of `indices`; an empty list keeps none. */
export function lineageFeatureFilter(
  indices: readonly number[],
): maplibregl.FilterSpecification {
  return [
    "in",
    ["get", FEATURE_INDEX_PROPERTY],
    ["literal", [...indices]],
  ] as maplibregl.FilterSpecification;
}

type Position = readonly number[];

/** The geometry of a stored feature, as far as the overlay needs it. */
export interface LineageGeometry {
  readonly type: string;
  readonly coordinates?: unknown;
  readonly geometries?: readonly LineageGeometry[];
}

function geometryOf(feature: Readonly<Record<string, unknown>>) {
  const geometry = feature.geometry;
  if (typeof geometry !== "object" || geometry === null) return null;
  if (!("type" in geometry) || typeof geometry.type !== "string") return null;
  return geometry as LineageGeometry;
}

function collectPositions(value: unknown, into: Position[]): void {
  if (!Array.isArray(value)) return;
  if (
    value.length >= 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number"
  ) {
    into.push(value as Position);
    return;
  }
  for (const item of value) collectPositions(item, into);
}

function geometryPositions(geometry: LineageGeometry, into: Position[]): void {
  if (geometry.type === "GeometryCollection") {
    for (const part of geometry.geometries ?? []) geometryPositions(part, into);
    return;
  }
  collectPositions(geometry.coordinates, into);
}

/** The matched features, stripped to geometry, as the overlay source's data. */
export function lineageHighlightCollection(
  features: readonly Readonly<Record<string, unknown>>[],
): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: features.flatMap((feature) => {
      const geometry = geometryOf(feature);
      return geometry
        ? [
            {
              type: "Feature" as const,
              properties: {},
              geometry: geometry as unknown as Geometry,
            },
          ]
        : [];
    }),
  };
}

export type LineageCameraTarget =
  | { readonly kind: "point"; readonly center: readonly [number, number] }
  | {
      readonly kind: "bounds";
      readonly bounds: readonly [
        readonly [number, number],
        readonly [number, number],
      ];
    };

/** Where the camera goes to show the matches: one point, or their extent. */
export function lineageCameraTarget(
  collection: FeatureCollection,
): LineageCameraTarget | null {
  const positions: Position[] = [];
  for (const feature of collection.features) {
    if (feature.geometry) {
      geometryPositions(feature.geometry as LineageGeometry, positions);
    }
  }
  const finite = positions.filter(
    (position) => Number.isFinite(position[0]) && Number.isFinite(position[1]),
  );
  const first = finite[0];
  if (!first || first[0] === undefined || first[1] === undefined) return null;
  let west = first[0];
  let east = first[0];
  let south = first[1];
  let north = first[1];
  for (const [lon = west, lat = south] of finite) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  if (west === east && south === north) {
    return { kind: "point", center: [west, south] };
  }
  return {
    kind: "bounds",
    bounds: [
      [west, south],
      [east, north],
    ],
  };
}

function canDrawOverlay(map: maplibregl.Map): boolean {
  return (
    typeof map.getSource === "function" &&
    typeof map.addSource === "function" &&
    typeof map.addLayer === "function"
  );
}

/** Removes the overlay's layers and source, if they are there. */
export function removeLineageHighlight(map: maplibregl.Map): void {
  if (!canDrawOverlay(map)) return;
  try {
    for (const id of [...LINEAGE_HIGHLIGHT_LAYER_IDS].reverse()) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(LINEAGE_HIGHLIGHT_SOURCE_ID)) {
      map.removeSource(LINEAGE_HIGHLIGHT_SOURCE_ID);
    }
  } catch {
    // A style that is not loaded yet, or one already torn down.
  }
}

/**
 * Draws `collection` as the lineage highlight above every other layer, or
 * removes the highlight when there is nothing to ring.
 */
export function syncLineageHighlight(
  map: maplibregl.Map,
  collection: FeatureCollection | null,
): void {
  if (!canDrawOverlay(map)) return;
  if (!collection || collection.features.length === 0) {
    removeLineageHighlight(map);
    return;
  }
  try {
    const source = map.getSource(LINEAGE_HIGHLIGHT_SOURCE_ID);
    if (source && source.type === "geojson") {
      (source as maplibregl.GeoJSONSource).setData(collection);
    } else {
      map.addSource(LINEAGE_HIGHLIGHT_SOURCE_ID, {
        type: "geojson",
        data: collection,
      });
    }
    for (const layer of LINEAGE_HIGHLIGHT_LAYERS) {
      if (!map.getLayer(layer.id)) map.addLayer(layer);
      else if (typeof map.moveLayer === "function") map.moveLayer(layer.id);
    }
  } catch {
    // A style that is not loaded yet; the next sync draws it.
  }
}

/** Puts the highlight back on top after the layer overrides reorder the style. */
export function raiseLineageHighlight(map: maplibregl.Map): void {
  if (typeof map.moveLayer !== "function" || typeof map.getLayer !== "function")
    return;
  for (const id of LINEAGE_HIGHLIGHT_LAYER_IDS) {
    try {
      if (map.getLayer(id)) map.moveLayer(id);
    } catch {
      // Not drawn.
    }
  }
}
