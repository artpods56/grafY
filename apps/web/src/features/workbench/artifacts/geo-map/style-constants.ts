import type maplibregl from "maplibre-gl";

import type { GeoRenderLabelStyle } from "@/lib/api";
import type { ArtifactInteractionScalar } from "../artifact-interactions";

/**
 * `tokens.colorMapLinked` for MapLibre, which takes a concrete colour rather
 * than `light-dark()`: archival indigo so the record in hand stands out cleanly
 * on sepia historical scans and OSM alike, while tables keep monochrome charcoal.
 */
export const LINKED_SELECTION_HEX = "#4F46E5";

/**
 * A pinned live tool's numbered answers: a white disc ringed in neutral slate
 * with its row number inside, so it never competes with the chosen indigo pin
 * or looks like a main-table record dot. The chosen one fills with
 * `LINKED_SELECTION_HEX`; the one under the pointer, here or in the table,
 * takes the darker slate ring.
 */
export const LOOKUP_PIN_HEX = "#64748B";
export const LOOKUP_PIN_HOVER_HEX = "#334155";
export const LOOKUP_PIN_FILL_HEX = "#ffffff";

export const MAP_FIT_OPTIONS = { padding: 28, maxZoom: 14 } as const;

export const FEATURE_HIT_RADIUS = 12;

export const OSM_SOURCE_ID = "grafy-openstreetmap";

export const OSM_LAYER_ID = "grafy-openstreetmap-raster";

export const POINT_FILTER: maplibregl.FilterSpecification = [
  "any",
  ["==", ["geometry-type"], "Point"],
  ["==", ["geometry-type"], "MultiPoint"],
];

export const POLYGON_FILTER: maplibregl.FilterSpecification = [
  "any",
  ["==", ["geometry-type"], "Polygon"],
  ["==", ["geometry-type"], "MultiPolygon"],
];

export const LINE_FILTER: maplibregl.FilterSpecification = [
  "any",
  ["==", ["geometry-type"], "LineString"],
  ["==", ["geometry-type"], "MultiLineString"],
];

export const DEFAULT_LABEL_STYLE: GeoRenderLabelStyle = {
  property: "name",
  color: "#111827",
  size: 12,
  halo_color: "#ffffff",
  halo_width: 1,
};

export type SelectedGeoFeature = {
  layerId: string;
  layerTitle: string;
  title: string;
  geometryType: string;
  featureId: string | null;
  longitude: number;
  latitude: number;
  properties: Array<{ name: string; value: string }>;
  selectionValues: Record<string, ArtifactInteractionScalar>;
  /** The feature's stored position in its collection, when the route sent it. */
  featureIndex: number | null;
  /** The `geo.feature_collection` that position counts in. */
  sourceArtifactId: string | null;
};
