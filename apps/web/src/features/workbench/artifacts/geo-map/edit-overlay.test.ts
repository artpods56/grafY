import { describe, expect, it } from "vitest";

import {
  buildEditOverlayGeoJson,
  computeEditOverlayCameraTarget,
  EDIT_OVERLAY_LAYER_IDS,
  editOverlayFocusKey,
  formatEditPinStatus,
  geodesicCirclePolygon,
  haversineKm,
  lookupPinGroups,
  visibleLookupOverlay,
  type GeoMapDecidedPin,
  type GeoMapEditOverlay,
  type GeoMapLookupPin,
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

describe("EDIT_OVERLAY_LAYER_IDS", () => {
  it("paints decided pins under the candidates and the active pin", () => {
    expect(EDIT_OVERLAY_LAYER_IDS).toEqual([
      "grafy-edit-radius-fill",
      "grafy-edit-radius-line",
      "grafy-edit-displacement-line",
      "grafy-edit-decided-pins",
      "grafy-edit-candidates",
      "grafy-edit-candidates-label",
      "grafy-edit-lookup-pins",
      "grafy-edit-lookup-pins-number",
      "grafy-edit-active-pin",
    ]);
  });
});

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

  it("rings only a positive finite radius", () => {
    for (const radiusKm of [
      null,
      0,
      -3,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      const kinds = buildEditOverlayGeoJson(overlay({ radiusKm })).features.map(
        (feature) => feature.properties.kind,
      );
      expect(kinds).not.toContain("radius-circle");
    }
  });

  it("draws decided pins between the move line and the candidates", () => {
    const decided: GeoMapDecidedPin[] = [
      { key: "9", lon: 30.1, lat: 53.8, status: "approved", label: "Minsk" },
      { key: "10", lon: 30.2, lat: 53.85, status: "edited" },
    ];
    const collection = buildEditOverlayGeoJson(
      overlay({ decidedPins: decided }),
    );
    expect(
      collection.features.map((feature) => feature.properties.kind),
    ).toEqual([
      "radius-circle",
      "displacement-line",
      "decided-pin",
      "decided-pin",
      "candidate",
      "active-pin",
    ]);
    expect(collection.features[2]?.properties).toEqual({
      kind: "decided-pin",
      recordKey: "9",
      status: "approved",
      label: "Minsk",
    });
    expect(collection.features[3]?.properties).toEqual({
      kind: "decided-pin",
      recordKey: "10",
      status: "edited",
      label: "",
    });
    expect(collection.features[2]?.geometry).toEqual({
      type: "Point",
      coordinates: [30.1, 53.8],
    });
  });

  it("skips the active item's own pin, rejected pins, and dead coordinates", () => {
    const decided: GeoMapDecidedPin[] = [
      { key: "12", lon: 29, lat: 53, status: "approved" },
      { key: "13", lon: 29.5, lat: 53.5, status: "rejected" },
      { key: "14", lon: Number.NaN, lat: 53.5, status: "picked" },
      {
        key: "15",
        lon: 29.6,
        lat: Number.POSITIVE_INFINITY,
        status: "manual_pin",
      },
      { key: "16", lon: 29.7, lat: 53.7, status: "manual_pin" },
    ];
    const collection = buildEditOverlayGeoJson(
      overlay({ decidedPins: decided }),
    );
    expect(
      collection.features
        .filter((feature) => feature.properties.kind === "decided-pin")
        .map((feature) => feature.properties.recordKey),
    ).toEqual(["16"]);
  });

  it("draws nothing for decided pins when the overlay has none", () => {
    const collection = buildEditOverlayGeoJson(overlay({ decidedPins: [] }));
    expect(
      collection.features
        .map((feature) => feature.properties.kind)
        .filter((kind) => kind === "decided-pin"),
    ).toEqual([]);
  });
});

