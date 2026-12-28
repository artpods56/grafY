/**
 * Pin geometry for a map review. Distance, the radius ring, and the overlay
 * feature collection are plain data. The map preview turns them into layers.
 *
 * No React and no DOM.
 */

export type GeoMapToolMode = "select" | "move-pin" | "drop-pin";

export interface GeoPoint {
  readonly lon: number;
  readonly lat: number;
}

export interface GeoMapCandidatePin {
  readonly id: string;
  readonly label: string;
  readonly source: string;
  readonly lon: number;
  readonly lat: number;
  readonly distanceKm?: number | null;
  readonly selected?: boolean;
}

/**
 * One answer of a live tool pinned to a pane, for example a GeoNames place.
 * It is drawn in its own layer, in another shape than the record pins, with
 * `number` inside it: the same number its row carries in the candidates table.
 */
export interface GeoMapLookupPin extends GeoMapCandidatePin {
  readonly number: string;
  /** The person points at this pin's row, or at the pin itself. */
  readonly hovered?: boolean;
}

/** How a pin that already carries a decision got it. */
export type GeoMapDecidedPinStatus =
  | "approved"
  | "picked"
  | "manual_pin"
  | "edited"
  | "rejected"
  | "proposed"
  | "handback";

/**
 * A row whose pin is settled. It sits under the candidates so the person sees
 * what the review already agreed on without covering what is still open.
 */
export interface GeoMapDecidedPin {
  readonly key: string;
  readonly lon: number;
  readonly lat: number;
  readonly status: GeoMapDecidedPinStatus;
  readonly label?: string;
}

export interface GeoMapEditOverlay {
  /** Reference maps keep editing enabled without following the record. */
  readonly stationary?: boolean;
  /** The decision-queue pane whose record owns this camera, when known. */
  readonly reviewPaneId?: string;
  readonly activeKey: string | null;
  readonly toolMode: GeoMapToolMode;
  readonly onToolModeChange: (mode: GeoMapToolMode) => void;
  readonly activePin: GeoPoint | null;
  readonly originalPin: GeoPoint | null;
  readonly candidates: readonly GeoMapCandidatePin[];
  /** Keep the working frame around the record and candidates within 5 km. */
  readonly preferNearbyCandidates?: boolean;
  /** An explicit request to frame every candidate, including distant namesakes. */
  readonly showAllCandidates?: boolean;
  readonly radiusKm: number | null;
  readonly onMoveOrDropPin: (lon: number, lat: number) => void;
  readonly onPickCandidate?: (candidateId: string) => void;
  /** Pins of the other review items, drawn quietly beneath the candidates. */
  readonly decidedPins?: readonly GeoMapDecidedPin[];
  /** Opens the review item a clicked decided pin belongs to. */
  readonly onSelectDecidedPin?: (key: string) => void;
  /** A pinned live tool's numbered answers for the record in hand. */
  readonly lookupPins?: readonly GeoMapLookupPin[];
  /** A request to inspect a pin without changing the decision. */
  readonly previewLookupPinId?: string;
  /** Who answered, for the legend: `GeoNames`. Empty names no source. */
  readonly lookupSourceLabel?: string;
  /** Chooses a clicked lookup pin into the record's decision. */
  readonly onPickLookupPin?: (candidateId: string) => void;
  /** The pointer entered a lookup pin, or left the last one (`null`). */
  readonly onHoverLookupPin?: (candidateId: string | null) => void;
}

export const EDIT_OVERLAY_SOURCE_ID = "grafy-edit-overlay";

export const EDIT_OVERLAY_LAYER_IDS = [
  "grafy-edit-radius-fill",
  "grafy-edit-radius-line",
  "grafy-edit-displacement-line",
  "grafy-edit-decided-pins",
  "grafy-edit-candidates",
  "grafy-edit-candidates-label",
  "grafy-edit-lookup-pins",
  "grafy-edit-lookup-pins-number",
  "grafy-edit-active-pin",
] as const;

/**
 * Lookup answers of one source, as the Layer inspector lists them: `GeoNames`
 * with its pin count. Groups come in the order their first pin arrived.
 */
export interface LookupPinGroup {
  readonly key: string;
  readonly count: number;
}

/**
 * The source a lookup pin is grouped and hidden by: its own source, else the
 * overlay's source label, else `Lookup`.
 */
function lookupPinGroupKey(
  pin: GeoMapLookupPin,
  fallbackLabel: string | undefined,
): string {
  return pin.source.trim() || fallbackLabel?.trim() || "Lookup";
}

