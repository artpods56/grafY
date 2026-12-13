import type maplibregl from "maplibre-gl";

import type { GeoRenderLabelStyle } from "@/lib/api";
import type { ArtifactInteractionScalar } from "../artifact-interactions";

/**
 * `tokens.colorLinked` for MapLibre, which takes a concrete colour rather than
 * `light-dark()`: the record in hand on the map, as in every linked pane. Amber
 * reads on a scan and on OSM alike.
 */
export const LINKED_SELECTION_HEX = "#f59e0b";

/**
 * A pinned live tool's numbered answers (`tokens.colorInfo` family): a white
 * disc ringed in blue with its row number inside, so it never reads as one of
 * the table's own record dots. The chosen one fills with
 * `LINKED_SELECTION_HEX`; the one under the pointer, here or in the table,
 * takes the darker ring.
 */
export const LOOKUP_PIN_HEX = "#2563eb";
export const LOOKUP_PIN_HOVER_HEX = "#1e3a8a";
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
