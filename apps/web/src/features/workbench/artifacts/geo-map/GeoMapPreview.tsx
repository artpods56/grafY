"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Compass,
  Layers3,
  LocateFixed,
  MapPinPlus,
  Minus,
  MousePointer2,
  Move,
  Plus,
  RotateCcw,
  ScanSearch,
  X,
  type LucideIcon,
} from "lucide-react";
import type { FeatureCollection } from "geojson";
import maplibregl from "maplibre-gl";
import useSWR from "swr";

import { type GeoRenderDescriptor, type GeoRenderLayer } from "@/lib/api";
import {
  getArtifactGeoExactFeature,
  queryArtifactGeoFeatures,
} from "@/lib/api/artifacts";
import type { ViewSessionMapViewport } from "@/lib/api/contract";
import { useWorkspaceContext } from "@/features/workspaces/WorkspaceLayout";
import { Button, IconButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Surface } from "@/components/ui/surface";

import type {
  ArtifactLineageFeatureMatch,
  ArtifactCardActivity,
  ArtifactCardInteractionContext,
} from "../artifact-interactions";
import type { PaneChromeSlots } from "../presentation/chrome-types";
import { usePaneChrome } from "../presentation/pane-chrome-context";
import { useViewSessionPane } from "../presentation/view-session-context";

import {
  EDIT_OVERLAY_LAYER_IDS,
  EDIT_OVERLAY_SOURCE_ID,
  buildEditOverlayGeoJson,
  computeEditOverlayCameraTarget,
  editOverlayFocusKey,
  formatEditPinStatus,
  lookupPinGroups,
  visibleLookupOverlay,
  type EditOverlayFeatureCollection,
  type GeoMapEditOverlay,
  type GeoMapToolMode,
  type GeoPoint,
} from "./edit-overlay";
import { LayerInspector, LookupOverlayInspector } from "./LayerInspector";
import {
  applyInteractionOverrides,
  applyLayerOverrides,
} from "./layer-overrides";
import { PlateShine } from "../plate-shine";
import {
  categoryLayerId,
  cloneLayer,
  layerId,
  layerRenderIds,
} from "./layer-identity";
import { mapInteractionProps } from "./map-interaction-props";
import { keepLiveMapFrame } from "./map-snapshot-store";
import "./maplibre-worker";
import { MapWheelRoot } from "./use-map-surface-wheel";
import {
  FEATURE_INDEX_PROPERTY,
  MAX_LINEAGE_HIGHLIGHT_FEATURES,
  lineageCameraTarget,
  lineageHighlightCollection,
  lineageIndicesByLayer,
  matchBelongsToLayer,
  raiseLineageHighlight,
  removeLineageHighlight,
  syncLineageHighlight,
} from "./lineage-overlay";
import { createGeoMapStyle, fitBounds, normalizedMapBounds } from "./map-style";
import { s } from "./styles";
import {
  DEFAULT_LABEL_STYLE,
  FEATURE_HIT_RADIUS,
  LINKED_SELECTION_HEX,
  LOOKUP_PIN_FILL_HEX,
  LOOKUP_PIN_HEX,
  LOOKUP_PIN_HOVER_HEX,
  MAP_FIT_OPTIONS,
  type SelectedGeoFeature,
} from "./style-constants";

/** A MapLibre camera a View Session viewport asks for, in MapLibre's units. */
export interface ViewSessionMapCamera {
  readonly center: [number, number];
  readonly zoom: number;
  readonly bearing: number;
}

/**
 * Converts a session map viewport into camera parameters: `bearing` defaults
 * to 0, and a viewport carrying a non-finite number returns `null` so the map
 * keeps its own camera instead of jumping at a number that cannot be drawn.
 */
export function viewSessionMapCamera(
  viewport: ViewSessionMapViewport,
): ViewSessionMapCamera | null {
  const [lng, lat] = viewport.center;
  const bearing = viewport.bearing ?? 0;
  if (
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(viewport.zoom) ||
    !Number.isFinite(bearing)
  ) {
    return null;
  }
  return { center: [lng, lat], zoom: viewport.zoom, bearing };
}

type MapChromeState = {
  label: string;
  canZoomOut: boolean;
  canZoomIn: boolean;
  pointer: string | null;
};

const IDLE_MAP_CHROME: MapChromeState = {
  label: "z –",
  canZoomOut: false,
  canZoomIn: false,
  pointer: null,
};

const [
  EDIT_RADIUS_FILL,
  EDIT_RADIUS_LINE,
  EDIT_DISPLACEMENT_LINE,
  EDIT_DECIDED_PINS,
  EDIT_CANDIDATES,
  EDIT_CANDIDATES_LABEL,
  EDIT_LOOKUP_PINS,
  EDIT_LOOKUP_PINS_NUMBER,
  EDIT_ACTIVE_PIN,
] = EDIT_OVERLAY_LAYER_IDS;

/** Follow eases to a single linked point at least this close. */
const LINEAGE_POINT_ZOOM = 11;
/** Follow frames several linked features no closer than this. */
const LINEAGE_BOUNDS_MAX_ZOOM = 14;
const LINEAGE_CAMERA_PADDING_PX = 64;
const LINEAGE_CAMERA_DURATION_MS = 350;

/** How long the camera takes to reach another review item's pin. */
const EDIT_CAMERA_DURATION_MS = 350;
/** Room kept around the framed extent, in pixels of the map surface. */
const EDIT_CAMERA_PADDING_PX = 48;

const EDIT_TOOLS: readonly {
  id: string;
  mode: GeoMapToolMode;
  label: string;
  shortcut: string;
  icon: LucideIcon;
}[] = [
  {
    id: "select",
    mode: "select",
    label: "Select",
    shortcut: "V",
    icon: MousePointer2,
  },
  {
    id: "move-pin",
    mode: "move-pin",
    label: "Move pin",
    shortcut: "M",
    icon: Move,
  },
  {
    id: "drop-pin",
    mode: "drop-pin",
    label: "Drop pin",
    shortcut: "P",
    icon: MapPinPlus,
  },
];

const installedOverlays = new WeakSet<maplibregl.Map>();
const boundOverlayGestures = new WeakSet<maplibregl.Map>();
const boundLookupHover = new WeakSet<maplibregl.Map>();

function hasOverlayApi(map: maplibregl.Map): boolean {
  return (
    typeof map.getSource === "function" &&
    typeof map.addSource === "function" &&
    typeof map.addLayer === "function"
  );
}

function isGeoJsonSource(
  source: maplibregl.Source | undefined,
): source is maplibregl.GeoJSONSource {
  return source?.type === "geojson";
}

function writeOverlayData(
  map: maplibregl.Map,
  data: EditOverlayFeatureCollection,
): void {
  const source = map.getSource(EDIT_OVERLAY_SOURCE_ID);
  if (!isGeoJsonSource(source)) return;
  source.setData({
    type: "FeatureCollection",
    features: data.features.map((feature) => ({
      type: "Feature",
      properties: { ...feature.properties },
      geometry:
        feature.geometry.type === "Point"
          ? {
              type: "Point",
              coordinates: [...feature.geometry.coordinates],
            }
          : feature.geometry.type === "LineString"
            ? {
                type: "LineString",
                coordinates: feature.geometry.coordinates.map((position) => [
                  ...position,
                ]),
              }
            : {
                type: "Polygon",
                coordinates: feature.geometry.coordinates.map((ring) =>
                  ring.map((position) => [...position]),
                ),
              },
    })),
  });
}

