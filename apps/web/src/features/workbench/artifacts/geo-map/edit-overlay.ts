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

export interface GeoMapEditOverlay {
  readonly activeKey: string | null;
  readonly toolMode: GeoMapToolMode;
  readonly onToolModeChange: (mode: GeoMapToolMode) => void;
  readonly activePin: GeoPoint | null;
  readonly originalPin: GeoPoint | null;
  readonly candidates: readonly GeoMapCandidatePin[];
  readonly radiusKm: number | null;
  readonly onRadiusKmChange?: (km: number | null) => void;
  readonly onMoveOrDropPin: (lon: number, lat: number) => void;
  readonly onPickCandidate?: (candidateId: string) => void;
}

export const EDIT_OVERLAY_SOURCE_ID = "grafy-edit-overlay";

export const EDIT_OVERLAY_LAYER_IDS = [
  "grafy-edit-radius-fill",
  "grafy-edit-radius-line",
  "grafy-edit-displacement-line",
  "grafy-edit-candidates",
  "grafy-edit-candidates-label",
  "grafy-edit-active-pin",
] as const;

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

function formatLatLon(point: GeoPoint): string {
  return `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
}

/** `Moved 1.4 km · 53.95070, 30.62620`, or the pin alone when it has not moved. */
export function formatEditPinStatus(
  activePin: GeoPoint | null,
  originalPin: GeoPoint | null,
): string {
  if (!finitePoint(activePin)) return "";
  const coords = formatLatLon(activePin);
  if (!finitePoint(originalPin)) return coords;
  const kilometres = haversineKm(originalPin, activePin);
  if (!(kilometres > 0)) return coords;
  const label = formatKm(kilometres);
  if (label === "0.0") return coords;
  return `Moved ${label} km · ${coords}`;
}

/** One feature collection for the edit source: ring, move line, candidates, pin. */
export function buildEditOverlayGeoJson(
  overlay: GeoMapEditOverlay,
): EditOverlayFeatureCollection {
  const features: EditOverlayFeature[] = [];
  const center = circleCenter(overlay);
  const radiusKm = overlay.radiusKm;
  if (center && typeof radiusKm === "number" && radiusKm > 0) {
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

  if (finitePoint(active)) {
    features.push({
      type: "Feature",
      properties: { kind: "active-pin" },
      geometry: { type: "Point", coordinates: [active.lon, active.lat] },
    });
  }

  return { type: "FeatureCollection", features };
}