export function lookupPinGroups(
  overlay: GeoMapEditOverlay | undefined,
): LookupPinGroup[] {
  const counts = new Map<string, number>();
  for (const pin of overlay?.lookupPins ?? []) {
    if (!Number.isFinite(pin.lon) || !Number.isFinite(pin.lat)) continue;
    const key = lookupPinGroupKey(pin, overlay?.lookupSourceLabel);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => ({ key, count }));
}

/** Render, frame and label the same visible pins. Keep the inspector on the full set. */
export function visibleLookupOverlay(
  overlay: GeoMapEditOverlay | undefined,
  hidden: ReadonlySet<string>,
): GeoMapEditOverlay | undefined {
  if (!overlay?.lookupPins?.length || !hidden.size) return overlay;
  const lookupPins = overlay.lookupPins.filter(
    (pin) => !hidden.has(lookupPinGroupKey(pin, overlay.lookupSourceLabel)),
  );
  if (lookupPins.length === overlay.lookupPins.length) return overlay;
  const visible = { ...overlay, lookupPins };
  return {
    ...visible,
    lookupSourceLabel: lookupPinGroups(visible)
      .map(({ key }) => key)
      .join(", "),
  };
}

/** Mean Earth radius, kilometres. */
const EARTH_RADIUS_KM = 6371.0088;

type Position = [number, number];

export interface EditOverlayFeatureCollection {
  readonly type: "FeatureCollection";
  readonly features: readonly EditOverlayFeature[];
}

export interface EditOverlayFeature {
  readonly type: "Feature";
  readonly properties: Readonly<
    Record<string, string | number | boolean | null>
  >;
  readonly geometry:
    | { readonly type: "Point"; readonly coordinates: Position }
    | { readonly type: "LineString"; readonly coordinates: readonly Position[] }
    | {
        readonly type: "Polygon";
        readonly coordinates: readonly (readonly Position[])[];
      };
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function toDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

function wrapLongitude(degrees: number): number {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return Object.is(wrapped, -180) ? 180 : wrapped;
}

function finitePoint(point: GeoPoint | null): point is GeoPoint {
  return (
    point !== null && Number.isFinite(point.lon) && Number.isFinite(point.lat)
  );
}

/** Great-circle distance in kilometres. */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const dLat = lat2 - lat1;
  const dLon = toRadians(b.lon - a.lon);
  const half =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(half)));
}

function destination(
  lon: number,
  lat: number,
  bearing: number,
  radiusKm: number,
): Position {
  const angular = radiusKm / EARTH_RADIUS_KM;
  const lat1 = toRadians(lat);
  const lon1 = toRadians(lon);
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAngular = Math.sin(angular);
  const cosAngular = Math.cos(angular);
  const lat2 = Math.asin(
    sinLat1 * cosAngular + cosLat1 * sinAngular * Math.cos(bearing),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * sinAngular * cosLat1,
      cosAngular - sinLat1 * Math.sin(lat2),
    );
  return [wrapLongitude(toDegrees(lon2)), toDegrees(lat2)];
}

/**
 * Closed ring around `lon`, `lat`. Index 0 is due north, and the last position
 * repeats the first so the ring has `steps + 1` positions.
 */
export function geodesicCirclePolygon(
  lon: number,
  lat: number,
  radiusKm: number,
  steps = 64,
): readonly Position[] {
  const requested = Number.isFinite(steps) ? Math.floor(steps) : 64;
  const count = requested >= 3 ? requested : 64;
  const ring: Position[] = [];
  for (let index = 0; index < count; index += 1) {
    ring.push(destination(lon, lat, (2 * Math.PI * index) / count, radiusKm));
  }
  const first = ring[0];
  if (first) ring.push([first[0], first[1]]);
  return ring;
}

function circleCenter(overlay: GeoMapEditOverlay): GeoPoint | null {
  if (finitePoint(overlay.activePin)) return overlay.activePin;
  if (finitePoint(overlay.originalPin)) return overlay.originalPin;
  return null;
}

function candidateDistance(
  center: GeoPoint | null,
  candidate: GeoMapCandidatePin,
): number | null {
  if (
    typeof candidate.distanceKm === "number" &&
    Number.isFinite(candidate.distanceKm)
  ) {
    return candidate.distanceKm;
  }
  if (
    !center ||
    !Number.isFinite(candidate.lon) ||
    !Number.isFinite(candidate.lat)
  ) {
    return null;
  }
  return haversineKm(center, { lon: candidate.lon, lat: candidate.lat });
}