function removeEditOverlay(map: maplibregl.Map): void {
  installedOverlays.delete(map);
  if (!hasOverlayApi(map)) return;
  for (const id of [...EDIT_OVERLAY_LAYER_IDS].reverse()) {
    if (
      typeof map.getLayer !== "function" ||
      typeof map.removeLayer !== "function"
    ) {
      continue;
    }
    try {
      if (map.getLayer(id)) map.removeLayer(id);
    } catch {
      // Already gone, or the test double does not keep layers.
    }
  }
  if (typeof map.removeSource !== "function") return;
  try {
    if (map.getSource(EDIT_OVERLAY_SOURCE_ID)) {
      map.removeSource(EDIT_OVERLAY_SOURCE_ID);
    }
  } catch {
    // Already gone.
  }
}

function bindActivePinDrag(
  map: maplibregl.Map,
  drag: { current: GeoPoint | null },
  readOverlay: () => GeoMapEditOverlay | undefined,
): void {
  if (boundOverlayGestures.has(map) || typeof map.on !== "function") return;
  boundOverlayGestures.add(map);
  map.on("mousedown", EDIT_ACTIVE_PIN, (event) => {
    const overlay = readOverlay();
    if (!overlay || overlay.toolMode !== "move-pin") return;
    event.preventDefault();
    drag.current = { lon: event.lngLat.lng, lat: event.lngLat.lat };
  });
  map.on("mousemove", (event) => {
    if (!drag.current) return;
    const overlay = readOverlay();
    if (!overlay) return;
    const next = { lon: event.lngLat.lng, lat: event.lngLat.lat };
    drag.current = next;
    try {
      writeOverlayData(
        map,
        buildEditOverlayGeoJson({ ...overlay, activePin: next }),
      );
    } catch {
      // The source is not a GeoJSON source yet.
    }
  });
  map.on("mouseup", (event) => {
    if (!drag.current) return;
    drag.current = null;
    readOverlay()?.onMoveOrDropPin(event.lngLat.lng, event.lngLat.lat);
  });
}

/**
 * Tells the overlay which numbered lookup pin is under the pointer, so its
 * table row lights up. Only a change is reported: entering pin 2, then
 * leaving every pin (`null`).
 */
function bindLookupPinHover(
  map: maplibregl.Map,
  readOverlay: () => GeoMapEditOverlay | undefined,
): void {
  if (boundLookupHover.has(map) || typeof map.on !== "function") return;
  boundLookupHover.add(map);
  let hovered: string | null = null;
  const report = (candidateId: string | null) => {
    if (candidateId === hovered) return;
    hovered = candidateId;
    readOverlay()?.onHoverLookupPin?.(candidateId);
  };
  map.on("mousemove", EDIT_LOOKUP_PINS, (event) => {
    const raw = event.features?.[0]?.properties?.candidateId;
    report(typeof raw === "string" && raw ? raw : null);
  });
  map.on("mouseleave", EDIT_LOOKUP_PINS, () => report(null));
}

/**
 * Puts the review overlay back over everything. Restacking the artifact's
 * layers (a toggle, a reorder, a style change) moves each to the top, and a
 * lookup pin under a historical raster is a pin nobody can see or click.
 */
function raiseEditOverlay(map: maplibregl.Map): void {
  if (typeof map.moveLayer !== "function" || typeof map.getLayer !== "function")
    return;
  for (const id of EDIT_OVERLAY_LAYER_IDS) {
    try {
      if (map.getLayer(id)) map.moveLayer(id);
    } catch {
      // Not drawn.
    }
  }
}

const EDIT_OVERLAY_LAYERS: maplibregl.LayerSpecification[] = [
  {
    id: EDIT_RADIUS_FILL,
    type: "fill",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "radius-circle"],
    paint: { "fill-color": "#2563eb", "fill-opacity": 0.12 },
  },
  {
    id: EDIT_RADIUS_LINE,
    type: "line",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "radius-circle"],
    paint: {
      "line-color": "#2563eb",
      "line-width": 1.5,
      "line-dasharray": [2, 2],
    },
  },
  {
    id: EDIT_DISPLACEMENT_LINE,
    type: "line",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "displacement-line"],
    paint: {
      "line-color": LINKED_SELECTION_HEX,
      "line-width": 2,
      "line-dasharray": [2, 1.5],
    },
  },
  {
    id: EDIT_DECIDED_PINS,
    type: "circle",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "decided-pin"],
    paint: {
      "circle-radius": 5,
      // Verified stays a muted green; a pin somebody moved or edited is teal.
      "circle-color": [
        "match",
        ["get", "status"],
        "manual_pin",
        "#0f766e",
        "edited",
        "#0f766e",
        "#16a34a",
      ],
      "circle-opacity": 0.78,
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    },
  },
  {
    id: EDIT_CANDIDATES,
    type: "circle",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "candidate"],
    paint: {
      "circle-radius": ["case", ["==", ["get", "selected"], true], 7, 5],
      // The chosen candidate is the record in hand: the shared linked colour.
      "circle-color": [
        "case",
        ["==", ["get", "selected"], true],
        LINKED_SELECTION_HEX,
        "#111827",
      ],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    },
  },
  {
    id: EDIT_CANDIDATES_LABEL,
    type: "symbol",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "candidate"],
    layout: {
      "text-field": ["coalesce", ["to-string", ["get", "label"]], ""],
      "text-size": 11,
      "text-offset": [0, 0.9],
      "text-anchor": "top",
    },
    paint: {
      "text-color": "#111827",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1,
    },
  },
  {
    id: EDIT_LOOKUP_PINS,
    type: "circle",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "lookup-candidate"],
    paint: {
      "circle-radius": ["case", ["==", ["get", "hovered"], true], 11, 9],
      "circle-color": [
        "case",
        ["==", ["get", "selected"], true],
        LINKED_SELECTION_HEX,
        LOOKUP_PIN_FILL_HEX,
      ],
      "circle-stroke-color": [
        "case",
        ["==", ["get", "hovered"], true],
        LOOKUP_PIN_HOVER_HEX,
        LOOKUP_PIN_HEX,
      ],
      "circle-stroke-width": ["case", ["==", ["get", "hovered"], true], 3, 2],
    },
  },
  {
    id: EDIT_LOOKUP_PINS_NUMBER,
    type: "symbol",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "lookup-candidate"],
    layout: {
      "text-field": ["coalesce", ["to-string", ["get", "number"]], ""],
      "text-size": 10,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: {
      "text-color": [
        "case",
        ["==", ["get", "hovered"], true],
        LOOKUP_PIN_HOVER_HEX,
        LOOKUP_PIN_HEX,
      ],
    },
  },
  {
    id: EDIT_ACTIVE_PIN,
    type: "circle",
    source: EDIT_OVERLAY_SOURCE_ID,
    filter: ["==", ["get", "kind"], "active-pin"],
    paint: {
      "circle-radius": 8,
      "circle-color": LINKED_SELECTION_HEX,
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2,
    },
  },
];

function syncMapEditOverlay(
  map: maplibregl.Map,
  overlay: GeoMapEditOverlay | undefined,
  drag: { current: GeoPoint | null },
  readOverlay: () => GeoMapEditOverlay | undefined,
): void {
  if (!hasOverlayApi(map)) return;
  if (!overlay) {
    drag.current = null;
    removeEditOverlay(map);
    return;
  }
  try {
    const data = buildEditOverlayGeoJson(overlay);
    if (!installedOverlays.has(map)) {
      if (!map.getSource(EDIT_OVERLAY_SOURCE_ID)) {
        map.addSource(EDIT_OVERLAY_SOURCE_ID, { type: "geojson", data });
      }
      for (const layer of EDIT_OVERLAY_LAYERS) {
        const present =
          typeof map.getLayer === "function" && Boolean(map.getLayer(layer.id));
        if (!present) map.addLayer(layer);
      }
      bindActivePinDrag(map, drag, readOverlay);
      bindLookupPinHover(map, readOverlay);
      installedOverlays.add(map);
      raiseEditOverlay(map);
    }
    if (drag.current) return;
    writeOverlayData(map, data);
  } catch {
    // A style that is not loaded, or a test double without the overlay API.
  }
}

