import { describe, expect, it } from "vitest";

import {
  buildEditOverlayGeoJson,
  formatEditPinStatus,
  geodesicCirclePolygon,
  haversineKm,
  type GeoMapEditOverlay,
} from "./edit-overlay";

const EARTH_RADIUS_KM = 6371.0088;

function overlay(
  overrides: Partial<GeoMapEditOverlay> = {},
): GeoMapEditOverlay {
  return {
    activeKey: "12",
    toolMode: "select",
    onToolModeChange: () => {},
    activePin: { lon: 30.6262, lat: 53.9507 },
    originalPin: { lon: 30.5, lat: 53.9 },
    candidates: [
      {
        id: "geonames",
        label: "Mahilyow",
        source: "geonames",
        lon: 30.35,
        lat: 53.92,
        selected: true,
      },
    ],
    radiusKm: 15,
    onMoveOrDropPin: () => {},
    ...overrides,
  };
}

describe("haversineKm", () => {
  it("is zero at one point and one degree of longitude on the equator", () => {
    const origin = { lon: 0, lat: 0 };
    expect(haversineKm(origin, origin)).toBe(0);
    expect(haversineKm(origin, { lon: 1, lat: 0 })).toBeCloseTo(
      (EARTH_RADIUS_KM * Math.PI) / 180,
      6,
    );
  });
});

describe("geodesicCirclePolygon", () => {
  it("closes a ring whose vertices sit on the requested radius", () => {
    const ring = geodesicCirclePolygon(30.6262, 53.9507, 15);
    expect(ring).toHaveLength(65);
    expect(ring[0]).toEqual(ring[64]);
    const center = { lon: 30.6262, lat: 53.9507 };
    const north = ring[0];
    const east = ring[16];
    if (!north || !east) throw new Error("expected ring vertices");
    expect(north[1]).toBeGreaterThan(center.lat);
    expect(east[0]).toBeGreaterThan(center.lon);
    for (const position of [north, east, ring[32], ring[48]]) {
      if (!position) continue;
      expect(
        haversineKm(center, { lon: position[0], lat: position[1] }),
      ).toBeCloseTo(15, 4);
    }
  });
});

describe("buildEditOverlayGeoJson", () => {
  it("emits the radius, the move, the candidates, and the active pin", () => {
    const collection = buildEditOverlayGeoJson(overlay());
    expect(
      collection.features.map((feature) => feature.properties.kind),
    ).toEqual([
      "radius-circle",
      "displacement-line",
      "candidate",
      "active-pin",
    ]);
    const candidate = collection.features[2];
    expect(candidate?.properties).toMatchObject({
      kind: "candidate",
      candidateId: "geonames",
      label: "Mahilyow",
      source: "geonames",
      selected: true,
    });
    expect(candidate?.properties.distanceKm).toEqual(expect.any(Number));
    const ring = collection.features[0]?.geometry;
    expect(ring?.type).toBe("Polygon");
  });

  it("omits the ring and the move line when they have nothing to draw", () => {
    const pin = { lon: 30.6262, lat: 53.9507 };
    const collection = buildEditOverlayGeoJson(
      overlay({
        activePin: pin,
        originalPin: pin,
        radiusKm: 0,
        candidates: [],
      }),
    );
    expect(
      collection.features.map((feature) => feature.properties.kind),
    ).toEqual(["active-pin"]);
  });
});

describe("formatEditPinStatus", () => {
  it("prints the move and the active coordinates, latitude first", () => {
    const active = { lon: 30.6262, lat: 53.9507 };
    const degrees = (1.4 / EARTH_RADIUS_KM) * (180 / Math.PI);
    const original = { lon: 30.6262, lat: 53.9507 - degrees };
    expect(formatEditPinStatus(active, original)).toBe(
      "Moved 1.4 km · 53.95070, 30.62620",
    );
    expect(formatEditPinStatus(active, active)).toBe("53.95070, 30.62620");
    expect(formatEditPinStatus(null, original)).toBe("");
  });
});