function formatKm(km: number): string {
  return (Math.round(km * 10) / 10).toFixed(1);
}

function formatLonLat(point: GeoPoint): string {
  return `${point.lon.toFixed(5)}, ${point.lat.toFixed(5)}`;
}

/** `Moved 1.4 km · 30.62620, 53.95070`, or the pin alone when it has not moved. */
export function formatEditPinStatus(
  activePin: GeoPoint | null,
  originalPin: GeoPoint | null,
): string {
  if (!finitePoint(activePin)) return "";
  const coords = formatLonLat(activePin);
  if (!finitePoint(originalPin)) return coords;
  const kilometres = haversineKm(originalPin, activePin);
  if (!(kilometres > 0)) return coords;
  const label = formatKm(kilometres);
  if (label === "0.0") return coords;
  return `Moved ${label} km · ${coords}`;
}

/**
 * What the camera should show for an overlay: the whole working extent when
 * there is one, or the active pin alone when it has nothing beside it.
 */
export type EditOverlayCameraTarget =
  | {
      readonly kind: "bounds";
      readonly bounds: readonly [
        readonly [number, number],
        readonly [number, number],
      ];
      readonly maxZoom: number;
    }
  | {
      readonly kind: "point";
      readonly center: readonly [number, number];
      readonly minZoom: number;
    };

/** The camera never comes closer than this when it frames an extent. */
const CAMERA_BOUNDS_MAX_ZOOM = 12.5;
/** The camera never goes further than this when it centers on one pin. */
const CAMERA_POINT_MIN_ZOOM = 11.5;
/** Enough vertices to frame a radius ring without a coarse box. */
const CAMERA_RING_STEPS = 32;

/**
 * The radius to ring, or null. A ring is drawn only for a positive finite
 * radius: a spatial search that filters by distance opts in by setting one.
 */
function ringRadiusKm(overlay: GeoMapEditOverlay): number | null {
  const radiusKm = overlay.radiusKm;
  if (radiusKm === null || !Number.isFinite(radiusKm) || radiusKm <= 0) {
    return null;
  }
  return radiusKm;
}

/** A nearby working set still draws every pin; it only changes the camera. */
const NEARBY_CANDIDATE_KM = 5;

/** Table candidates and lookup pins that the camera frames beside the record. */
function framedPins(overlay: GeoMapEditOverlay): GeoMapCandidatePin[] {
  const pins = [...overlay.candidates, ...(overlay.lookupPins ?? [])];
  if (!overlay.preferNearbyCandidates || overlay.showAllCandidates) return pins;
  const anchors = [overlay.originalPin, overlay.activePin].filter(finitePoint);
  if (anchors.length === 0) return pins;
  return pins.filter((pin) => {
    if (!finitePoint(pin)) return false;
    return anchors.some(
      (anchor) => haversineKm(anchor, pin) <= NEARBY_CANDIDATE_KM,
    );
  });
}

/**
 * What the camera is framing, as one string: the record and the pins beside
 * it. A lookup answer arriving after the record was opened changes it, so the
 * map frames the new pins; a hover or a pick does not.
 */
export function editOverlayFocusKey(overlay: GeoMapEditOverlay): string | null {
  if (overlay.stationary || !overlay.activeKey) return null;
  const preview = previewPin(overlay);
  if (preview)
    return JSON.stringify([
      overlay.activeKey,
      preview.id,
      preview.lon,
      preview.lat,
    ]);
  const lookupIds = (overlay.lookupPins ?? []).map((pin) => pin.id);
  const cameraScope = overlay.showAllCandidates ? "all" : "working";
  return `${overlay.activeKey}\u0000${cameraScope}\u0000${lookupIds.join("\u0001")}`;
}

function previewPin(overlay: GeoMapEditOverlay) {
  if (!overlay.previewLookupPinId) return null;
  return overlay.lookupPins?.find(
    (pin) => pin.id === overlay.previewLookupPinId && finitePoint(pin),
  );
}