/**
 * Move the camera to what an overlay wants shown: the whole extent when the
 * active pin has neighbours or a radius, the pin itself when it stands alone.
 */
function focusMapOnEditOverlay(
  map: maplibregl.Map,
  overlay: GeoMapEditOverlay,
): void {
  const target = computeEditOverlayCameraTarget(overlay);
  if (!target) return;
  if (target.kind === "bounds") {
    if (typeof map.fitBounds !== "function") return;
    map.fitBounds(
      [
        [target.bounds[0][0], target.bounds[0][1]],
        [target.bounds[1][0], target.bounds[1][1]],
      ],
      {
        padding: EDIT_CAMERA_PADDING_PX,
        maxZoom: target.maxZoom,
        duration: EDIT_CAMERA_DURATION_MS,
      },
    );
    return;
  }
  if (typeof map.easeTo !== "function") return;
  const currentZoom =
    typeof map.getZoom === "function" ? map.getZoom() : Number.NaN;
  const zoom =
    Number.isFinite(currentZoom) && currentZoom > target.minZoom
      ? currentZoom
      : target.minZoom;
  map.easeTo({
    center: [target.center[0], target.center[1]],
    zoom,
    duration: EDIT_CAMERA_DURATION_MS,
  });
}

/** An active review keeps its own camera while the linked source stays highlighted. */
function editOverlayOwnsCamera(
  overlay: GeoMapEditOverlay | undefined,
): boolean {
  if (!overlay || overlay.stationary || !overlay.activeKey) return false;
  const finite = (point: GeoPoint | null | undefined) =>
    !!point && Number.isFinite(point.lon) && Number.isFinite(point.lat);
  if (finite(overlay.activePin)) return true;
  if (overlay.preferNearbyCandidates && finite(overlay.originalPin))
    return true;
  return [...overlay.candidates, ...(overlay.lookupPins ?? [])].some(finite);
}

/**
 * What the two kinds of pin on a review map stand for, shown only while a
 * pinned live tool has answers on it: the record in hand, and the numbered
 * candidates the tool found for it.
 */
export function LookupPinLegend({
  sourceLabel,
}: {
  readonly sourceLabel: string;
}) {
  const source = sourceLabel.trim();
  return (
    <div
      role="group"
      aria-label="Map legend"
      data-map-lookup-legend=""
      {...stylex.props(s.lookupLegend)}
    >
      <span {...stylex.props(s.lookupLegendItem)}>
        <span aria-hidden="true" {...stylex.props(s.lookupLegendRecord)} />
        Record
      </span>
      <span {...stylex.props(s.lookupLegendItem)}>
        <span aria-hidden="true" {...stylex.props(s.lookupLegendCandidate)}>
          1
        </span>
        {source ? `${source} candidates` : "Candidates"}
      </span>
    </div>
  );
}

/** MapLibre's zoom, the way the viewport bar reads a discrete scale (`z 12`). */
function formatMapZoom(zoom: number): string {
  if (!Number.isFinite(zoom)) return "z –";
  const rounded = Math.round(zoom * 10) / 10;
  return Number.isInteger(rounded) ? `z ${rounded}` : `z ${rounded.toFixed(1)}`;
}

function propertyText(rawValue: unknown): string {
  if (rawValue === null) return "null";
  if (
    typeof rawValue === "string" ||
    typeof rawValue === "number" ||
    typeof rawValue === "boolean"
  ) {
    return String(rawValue);
  }
  return JSON.stringify(rawValue) ?? String(rawValue);
}

/**
 * The distinct features under a click, top layer first. One feature drawn by
 * several render layers (a polygon's fill and outline) counts once, by its
 * stored index; without an index only the topmost feature is offered.
 */