describe("computeEditOverlayCameraTarget", () => {
  const pin = { lon: 30.6262, lat: 53.9507 };

  it("centers on the active pin when nothing else has to fit", () => {
    expect(
      computeEditOverlayCameraTarget(
        overlay({ activePin: pin, candidates: [], radiusKm: null }),
      ),
    ).toEqual({
      kind: "point",
      center: [30.6262, 53.9507],
      minZoom: 11.5,
    });
  });

  it("frames the active pin with its candidates", () => {
    const target = computeEditOverlayCameraTarget(
      overlay({
        activePin: pin,
        radiusKm: null,
        candidates: [
          {
            id: "geonames",
            label: "Mahilyow",
            source: "geonames",
            lon: 30.35,
            lat: 53.92,
          },
        ],
      }),
    );
    expect(target).toEqual({
      kind: "bounds",
      bounds: [
        [30.35, 53.92],
        [30.6262, 53.9507],
      ],
      maxZoom: 12.5,
    });
  });

  it("keeps a related-candidate frame near the record and leaves distant namesakes drawn", () => {
    const target = computeEditOverlayCameraTarget(
      overlay({
        activePin: pin,
        originalPin: { lon: 30.5, lat: 53.9 },
        candidates: [
          {
            id: "near",
            label: "Near",
            source: "register",
            lon: 30.65,
            lat: 53.95,
          },
          {
            id: "namesake",
            label: "Far namesake",
            source: "register",
            lon: 32,
            lat: 52.5,
          },
        ],
        radiusKm: null,
        preferNearbyCandidates: true,
      }),
    );

    expect(target).toEqual({
      kind: "bounds",
      bounds: [
        [30.5, 53.9],
        [30.65, 53.9507],
      ],
      maxZoom: 12.5,
    });
  });

  it("frames every related candidate when explicitly requested", () => {
    const base = overlay({
      activePin: pin,
      originalPin: pin,
      candidates: [
        {
          id: "namesake",
          label: "Far namesake",
          source: "register",
          lon: 32,
          lat: 52.5,
        },
      ],
      radiusKm: null,
      preferNearbyCandidates: true,
    });

    expect(computeEditOverlayCameraTarget(base)).toMatchObject({
      kind: "point",
      center: [pin.lon, pin.lat],
    });
    expect(
      computeEditOverlayCameraTarget({ ...base, showAllCandidates: true }),
    ).toEqual({
      kind: "bounds",
      bounds: [
        [pin.lon, 52.5],
        [32, pin.lat],
      ],
      maxZoom: 12.5,
    });
    expect(editOverlayFocusKey(base)).not.toBe(
      editOverlayFocusKey({ ...base, showAllCandidates: true }),
    );
  });

  it("frames all candidates when a record has no usable point", () => {
    expect(
      computeEditOverlayCameraTarget(
        overlay({
          activePin: null,
          originalPin: null,
          radiusKm: null,
          preferNearbyCandidates: true,
        }),
      ),
    ).toMatchObject({ kind: "point", center: [30.35, 53.92] });
  });

  it("frames the radius ring around the active pin", () => {
    const target = computeEditOverlayCameraTarget(
      overlay({ activePin: pin, candidates: [], radiusKm: 15 }),
    );
    if (target?.kind !== "bounds") throw new Error("expected a bounds target");
    const ring = geodesicCirclePolygon(pin.lon, pin.lat, 15, 32);
    const lons = ring.map(([lon]) => lon);
    const lats = ring.map(([, lat]) => lat);
    expect(target.bounds[0][0]).toBeCloseTo(Math.min(...lons), 10);
    expect(target.bounds[0][1]).toBeCloseTo(Math.min(...lats), 10);
    expect(target.bounds[1][0]).toBeCloseTo(Math.max(...lons), 10);
    expect(target.bounds[1][1]).toBeCloseTo(Math.max(...lats), 10);
    expect(target.maxZoom).toBe(12.5);
  });

  it("drops a candidate that has no usable coordinate", () => {
    expect(
      computeEditOverlayCameraTarget(
        overlay({
          activePin: pin,
          radiusKm: null,
          candidates: [
            {
              id: "broken",
              label: "Nowhere",
              source: "geonames",
              lon: Number.NaN,
              lat: 53.9,
            },
          ],
        }),
      ),
    ).toEqual({ kind: "point", center: [30.6262, 53.9507], minZoom: 11.5 });
  });

  it("falls back to a point when every focus point is the same place", () => {
    expect(
      computeEditOverlayCameraTarget(
        overlay({
          activePin: pin,
          radiusKm: null,
          candidates: [
            {
              id: "same",
              label: "Here",
              source: "geonames",
              lon: pin.lon,
              lat: pin.lat,
            },
          ],
        }),
      ),
    ).toEqual({ kind: "point", center: [30.6262, 53.9507], minZoom: 11.5 });
  });

  it("has no target without an active pin", () => {
    expect(
      computeEditOverlayCameraTarget(
        overlay({ activePin: null, candidates: [], radiusKm: null }),
      ),
    ).toBeNull();
    expect(
      computeEditOverlayCameraTarget(
        overlay({
          activePin: { lon: Number.NaN, lat: 53.9 },
          candidates: [],
          radiusKm: null,
        }),
      ),
    ).toBeNull();
  });
});