function focusPoints(overlay: GeoMapEditOverlay): Position[] {
  const active = finitePoint(overlay.activePin) ? overlay.activePin : null;
  const points: Position[] = [];
  if (overlay.preferNearbyCandidates && finitePoint(overlay.originalPin)) {
    points.push([overlay.originalPin.lon, overlay.originalPin.lat]);
  }
  if (active) points.push([active.lon, active.lat]);
  for (const candidate of framedPins(overlay)) {
    if (!Number.isFinite(candidate.lon) || !Number.isFinite(candidate.lat)) {
      continue;
    }
    points.push([candidate.lon, candidate.lat]);
  }
  const radiusKm = ringRadiusKm(overlay);
  if (!active || radiusKm === null) return points;
  for (const [lon, lat] of geodesicCirclePolygon(
    active.lon,
    active.lat,
    radiusKm,
    CAMERA_RING_STEPS,
  )) {
    if (Number.isFinite(lon) && Number.isFinite(lat)) points.push([lon, lat]);
  }
  return points;
}

/** The camera move that shows the active pin and everything beside it. */
export function computeEditOverlayCameraTarget(
  overlay: GeoMapEditOverlay,
): EditOverlayCameraTarget | null {
  const preview = previewPin(overlay);
  if (preview)
    return {
      kind: "point",
      center: [preview.lon, preview.lat],
      minZoom: CAMERA_POINT_MIN_ZOOM,
    };
  const points = focusPoints(overlay);
  if (points.length === 0) return null;
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of points) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (minLon === maxLon && minLat === maxLat) {
    return {
      kind: "point",
      center: [minLon, minLat],
      minZoom: CAMERA_POINT_MIN_ZOOM,
    };
  }
  return {
    kind: "bounds",
    bounds: [
      [minLon, minLat],
      [maxLon, maxLat],
    ],
    maxZoom: CAMERA_BOUNDS_MAX_ZOOM,
  };
}

/** One feature collection for the edit source: ring, move line, candidates, pin. */
export function buildEditOverlayGeoJson(
  overlay: GeoMapEditOverlay,
): EditOverlayFeatureCollection {
  const features: EditOverlayFeature[] = [];
  const center = circleCenter(overlay);
  const radiusKm = ringRadiusKm(overlay);
  if (center && radiusKm !== null) {
    features.push({
      type: "Feature",
      properties: { kind: "radius-circle", radiusKm },
      geometry: {
        type: "Polygon",
        coordinates: [geodesicCirclePolygon(center.lon, center.lat, radiusKm)],
      },
    });
  }

  const origin = overlay.originalPin;
  const active = overlay.activePin;
  if (finitePoint(origin) && finitePoint(active)) {
    const distanceKm = haversineKm(origin, active);
    if (distanceKm > 0) {
      features.push({
        type: "Feature",
        properties: { kind: "displacement-line", distanceKm },
        geometry: {
          type: "LineString",
          coordinates: [
            [origin.lon, origin.lat],
            [active.lon, active.lat],
          ],
        },
      });
    }
  }

  for (const pin of overlay.decidedPins ?? []) {
    if (pin.status === "rejected") continue;
    if (pin.key === overlay.activeKey) continue;
    if (!Number.isFinite(pin.lon) || !Number.isFinite(pin.lat)) continue;
    features.push({
      type: "Feature",
      properties: {
        kind: "decided-pin",
        recordKey: pin.key,
        status: pin.status,
        label: pin.label ?? "",
      },
      geometry: { type: "Point", coordinates: [pin.lon, pin.lat] },
    });
  }

  for (const candidate of overlay.candidates) {
    if (!Number.isFinite(candidate.lon) || !Number.isFinite(candidate.lat)) {
      continue;
    }
    features.push({
      type: "Feature",
      properties: {
        kind: "candidate",
        candidateId: candidate.id,
        label: candidate.label,
        source: candidate.source,
        selected: candidate.selected === true,
        distanceKm: candidateDistance(center, candidate),
      },
      geometry: {
        type: "Point",
        coordinates: [candidate.lon, candidate.lat],
      },
    });
  }

  for (const pin of overlay.lookupPins ?? []) {
    if (!Number.isFinite(pin.lon) || !Number.isFinite(pin.lat)) continue;
    features.push({
      type: "Feature",
      properties: {
        kind: "lookup-candidate",
        candidateId: pin.id,
        number: pin.number,
        label: pin.label,
        source: pin.source,
        selected: pin.selected === true,
        hovered: pin.hovered === true,
        distanceKm: candidateDistance(center, pin),
      },
      geometry: { type: "Point", coordinates: [pin.lon, pin.lat] },
    });
  }

  if (finitePoint(active)) {
    features.push({
      type: "Feature",
      properties: { kind: "active-pin" },
      geometry: { type: "Point", coordinates: [active.lon, active.lat] },
    });
  }

  return { type: "FeatureCollection", features };
}