function describeFeatureHits(
  features: readonly maplibregl.MapGeoJSONFeature[],
  layers: readonly GeoRenderLayer[],
  lngLat: { lng: number; lat: number },
  fallbackArtifactId: string,
): SelectedGeoFeature[] {
  const hits: SelectedGeoFeature[] = [];
  const seen = new Set<string>();
  for (const feature of features) {
    const ownerLayer = layers.find((layer) =>
      layerRenderIds(layer).includes(feature.layer.id),
    );
    const rawProperties: Record<string, unknown> =
      feature.properties && typeof feature.properties === "object"
        ? feature.properties
        : {};
    const rawIndex = rawProperties[FEATURE_INDEX_PROPERTY];
    const featureIndex =
      typeof rawIndex === "number" && Number.isInteger(rawIndex)
        ? rawIndex
        : null;
    const layerKey = ownerLayer?.id ?? feature.layer.id;
    if (featureIndex === null) {
      // Without an index two render hits cannot be told apart.
      if (hits.length > 0) continue;
    } else {
      const key = `${layerKey}:${featureIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    // The feature route's index is plumbing for lineage, not a property
    // a person put on the feature.
    const ownProperties = Object.entries(rawProperties).filter(
      ([name]) => name !== FEATURE_INDEX_PROPERTY,
    );
    const titleProperty =
      ownerLayer?.style.kind === "vector" ||
      ownerLayer?.style.kind === "categorized_points"
        ? (ownerLayer.style.label?.property ?? DEFAULT_LABEL_STYLE.property)
        : DEFAULT_LABEL_STYLE.property;
    const titleValue = rawProperties[titleProperty];
    const featureId =
      feature.id === undefined || feature.id === null
        ? null
        : String(feature.id);
    const title =
      typeof titleValue === "string" && titleValue.trim()
        ? titleValue
        : featureId
          ? `Feature ${featureId}`
          : `${feature.geometry.type} feature`;
    hits.push({
      layerId: layerKey,
      layerTitle: ownerLayer?.title ?? "Map feature",
      title,
      geometryType: feature.geometry.type,
      featureId,
      longitude: lngLat.lng,
      latitude: lngLat.lat,
      properties: ownProperties
        .map(([name, rawValue]) => ({ name, value: propertyText(rawValue) }))
        .sort((left, right) => left.name.localeCompare(right.name)),
      selectionValues: Object.fromEntries(
        ownProperties.flatMap(([name, value]) =>
          value === null ||
          typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean"
            ? [[name, value]]
            : [],
        ),
      ),
      featureIndex,
      sourceArtifactId:
        ownerLayer?.source.kind === "geojson"
          ? ownerLayer.source.artifact_id
          : fallbackArtifactId,
    });
    if (featureIndex === null) break;
  }
  return hits;
}

/** The "several features at this point" switcher, for the pane and the card. */
function FeatureHitChooser({
  hits,
  selected,
  onSelect,
}: {
  readonly hits: readonly SelectedGeoFeature[];
  readonly selected: SelectedGeoFeature;
  readonly onSelect: (hit: SelectedGeoFeature) => void;
}) {
  if (hits.length < 2) return null;
  const position = hits.indexOf(selected) + 1;
  return (
    <div
      role="group"
      aria-label="Multiple features here"
      data-feature-hits=""
      {...stylex.props(s.featureHits)}
    >
      <span {...stylex.props(s.featureHitsHeading)}>
        Multiple features here, {position || 1} of {hits.length} at this point
      </span>
      {hits.map((hit) => {
        const current = hit === selected;
        return (
          <Button
            key={`${hit.layerId}:${hit.featureIndex ?? hit.featureId ?? hit.title}`}
            size="xs"
            variant="ghost"
            aria-pressed={current}
            xstyle={[s.featureHit, current && s.featureHitCurrent]}
            onClick={() => onSelect(hit)}
          >
            <span {...stylex.props(s.featureHitTitle)}>{hit.title}</span>
            <span {...stylex.props(s.featureHitLayer)}>{hit.layerTitle}</span>
          </Button>
        );
      })}
    </div>
  );
}

export interface GeoMapPreviewProps {
  descriptor: GeoRenderDescriptor;
  availableHeight?: number;
  onUnload?: () => void;
  interaction?: ArtifactCardInteractionContext;
  /** Review pins. Omitted, the card stays the plain GIS preview. */
  editOverlay?: GeoMapEditOverlay;
  /**
   * The artifact id under which a canvas card keeps this map's last frame when
   * the map goes away, for its settled preview. Omitted, nothing is kept.
   */
  keepFrameAs?: string;
}

export function GeoMapPreview({
  descriptor,
  availableHeight,
  onUnload,
  interaction,
  editOverlay: fullOverlay,
  keepFrameAs,
}: GeoMapPreviewProps) {
  const { workspace } = useWorkspaceContext();
  const workspaceId = workspace.id;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const [layers, setLayers] = React.useState(() =>
    descriptor.layers.map(cloneLayer),
  );
  const [inspectorOpen, setInspectorOpen] = React.useState(false);
  const [expandedLayerId, setExpandedLayerId] = React.useState<string | null>(
    null,
  );
  /** Lookup sources the person hid in the Layer inspector, by group key. */
  const [hiddenLookupGroups, setHiddenLookupGroups] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  const editOverlay = React.useMemo(
    () => visibleLookupOverlay(fullOverlay, hiddenLookupGroups),
    [fullOverlay, hiddenLookupGroups],
  );
  const [mapReady, setMapReady] = React.useState(false);
  const [mapError, setMapError] = React.useState<string | null>(null);
  const [selectedFeature, setSelectedFeature] =
    React.useState<SelectedGeoFeature | null>(null);
  /** Every distinct feature under the last click, so a stack can be walked. */
  const [featureHits, setFeatureHits] = React.useState<
    readonly SelectedGeoFeature[]
  >([]);
  const [lineageHighlight, setLineageHighlight] = React.useState<{
    key: string;
    collection: FeatureCollection;
  } | null>(null);
  const [mapChrome, setMapChrome] =
    React.useState<MapChromeState>(IDLE_MAP_CHROME);
  const layersRef = React.useRef(layers);
  const keepFrameAsRef = React.useRef(keepFrameAs);
  const interactionRef = React.useRef(interaction);
  const editOverlayRef = React.useRef<GeoMapEditOverlay | undefined>(undefined);
  const pinDragRef = React.useRef<GeoPoint | null>(null);
  const focusedSelectionRef = React.useRef<{
    map: maplibregl.Map;
    signature: string;
  } | null>(null);
  /**
   * The item the camera was aimed at last. Keyed by the review item, never by
   * its pin: dragging or dropping the pin must not pan the map out from under
   * the gesture.
   */
  const lastFocusedKeyRef = React.useRef<{
    map: maplibregl.Map;
    key: string;
  } | null>(null);
  const inspectorId = React.useId();
  const focusBindings =
    interaction?.incoming.filter((binding) =>
      binding.effects.includes("focus"),
    ) ?? [];
  const focusRows = focusBindings.flatMap((binding) => binding.rows);
  const unmappedFocusSelectionCount = focusBindings.reduce(
    (count, binding) =>
      count + Math.max(0, binding.sourceSelectionCount - binding.rows.length),
    0,
  );
  const focusSignature = JSON.stringify(focusRows);
  const focusKey = focusRows.length
    ? ([
        "geo-artifact-focus",
        workspaceId,
        descriptor.artifact_id,
        focusSignature,
      ] as const)
    : null;
  const {
    data: focusResult,
    error: focusError,
    isValidating: focusLoading,
    mutate: retryFocus,
  } = useSWR(focusKey, ([, keyWorkspaceId, artifactId]) =>
    queryArtifactGeoFeatures(keyWorkspaceId, artifactId, {
      rows: focusRows.map((values) => ({ values })),
    }),
  );

  // Another Stage pane's selection, resolved by record lineage onto the
  // features this map draws. Filter hides the rest; Follow and Pinned ring the
  // matches, and Follow also brings them into view once.
  const lineage = interaction?.lineageIncoming ?? null;
  const resolvedLineage =
    lineage?.status === "resolved" || lineage?.status === "no_match"
      ? lineage
      : null;
  const lineageSyncMode = resolvedLineage?.syncMode ?? null;
  const lineageSourcePaneId = resolvedLineage?.sourcePaneId ?? null;
  const editCameraOwnsManualFocus = editOverlayOwnsCamera(editOverlay);
  const editCameraOwnsLineage =
    editCameraOwnsManualFocus &&
    !!editOverlay?.reviewPaneId &&
    editOverlay.reviewPaneId === lineageSourcePaneId;

  // A View Session's selected features ring through the same overlay a
  // lineage Follow uses, read-only: the session's word is shown, and nothing
  // of the graph is written back.
  const session = useViewSessionPane();
  const sessionViewport =
    session?.viewport?.kind === "map" ? session.viewport : null;
  const sessionCameraKey =
    session !== null && sessionViewport !== null
      ? `${session.session_id}\u0002${session.revision}`
      : "";
  const sessionCameraRef = React.useRef<{
    map: maplibregl.Map;
    key: string;
  } | null>(null);
  const sessionFeatureMatches = React.useMemo<
    readonly ArtifactLineageFeatureMatch[]
  >(() => {
    if (resolvedLineage) return [];
    const selection = session?.selection;
    if (!selection) return [];
    // Feature indices count inside a leaf artifact — possibly a layer's
    // source rather than this map document. `lineageMatches` below drops any
    // match this map's layers cannot draw, so a stranger's selection rings
    // nothing.
    const artifactId = selection.artifact_id ?? descriptor.artifact_id;
    return selection.items.flatMap((item) =>
      item.kind === "feature" &&
      item.index != null &&
      Number.isInteger(item.index) &&
      item.index >= 0
        ? [
            {
              artifactId,
              layerId: null,
              featureIndex: item.index,
              roles: [],
            },
          ]
        : [],
    );
  }, [descriptor.artifact_id, resolvedLineage, session?.selection]);
  const incomingFeatureMatches =
    resolvedLineage?.featureMatches ?? sessionFeatureMatches;
  const sessionHighlightActive =
    resolvedLineage === null && sessionFeatureMatches.length > 0;
  const lineageMatches = React.useMemo(
    () =>
      (incomingFeatureMatches ?? []).filter(
        (match) =>
          match.artifactId === descriptor.artifact_id ||
          descriptor.layers.some((layer) => matchBelongsToLayer(match, layer)),
      ),
    [descriptor.artifact_id, descriptor.layers, incomingFeatureMatches],
  );
  const lineageFilter = React.useMemo(
    () =>
      lineageSyncMode === "filter"
        ? lineageIndicesByLayer(descriptor.layers, lineageMatches)
        : null,
    [descriptor.layers, lineageMatches, lineageSyncMode],
  );
  const lineageHighlightKey =
    lineageSyncMode === "follow" ||
    lineageSyncMode === "pinned" ||
    sessionHighlightActive
      ? lineageMatches
          .slice(0, MAX_LINEAGE_HIGHLIGHT_FEATURES)
          .map((match) => `${match.artifactId}\u0000${match.featureIndex}`)
          .join("\u0001")
      : "";
  const shownLineageHighlight =
    lineageHighlightKey && lineageHighlight?.key === lineageHighlightKey
      ? lineageHighlight.collection
      : null;
  const lineageCameraRef = React.useRef<{
    map: maplibregl.Map;
    key: string;
  } | null>(null);

  const selectFeature = React.useCallback((hit: SelectedGeoFeature) => {
    setSelectedFeature(hit);
    const current = interactionRef.current;
    current?.onSelectionChange({
      kind: "key-selection",
      items: [{ values: hit.selectionValues }],
    });
    current?.onLineageSelectionChange?.(
      hit.featureIndex !== null && hit.sourceArtifactId
        ? {
            artifactId: hit.sourceArtifactId,
            items: [{ kind: "feature", index: hit.featureIndex }],
          }
        : null,
    );
  }, []);

  React.useEffect(() => {
    layersRef.current = layers;
  }, [layers]);

  React.useEffect(() => {
    keepFrameAsRef.current = keepFrameAs;
  }, [keepFrameAs]);

  React.useEffect(() => {
    interactionRef.current = interaction;
  }, [interaction]);

  React.useEffect(() => {
    editOverlayRef.current = editOverlay;
    const map = mapRef.current;
    if (!map || !mapReady) return;
    syncMapEditOverlay(
      map,
      editOverlay,
      pinDragRef,
      () => editOverlayRef.current,
    );
  }, [editOverlay, mapReady]);

  React.useEffect(() => {
    const focusKey = editOverlay ? editOverlayFocusKey(editOverlay) : null;
    if (!editOverlay || focusKey === null) {
      lastFocusedKeyRef.current = null;
      return;
    }
    const map = mapRef.current;
    if (!map || !mapReady || pinDragRef.current) return;
    const focused = lastFocusedKeyRef.current;
    if (focused?.map === map && focused.key === focusKey) return;
    focusMapOnEditOverlay(map, editOverlay);
    lastFocusedKeyRef.current = { map, key: focusKey };
  }, [editOverlay, mapReady]);

  React.useEffect(() => {
    if (!interaction) return;
    // A linked card maps its selection onto these fields, so the map offers
    // every property column its feature layers carry.
    const fields = new Map<
      string,
      { id: string; title: string; valueType: string }
    >();
    for (const layer of descriptor.layers) {
      if (layer.source.kind !== "geojson") continue;
      for (const field of layer.source.fields ?? []) {
        fields.set(field.id, {
          id: field.id,
          title: field.title,
          valueType: field.value_type,
        });
      }
    }
    interaction.onFieldsChange([...fields.values()]);
  }, [descriptor.layers, interaction]);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const interactiveLayerIds = descriptor.layers.flatMap((layer) => {
      if (layer.style.kind === "vector") {
        return [
          layerId(layer, "fill"),
          layerId(layer, "line"),
          layerId(layer, "point"),
        ];
      }
      if (layer.style.kind === "categorized_points") {
        return layer.style.categories.map((category) =>
          categoryLayerId(layer, category, "point"),
        );
      }
      return [];
    });
    let map: maplibregl.Map;
    try {
      const mapOptions: maplibregl.MapOptions = {
        container,
        style: createGeoMapStyle(workspaceId, descriptor, layersRef.current),
        attributionControl: false,
        trackResize: false,
      };
      const initialBounds = normalizedMapBounds(descriptor.initial_bounds);
      if (initialBounds) {
        mapOptions.bounds = initialBounds;
        mapOptions.fitBoundsOptions = { ...MAP_FIT_OPTIONS, duration: 0 };
      } else {
        mapOptions.center = [0, 18];
        mapOptions.zoom = 1.25;
      }
      map = new maplibregl.Map(mapOptions);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "The browser could not initialize the interactive map";
      const errorTimer = window.setTimeout(() => setMapError(message), 0);
      return () => window.clearTimeout(errorTimer);
    }
    mapRef.current = map;
    map.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      "bottom-right",
    );
    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => map.resize());
    resizeObserver?.observe(container);
    const renderedFeaturesAt = (event: maplibregl.MapMouseEvent) => {
      const canvas = map.getCanvas();
      const displayedBounds = canvas.getBoundingClientRect();
      const scaleX =
        displayedBounds.width > 0 && canvas.clientWidth > 0
          ? canvas.clientWidth / displayedBounds.width
          : 1;
      const scaleY =
        displayedBounds.height > 0 && canvas.clientHeight > 0
          ? canvas.clientHeight / displayedBounds.height
          : 1;
      const canvasIsScaled =
        Math.abs(scaleX - 1) > 0.001 || Math.abs(scaleY - 1) > 0.001;
      // React Flow scales the viewer with CSS while MapLibre queries its
      // unscaled canvas coordinate system.
      const point: [number, number] = [
        event.point.x * scaleX,
        event.point.y * scaleY,
      ];
      // Keep sparse points easy to select without making their visual markers larger.
      const queryBounds: [maplibregl.PointLike, maplibregl.PointLike] = [
        [
          point[0] - FEATURE_HIT_RADIUS * scaleX,
          point[1] - FEATURE_HIT_RADIUS * scaleY,
        ],
        [
          point[0] + FEATURE_HIT_RADIUS * scaleX,
          point[1] + FEATURE_HIT_RADIUS * scaleY,
        ],
      ];
      const renderedLayerIds = interactiveLayerIds.filter((id) =>
        map.getLayer(id),
      );
      const features = renderedLayerIds.length
        ? map.queryRenderedFeatures(queryBounds, { layers: renderedLayerIds })
        : [];
      return {
        features,
        lngLat: canvasIsScaled ? map.unproject(point) : event.lngLat,
      };
    };
    const publishZoom = () => {
      if (typeof map.getZoom !== "function") return;
      const zoom = map.getZoom();
      const label = formatMapZoom(zoom);
      const canZoomOut =
        typeof map.getMinZoom === "function"
          ? zoom > map.getMinZoom() + 0.05
          : true;
      const canZoomIn =
        typeof map.getMaxZoom === "function"
          ? zoom < map.getMaxZoom() - 0.05
          : true;
      setMapChrome((current) =>
        current.label === label &&
        current.canZoomOut === canZoomOut &&
        current.canZoomIn === canZoomIn
          ? current
          : { ...current, label, canZoomOut, canZoomIn },
      );
    };
    map.on("mousemove", (event) => {
      const hit = renderedFeaturesAt(event);
      map
        .getCanvasContainer()
        .classList.toggle("maplibregl-track-pointer", hit.features.length > 0);
      const pointer = `${hit.lngLat.lng.toFixed(5)}, ${hit.lngLat.lat.toFixed(5)}`;
      setMapChrome((current) =>
        current.pointer === pointer ? current : { ...current, pointer },
      );
    });
    map.on("mouseout", () => {
      map.getCanvasContainer().classList.remove("maplibregl-track-pointer");
    });
    map.on("dragstart", () => {
      map.getCanvasContainer().classList.remove("maplibregl-track-pointer");
    });
    const eventLngLat = (event: maplibregl.MapMouseEvent) => {
      try {
        return renderedFeaturesAt(event).lngLat;
      } catch {
        return event.lngLat;
      }
    };
    const markerKeyAt = (
      event: maplibregl.MapMouseEvent,
      layerId: string,
      property: string,
    ): string | null => {
      if (typeof map.queryRenderedFeatures !== "function") return null;
      try {
        const features = map.queryRenderedFeatures(event.point, {
          layers: [layerId],
        });
        const raw = features[0]?.properties?.[property];
        if (typeof raw === "string" && raw) return raw;
        if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
        return null;
      } catch {
        return null;
      }
    };
    const candidateIdAt = (event: maplibregl.MapMouseEvent): string | null =>
      markerKeyAt(event, EDIT_CANDIDATES, "candidateId");
    const lookupPinIdAt = (event: maplibregl.MapMouseEvent): string | null =>
      markerKeyAt(event, EDIT_LOOKUP_PINS, "candidateId");
    const decidedKeyAt = (event: maplibregl.MapMouseEvent): string | null =>
      markerKeyAt(event, EDIT_DECIDED_PINS, "recordKey");
    map.on("click", (event) => {
      const overlay = editOverlayRef.current;
      if (overlay?.toolMode === "drop-pin") {
        const place = eventLngLat(event);
        overlay.onMoveOrDropPin(place.lng, place.lat);
        return;
      }
      if (overlay?.toolMode === "move-pin") return;
      if (overlay?.toolMode === "select") {
        if (overlay.onPickLookupPin) {
          const lookupId = lookupPinIdAt(event);
          if (lookupId) {
            overlay.onPickLookupPin(lookupId);
            return;
          }
        }
        if (overlay.onPickCandidate) {
          const candidateId = candidateIdAt(event);
          if (candidateId) {
            overlay.onPickCandidate(candidateId);
            return;
          }
        }
        if (overlay.onSelectDecidedPin) {
          const decidedKey = decidedKeyAt(event);
          if (decidedKey) {
            overlay.onSelectDecidedPin(decidedKey);
            return;
          }
        }
      }
      const { features, lngLat } = renderedFeaturesAt(event);
      const hits = describeFeatureHits(
        features,
        layersRef.current,
        lngLat,
        descriptor.artifact_id,
      );
      const first = hits[0];
      if (!first) {
        setSelectedFeature(null);
        setFeatureHits([]);
        interactionRef.current?.onSelectionChange({
          kind: "key-selection",
          items: [],
        });
        interactionRef.current?.onLineageSelectionChange?.(null);
        return;
      }
      setInspectorOpen(false);
      setFeatureHits(hits);
      selectFeature(first);
    });
    map.on("zoom", publishZoom);
    map.on("load", () => {
      setMapReady(true);
      applyLayerOverrides(map, layersRef.current);
      publishZoom();
      syncMapEditOverlay(
        map,
        editOverlayRef.current,
        pinDragRef,
        () => editOverlayRef.current,
      );
    });
    map.on("error", (event) => {
      const message = event.error?.message;
      if (message) setMapError(message);
    });
    return () => {
      const frameKey = keepFrameAsRef.current;
      const drawn = frameKey !== undefined && map.loaded();
      pinDragRef.current = null;
      lastFocusedKeyRef.current = null;
      removeEditOverlay(map);
      removeLineageHighlight(map);
      lineageCameraRef.current = null;
      resizeObserver?.disconnect();
      mapRef.current = null;
      map.getCanvasContainer().classList.remove("maplibregl-track-pointer");
      if (frameKey !== undefined && drawn) {
        // Draws the map without the overlays just removed, then reads the
        // canvas in this task, before `remove()` releases its WebGL context.
        map.redraw();
        keepLiveMapFrame(frameKey, map.getCanvas());
      }
      map.remove();
      setMapChrome(IDLE_MAP_CHROME);
    };
  }, [descriptor, selectFeature, workspaceId]);

  React.useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map?.isStyleLoaded()) return;
    applyInteractionOverrides(
      map,
      layers,
      interaction?.incoming ?? [],
      lineageFilter,
    );
    raiseLineageHighlight(map);
    raiseEditOverlay(map);
  }, [interaction?.incoming, layers, lineageFilter, mapReady]);

  // The matched features' own geometry, read exactly by stored index.
  React.useEffect(() => {
    if (!lineageHighlightKey) return;
    const controller = new AbortController();
    const requests = lineageHighlightKey.split("\u0001").map((entry) => {
      const [artifactId = "", index = ""] = entry.split("\u0000");
      return getArtifactGeoExactFeature(
        workspaceId,
        artifactId,
        Number(index),
        controller.signal,
      );
    });
    void Promise.allSettled(requests).then((results) => {
      if (controller.signal.aborted) return;
      const features = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value.feature] : [],
      );
      setLineageHighlight({
        key: lineageHighlightKey,
        collection: lineageHighlightCollection(features),
      });
    });
    return () => controller.abort();
  }, [lineageHighlightKey, workspaceId]);

  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    syncLineageHighlight(map, shownLineageHighlight);
    raiseEditOverlay(map);
  }, [shownLineageHighlight, mapReady]);

  // Follow brings each new match into view once, never zooming out from a
  // closer look, so a person's own pan and zoom are not fought afterwards.
  React.useEffect(() => {
    if (!lineageHighlightKey) {
      lineageCameraRef.current = null;
      return;
    }
    const map = mapRef.current;
    if (
      lineageSyncMode !== "follow" ||
      editCameraOwnsLineage ||
      !shownLineageHighlight ||
      !map ||
      !mapReady
    ) {
      return;
    }
    const key = `${lineageSourcePaneId ?? ""}\u0002${lineageHighlightKey}`;
    const focused = lineageCameraRef.current;
    if (focused?.map === map && focused.key === key) return;
    const target = lineageCameraTarget(shownLineageHighlight);
    if (!target) return;
    lineageCameraRef.current = { map, key };
    if (target.kind === "point") {
      if (typeof map.easeTo !== "function") return;
      const zoom = typeof map.getZoom === "function" ? map.getZoom() : 0;
      map.easeTo({
        center: [target.center[0], target.center[1]],
        zoom: Math.max(Number.isFinite(zoom) ? zoom : 0, LINEAGE_POINT_ZOOM),
        duration: LINEAGE_CAMERA_DURATION_MS,
      });
      return;
    }
    if (typeof map.fitBounds !== "function") return;
    map.fitBounds(
      [
        [target.bounds[0][0], target.bounds[0][1]],
        [target.bounds[1][0], target.bounds[1][1]],
      ],
      {
        padding: LINEAGE_CAMERA_PADDING_PX,
        maxZoom: LINEAGE_BOUNDS_MAX_ZOOM,
        duration: LINEAGE_CAMERA_DURATION_MS,
      },
    );
  }, [
    shownLineageHighlight,
    lineageHighlightKey,
    lineageSourcePaneId,
    lineageSyncMode,
    editCameraOwnsLineage,
    mapReady,
  ]);

  // A new View Session revision aims the camera once, immediately, at the
  // centre, zoom, and bearing it names. `jumpTo` (with an instant `easeTo`
  // only for doubles lacking it) keeps live follow and tests deterministic.
  // The key is consumed whether or not the numbers were usable, so a revision
  // is never re-applied after the person pans or zooms the map themselves.
  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    if (!sessionViewport || !sessionCameraKey) {
      sessionCameraRef.current = null;
      return;
    }
    const focused = sessionCameraRef.current;
    if (focused?.map === map && focused.key === sessionCameraKey) return;
    const camera = viewSessionMapCamera(sessionViewport);
    sessionCameraRef.current = { map, key: sessionCameraKey };
    if (!camera) return;
    if (typeof map.jumpTo === "function") {
      map.jumpTo(camera);
    } else if (typeof map.easeTo === "function") {
      map.easeTo({ ...camera, duration: 0 });
    }
  }, [sessionCameraKey, sessionViewport, mapReady]);

  React.useEffect(() => {
    if (!focusRows.length) {
      focusedSelectionRef.current = null;
      return;
    }
    if (editCameraOwnsManualFocus) return;
    const map = mapRef.current;
    if (
      !mapReady ||
      !map?.isStyleLoaded() ||
      !focusResult?.bounds ||
      (focusedSelectionRef.current?.map === map &&
        focusedSelectionRef.current.signature === focusSignature)
    ) {
      return;
    }
    fitBounds(map, focusResult.bounds, true);
    focusedSelectionRef.current = { map, signature: focusSignature };
  }, [
    editCameraOwnsManualFocus,
    focusResult?.bounds,
    focusRows.length,
    focusSignature,
    mapReady,
  ]);

  const updateLayer = React.useCallback(
    (index: number, next: GeoRenderLayer) => {
      setSelectedFeature((current) =>
        current?.layerId === next.id ? null : current,
      );
      setLayers((current) =>
        current.map((layer, currentIndex) =>
          currentIndex === index ? next : layer,
        ),
      );
    },
    [],
  );

  const moveLayer = React.useCallback((index: number, direction: -1 | 1) => {
    setLayers((current) => {
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      const moved = next[index];
      const neighbour = next[nextIndex];
      if (!moved || !neighbour) return current;
      next[index] = neighbour;
      next[nextIndex] = moved;
      return next;
    });
  }, []);

  const cardActivity = React.useMemo<ArtifactCardActivity | null>(() => {
    if (mapError) {
      return {
        state: "error",
        title: "Map rendering failed",
        message: mapError,
      };
    }
    if (!mapReady) {
      return {
        state: "working",
        title: "Loading interactive map",
        message: "Preparing map layers.",
      };
    }
    if (focusError) {
      const detail =
        focusError instanceof Error
          ? focusError.message
          : "The map query failed.";
      return {
        state: "error",
        title: "Linked selection lookup failed",
        message: detail,
        retry: () => void retryFocus(),
      };
    }
    if (focusLoading) {
      return {
        state: "working",
        title: "Locating linked selection",
        message: "Searching the map layers for matching features.",
      };
    }
    if (unmappedFocusSelectionCount > 0 && focusRows.length === 0) {
      return {
        state: "warning",
        title: "Selection mapping failed",
        message:
          "The selected row does not provide all configured target fields.",
      };
    }
    if (focusResult?.matched_feature_count === 0) {
      return {
        state: "warning",
        title: "No linked feature found",
        message: "No map feature matched the linked selection.",
      };
    }
    if (
      focusResult &&
      focusResult.matched_feature_count > 0 &&
      !focusResult.bounds
    ) {
      const featureLabel =
        focusResult.matched_feature_count === 1 ? "feature" : "features";
      return {
        state: "warning",
        title: "Linked feature has no geometry",
        message: `Matched ${focusResult.matched_feature_count} ${featureLabel}, but no geometry was available to focus.`,
      };
    }
    if (focusResult?.matched_feature_count === 1) {
      return {
        state: unmappedFocusSelectionCount > 0 ? "warning" : "success",
        title: "Linked feature located",
        message: "Located 1 matching map feature.",
      };
    }
    if (focusResult && focusResult.matched_feature_count > 1) {
      return {
        state: "warning",
        title: "Multiple linked features located",
        message: `Located ${focusResult.matched_feature_count} matches; showing their combined extent.`,
      };
    }
    return null;
  }, [
    focusError,
    focusLoading,
    focusResult,
    focusRows.length,
    mapError,
    mapReady,
    retryFocus,
    unmappedFocusSelectionCount,
  ]);

  React.useEffect(() => {
    interaction?.onActivityChange(cardActivity);
    return () => interaction?.onActivityChange(null);
  }, [interaction, cardActivity]);

  const zoomOut = React.useCallback(() => {
    mapRef.current?.zoomOut({ duration: 200 });
  }, []);
  const zoomIn = React.useCallback(() => {
    mapRef.current?.zoomIn({ duration: 200 });
  }, []);
  const fitDescriptor = React.useCallback(() => {
    const map = mapRef.current;
    if (map) fitBounds(map, descriptor.initial_bounds, true);
  }, [descriptor.initial_bounds]);
  const resetNorth = React.useCallback(() => {
    mapRef.current?.resetNorthPitch({ duration: 200 });
  }, []);
  const centerActivePin = React.useCallback(() => {
    const map = mapRef.current;
    const overlay = editOverlayRef.current;
    if (!map || !overlay) return;
    focusMapOnEditOverlay(map, {
      ...overlay,
      previewLookupPinId: undefined,
      showAllCandidates: false,
    });
  }, []);
  const showAllCandidatePins = React.useCallback(() => {
    const map = mapRef.current;
    const overlay = editOverlayRef.current;
    if (!map || !overlay) return;
    focusMapOnEditOverlay(map, {
      ...overlay,
      previewLookupPinId: undefined,
      showAllCandidates: true,
    });
  }, []);
  const toggleLayers = React.useCallback(() => {
    setSelectedFeature(null);
    setInspectorOpen((open) => !open);
  }, []);
  const closeLayers = React.useCallback(() => setInspectorOpen(false), []);
  const closeFeature = React.useCallback(() => {
    setSelectedFeature(null);
    setFeatureHits([]);
    interactionRef.current?.onSelectionChange({
      kind: "key-selection",
      items: [],
    });
    interactionRef.current?.onLineageSelectionChange?.(null);
  }, []);
  const resetLayers = React.useCallback(() => {
    setLayers(descriptor.layers.map(cloneLayer));
    setHiddenLookupGroups(new Set());
  }, [descriptor.layers]);
  const lookupGroups = React.useMemo(
    () => lookupPinGroups(fullOverlay),
    [fullOverlay],
  );
  const layerCount = layers.length + lookupGroups.length;
  const toggleLookupGroup = React.useCallback((key: string) => {
    setHiddenLookupGroups((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  // Drawn above every layer, so listed after the last (top) one.
  const lookupOverlayInspector = React.useMemo(
    () =>
      lookupGroups.length ? (
        <LookupOverlayInspector
          groups={lookupGroups}
          hidden={hiddenLookupGroups}
          onToggle={toggleLookupGroup}
        />
      ) : null,
    [hiddenLookupGroups, lookupGroups, toggleLookupGroup],
  );
  const paneSlots = React.useMemo<PaneChromeSlots>(() => {
    const feature = selectedFeature;
    const inspector = feature
      ? {
          title: feature.title,
          onClose: closeFeature,
          body: (
            <>
              <FeatureHitChooser
                hits={featureHits}
                selected={feature}
                onSelect={selectFeature}
              />
              <span {...stylex.props(s.featureKicker)}>
                {feature.layerTitle} · {feature.geometryType}
              </span>
              <span {...stylex.props(s.featureMeta)}>
                {feature.featureId ? `ID ${feature.featureId} · ` : ""}
                {feature.longitude.toFixed(5)}, {feature.latitude.toFixed(5)}
              </span>
              {feature.properties.length ? (
                <dl {...stylex.props(s.featureProperties)}>
                  {feature.properties.map((property) => (
                    <div
                      key={property.name}
                      {...stylex.props(s.featureProperty)}
                    >
                      <dt
                        title={property.name}
                        {...stylex.props(s.featurePropertyName)}
                      >
                        {property.name}
                      </dt>
                      <dd {...stylex.props(s.featurePropertyValue)}>
                        {property.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <Notice tone="neutral">This feature has no properties.</Notice>
              )}
            </>
          ),
        }
      : inspectorOpen
        ? {
            title: "Layer inspector",
            onClose: closeLayers,
            headerAction: (
              <Button size="xs" variant="secondary" onClick={resetLayers}>
                <RotateCcw size={11} />
                Reset all
              </Button>
            ),
            body: (
              <>
                {layers.map((layer, index) => (
                  <LayerInspector
                    key={layer.id}
                    layer={layer}
                    index={index}
                    count={layers.length}
                    expanded={expandedLayerId === layer.id}
                    onExpandedChange={() =>
                      setExpandedLayerId((current) =>
                        current === layer.id ? null : layer.id,
                      )
                    }
                    onChange={(next) => updateLayer(index, next)}
                    onMove={(direction) => moveLayer(index, direction)}
                    onReset={() => {
                      const original = descriptor.layers.find(
                        (candidate) => candidate.id === layer.id,
                      );
                      if (original) updateLayer(index, cloneLayer(original));
                    }}
                  />
                ))}
                {lookupOverlayInspector}
              </>
            ),
          }
        : null;
    return {
      headerTools: (
        <>
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={inspectorOpen}
            onClick={toggleLayers}
          >
            <Layers3 size={13} aria-hidden="true" />
            Layers ({layerCount})
          </Button>
          {editOverlay?.activePin ? (
            <IconButton
              label="Center on active pin"
              size="xs"
              tooltip="kit"
              data-map-center-pin=""
              onClick={centerActivePin}
            >
              <LocateFixed size={13} />
            </IconButton>
          ) : null}
          {editOverlay?.preferNearbyCandidates &&
          editOverlay.candidates.length +
            (editOverlay.lookupPins?.length ?? 0) >
            0 ? (
            <IconButton
              label="Show all candidate pins"
              size="xs"
              tooltip="kit"
              data-map-show-all-candidates=""
              onClick={showAllCandidatePins}
            >
              <ScanSearch size={13} />
            </IconButton>
          ) : null}
          <IconButton label="Reset north" size="xs" onClick={resetNorth}>
            <Compass size={13} />
          </IconButton>
          {onUnload ? (
            <IconButton
              label="Unload interactive map"
              size="xs"
              onClick={onUnload}
            >
              <X size={13} />
            </IconButton>
          ) : null}
        </>
      ),
      toolRail: editOverlay
        ? [
            {
              id: "edit-pins",
              items: EDIT_TOOLS.map((tool) => ({
                id: tool.id,
                label: tool.label,
                shortcut: tool.shortcut,
                icon: tool.icon,
                active: editOverlay.toolMode === tool.mode,
                onSelect: () => editOverlay.onToolModeChange(tool.mode),
              })),
            },
          ]
        : undefined,
      inspector,
      viewportBar: {
        zoom: {
          label: mapChrome.label,
          canZoomOut: mapChrome.canZoomOut,
          canZoomIn: mapChrome.canZoomIn,
          onZoomOut: zoomOut,
          onZoomIn: zoomIn,
          onFit: fitDescriptor,
        },
        statusText: editOverlay?.activePin
          ? formatEditPinStatus(editOverlay.activePin, editOverlay.originalPin)
          : (mapChrome.pointer ?? undefined),
      },
    };
  }, [
    centerActivePin,
    closeFeature,
    closeLayers,
    descriptor.layers,
    editOverlay,
    expandedLayerId,
    featureHits,
    fitDescriptor,
    inspectorOpen,
    layers,
    layerCount,
    lookupOverlayInspector,
    mapChrome,
    moveLayer,
    onUnload,
    resetLayers,
    resetNorth,
    selectFeature,
    selectedFeature,
    showAllCandidatePins,
    toggleLayers,
    updateLayer,
    zoomIn,
    zoomOut,
  ]);
  const inPane = usePaneChrome(paneSlots);

  return (
    <MapWheelRoot
      data-grafy-geo-map="true"
      getCanvas={() => mapRef.current?.getCanvas() ?? null}
      {...mapInteractionProps(
        stylex.props(
          s.shell,
          availableHeight === undefined && s.fillShell,
          inPane && s.paneShell,
        ),
      )}
      style={{ height: availableHeight ?? "100%" }}
    >
      <div
        ref={containerRef}
        aria-label="Interactive GIS map. Click a feature to inspect its properties."
        {...mapInteractionProps(stylex.props(s.map))}
      />
      {/* The map's first tiles have not drawn yet: the loading shine crosses
          the body until MapLibre finishes its first render. */}
      {!mapReady && !mapError ? <PlateShine /> : null}
      {editOverlay?.lookupPins && editOverlay.lookupPins.length > 0 ? (
        <LookupPinLegend sourceLabel={editOverlay.lookupSourceLabel ?? ""} />
      ) : null}
      {inPane ? null : (
        <Surface
          tone="floating"
          shape="pill"
          className="nodrag nowheel nopan"
          xstyle={s.mapControls}
          role="group"
          aria-label="Map controls"
        >
          <IconButton
            label="Zoom out"
            size="2xs"
            onClick={() => mapRef.current?.zoomOut({ duration: 200 })}
          >
            <Minus size={13} />
          </IconButton>
          <IconButton
            label="Zoom in"
            size="2xs"
            onClick={() => mapRef.current?.zoomIn({ duration: 200 })}
          >
            <Plus size={13} />
          </IconButton>
          <IconButton
            label="Fit descriptor bounds"
            size="2xs"
            title={
              descriptor.initial_bounds
                ? "Fit descriptor bounds"
                : "No descriptor bounds"
            }
            disabled={!descriptor.initial_bounds}
            onClick={() => {
              const map = mapRef.current;
              if (map) fitBounds(map, descriptor.initial_bounds, true);
            }}
          >
            <LocateFixed size={13} />
          </IconButton>
          <IconButton
            label="Reset orientation"
            size="2xs"
            onClick={() => mapRef.current?.resetNorthPitch({ duration: 200 })}
          >
            <Compass size={13} />
          </IconButton>
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={inspectorOpen}
            aria-controls={inspectorOpen ? inspectorId : undefined}
            onClick={() => {
              setSelectedFeature(null);
              setInspectorOpen((open) => !open);
            }}
          >
            <Layers3 size={13} aria-hidden="true" />
            {layerCount} {layerCount === 1 ? "layer" : "layers"}
          </Button>
          {onUnload ? (
            <IconButton
              label="Unload interactive map"
              size="2xs"
              onClick={onUnload}
            >
              <X size={13} />
            </IconButton>
          ) : null}
        </Surface>
      )}
      {!inPane && inspectorOpen ? (
        <div
          id={inspectorId}
          role="region"
          aria-label="Map layer inspector"
          {...mapInteractionProps(stylex.props(s.inspector))}
        >
          <div {...stylex.props(s.inspectorHeader)}>
            <span {...stylex.props(s.inspectorTitle)}>Layer inspector</span>
            <Button size="xs" variant="secondary" onClick={resetLayers}>
              <RotateCcw size={11} />
              Reset all
            </Button>
          </div>
          {layers.map((layer, index) => (
            <LayerInspector
              key={layer.id}
              layer={layer}
              index={index}
              count={layers.length}
              expanded={expandedLayerId === layer.id}
              onExpandedChange={() =>
                setExpandedLayerId((current) =>
                  current === layer.id ? null : layer.id,
                )
              }
              onChange={(next) => updateLayer(index, next)}
              onMove={(direction) => moveLayer(index, direction)}
              onReset={() => {
                const original = descriptor.layers.find(
                  (candidate) => candidate.id === layer.id,
                );
                if (original) updateLayer(index, cloneLayer(original));
              }}
            />
          ))}
          {lookupOverlayInspector}
        </div>
      ) : null}
      {!inPane && selectedFeature ? (
        <section
          role="region"
          aria-label="Selected feature details"
          {...mapInteractionProps(stylex.props(s.featurePanel))}
        >
          <header {...stylex.props(s.featureHeader)}>
            <span {...stylex.props(s.featureHeading)}>
              <span {...stylex.props(s.featureKicker)}>
                {selectedFeature.layerTitle} · {selectedFeature.geometryType}
              </span>
              <span {...stylex.props(s.featureTitle)}>
                {selectedFeature.title}
              </span>
              <span {...stylex.props(s.featureMeta)}>
                {selectedFeature.featureId
                  ? `ID ${selectedFeature.featureId} · `
                  : ""}
                {selectedFeature.longitude.toFixed(5)},{" "}
                {selectedFeature.latitude.toFixed(5)}
              </span>
              <FeatureHitChooser
                hits={featureHits}
                selected={selectedFeature}
                onSelect={selectFeature}
              />
            </span>
            <IconButton label="Close feature details" onClick={closeFeature}>
              <X size={13} />
            </IconButton>
          </header>
          {selectedFeature.properties.length ? (
            <dl {...stylex.props(s.featureProperties)}>
              {selectedFeature.properties.map((property) => (
                <div key={property.name} {...stylex.props(s.featureProperty)}>
                  <dt
                    title={property.name}
                    {...stylex.props(s.featurePropertyName)}
                  >
                    {property.name}
                  </dt>
                  <dd {...stylex.props(s.featurePropertyValue)}>
                    {property.value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <Notice tone="neutral" xstyle={s.featureEmpty}>
              This feature has no properties.
            </Notice>
          )}
        </section>
      ) : null}
    </MapWheelRoot>
  );
}