describe("formatEditPinStatus", () => {
  it("prints the move and the active coordinates, longitude first", () => {
    const active = { lon: 30.6262, lat: 53.9507 };
    const degrees = (1.4 / EARTH_RADIUS_KM) * (180 / Math.PI);
    const original = { lon: 30.6262, lat: 53.9507 - degrees };
    expect(formatEditPinStatus(active, original)).toBe(
      "Moved 1.4 km · 30.62620, 53.95070",
    );
    expect(formatEditPinStatus(active, active)).toBe("30.62620, 53.95070");
    expect(formatEditPinStatus(null, original)).toBe("");
  });
});

describe("lookup pins", () => {
  const lookupPins: readonly GeoMapLookupPin[] = [
    {
      id: "geonames:1",
      label: "Gorodishche",
      source: "GeoNames",
      lon: 30.4,
      lat: 53.8,
      distanceKm: 3.2,
      number: "1",
    },
    {
      id: "geonames:2",
      label: "Gorodok",
      source: "GeoNames",
      lon: 30.9,
      lat: 54.1,
      distanceKm: null,
      number: "2",
      selected: true,
      hovered: true,
    },
    {
      id: "broken",
      label: "Nowhere",
      source: "GeoNames",
      lon: Number.NaN,
      lat: 54,
      number: "3",
    },
  ];

  it("draws each finite lookup pin as its own numbered kind", () => {
    const features = buildEditOverlayGeoJson(
      overlay({ candidates: [], radiusKm: null, lookupPins }),
    ).features.filter(
      (feature) => feature.properties.kind === "lookup-candidate",
    );
    expect(features.map((feature) => feature.properties)).toEqual([
      {
        kind: "lookup-candidate",
        candidateId: "geonames:1",
        number: "1",
        label: "Gorodishche",
        source: "GeoNames",
        selected: false,
        hovered: false,
        distanceKm: 3.2,
      },
      expect.objectContaining({
        candidateId: "geonames:2",
        number: "2",
        selected: true,
        hovered: true,
      }),
    ]);
    // With no distance of its own, the pin's distance is measured from the pin in hand.
    expect(features[1]?.properties.distanceKm).toBeGreaterThan(0);
  });

  it("keeps lookup pins apart from the table's own candidates", () => {
    const kinds = buildEditOverlayGeoJson(overlay({ lookupPins })).features.map(
      (feature) => feature.properties.kind,
    );
    expect(kinds.filter((kind) => kind === "candidate")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "lookup-candidate")).toHaveLength(2);
    // The pin in hand is still drawn last, over every candidate.
    expect(kinds.at(-1)).toBe("active-pin");
  });

  it("previews only a visible candidate and restores the extent on dismissal", () => {
    const base = overlay({ lookupPins });
    const preview = { ...base, previewLookupPinId: "geonames:2" };
    expect(editOverlayFocusKey(base)).not.toBe(editOverlayFocusKey(preview));
    expect(computeEditOverlayCameraTarget(preview)).toMatchObject({
      kind: "point",
      center: [30.9, 54.1],
    });
    expect(
      computeEditOverlayCameraTarget({
        ...preview,
        lookupPins: lookupPins.slice(0, 1),
      }),
    ).toMatchObject({ kind: "bounds" });
    expect(computeEditOverlayCameraTarget(base)).toMatchObject({
      kind: "bounds",
    });
  });

  it("frames lookup pins with the pin in hand", () => {
    const target = computeEditOverlayCameraTarget(
      overlay({ candidates: [], radiusKm: null, lookupPins }),
    );
    expect(target?.kind).toBe("bounds");
    if (target?.kind !== "bounds") return;
    expect(target.bounds[1][0]).toBeCloseTo(30.9);
    expect(target.bounds[1][1]).toBeCloseTo(54.1);
  });

  it("refocuses when an answer arrives, not on a hover or a pick", () => {
    const base = overlay({ lookupPins: [] });
    const answered = overlay({ lookupPins });
    const hovered = overlay({
      lookupPins: lookupPins.map((pin) => ({ ...pin, hovered: !pin.hovered })),
    });
    const picked = overlay({
      lookupPins: lookupPins.map((pin, index) => ({
        ...pin,
        selected: index === 1,
      })),
    });
    expect(editOverlayFocusKey(base)).not.toBe(editOverlayFocusKey(answered));
    expect(editOverlayFocusKey(hovered)).toBe(editOverlayFocusKey(answered));
    expect(editOverlayFocusKey(picked)).toBe(editOverlayFocusKey(answered));
    expect(editOverlayFocusKey(overlay({ activeKey: null }))).toBeNull();
  });

  it("groups finite lookup pins by source, in arrival order", () => {
    const sgkp: GeoMapLookupPin = {
      id: "sgkp:1",
      label: "Grodzisko",
      source: "SGKP",
      lon: 30.5,
      lat: 53.9,
      number: "1",
    };
    const unnamed: GeoMapLookupPin = { ...sgkp, id: "x", source: " " };
    expect(
      lookupPinGroups(
        overlay({
          lookupPins: [lookupPins[0]!, sgkp, ...lookupPins.slice(1), unnamed],
          lookupSourceLabel: "Places",
        }),
      ),
    ).toEqual([
      { key: "GeoNames", count: 2 },
      { key: "SGKP", count: 1 },
      { key: "Places", count: 1 },
    ]);
    expect(lookupPinGroups(undefined)).toEqual([]);
    expect(lookupPinGroups(overlay({ lookupPins: [unnamed] }))).toEqual([
      { key: "Lookup", count: 1 },
    ]);
  });

  it("excludes hidden pins from the legend, camera and rendered data", () => {
    const source = overlay({
      lookupPins,
      candidates: [],
      lookupSourceLabel: "GeoNames",
    });
    const visible = visibleLookupOverlay(source, new Set(["GeoNames"]))!;
    expect(visible.lookupSourceLabel).toBe("");
    expect(visible.lookupPins).toEqual([]);
    expect(editOverlayFocusKey(visible)).toBe(
      editOverlayFocusKey({ ...source, lookupPins: [] }),
    );
    expect(
      buildEditOverlayGeoJson(visible).features.some(
        (feature) => feature.properties.kind === "lookup-candidate",
      ),
    ).toBe(false);
    expect(visibleLookupOverlay(source, new Set())).toBe(source);
  });
});
