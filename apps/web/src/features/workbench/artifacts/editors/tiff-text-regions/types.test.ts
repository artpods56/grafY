import { describe, expect, it } from "vitest";

import {
  parseTiffTextRegionsPayload,
  serializeTiffTextRegionsPayload,
} from "./types";

const SOURCE = {
  artifact_id: "a0000000-0000-4000-8000-000000000001",
  artifact_type: "file.tiff",
  schema_version: 1,
};

const RASTER = {
  artifact_id: "b0000000-0000-4000-8000-000000000002",
  artifact_type: "image.virtual_raster",
  schema_version: 1,
};

const WINDOW = { page: 0, col: 10, row: 20, width: 800, height: 600 };

const BOX = [
  [10, 10],
  [60, 10],
  [60, 40],
  [10, 40],
] as const;

function parse(raw: unknown) {
  const result = parseTiffTextRegionsPayload(raw);
  if (!result.ok) throw new Error(result.reason);
  return result.payload;
}

describe("parseTiffTextRegionsPayload raster field", () => {
  it("reads the optional raster ref alongside source, keeping its type", () => {
    const payload = parse({
      source: SOURCE,
      raster: RASTER,
      window: WINDOW,
      regions: [{ polygon: BOX, text: "Mahilow", score: 0.9 }],
    });
    expect(payload.source).toEqual(SOURCE);
    expect(payload.raster).toEqual(RASTER);
    expect(payload.rasterExtra).toEqual({});
  });

  it("defaults a raster ref's type to image.virtual_raster@1 when the wire omits it", () => {
    const payload = parse({
      source: SOURCE,
      raster: { artifact_id: RASTER.artifact_id },
      window: WINDOW,
      regions: [],
    });
    expect(payload.raster).toEqual({
      artifact_id: RASTER.artifact_id,
      artifact_type: "image.virtual_raster",
      schema_version: 1,
    });
  });

  it("treats an absent raster key as undefined, and an explicit null as null", () => {
    const absent = parse({ source: SOURCE, window: WINDOW, regions: [] });
    expect(absent.raster).toBeUndefined();
    expect("raster" in absent.extra).toBe(false);

    const explicitNull = parse({
      source: SOURCE,
      raster: null,
      window: WINDOW,
      regions: [],
    });
    expect(explicitNull.raster).toBeNull();
  });

  it("keeps an unparseable raster verbatim in extra instead of dropping it", () => {
    const payload = parse({
      source: SOURCE,
      raster: "not-a-ref",
      window: WINDOW,
      regions: [],
    });
    expect(payload.raster).toBeUndefined();
    expect(payload.extra).toEqual({ raster: "not-a-ref" });
  });

  it("keeps raster keys outside the modelled identity in rasterExtra", () => {
    const payload = parse({
      source: SOURCE,
      raster: { ...RASTER, content_hash: "sha256:abc" },
      window: WINDOW,
      regions: [],
    });
    expect(payload.raster).toEqual(RASTER);
    expect(payload.rasterExtra).toEqual({ content_hash: "sha256:abc" });
  });
});

describe("serializeTiffTextRegionsPayload raster round-trip", () => {
  it("writes the raster ref back when the payload carried one", () => {
    const payload = parse({
      source: SOURCE,
      raster: { ...RASTER, content_hash: "sha256:abc" },
      window: WINDOW,
      regions: [{ polygon: BOX, text: "Mahilow", score: 0.9 }],
    });
    const serialized = serializeTiffTextRegionsPayload({
      ...payload,
      regions: [
        {
          polygon: BOX,
          reading: { text: "Mahilow!", confidence: null },
          readingField: "text",
          extra: {},
          readingExtra: {},
        },
      ],
    });
    expect(serialized.raster).toEqual({
      ...RASTER,
      content_hash: "sha256:abc",
    });
    expect(serialized.source).toEqual(SOURCE);
    expect(serialized.regions).toHaveLength(1);
  });

  it("leaves the raster key absent when the stored payload had none", () => {
    const payload = parse({ source: SOURCE, window: WINDOW, regions: [] });
    const serialized = serializeTiffTextRegionsPayload(payload);
    expect("raster" in serialized).toBe(false);
  });

  it("writes an explicit null back as null", () => {
    const payload = parse({
      source: SOURCE,
      raster: null,
      window: WINDOW,
      regions: [],
    });
    expect(serializeTiffTextRegionsPayload(payload).raster).toBeNull();
  });

  it("writes an unparseable raster back verbatim", () => {
    const payload = parse({
      source: SOURCE,
      raster: "not-a-ref",
      window: WINDOW,
      regions: [],
    });
    expect(serializeTiffTextRegionsPayload(payload).raster).toBe("not-a-ref");
  });

  it("round-trips an optional region centerline and omits it when absent", () => {
    const centerline = [
      [10, 25],
      [35, 20],
      [60, 25],
    ];
    const payload = parse({
      source: SOURCE,
      window: WINDOW,
      regions: [
        { polygon: BOX, centerline, text: "Curved", score: 0.9 },
        { polygon: BOX, text: "Straight", score: 0.8 },
      ],
    });
    expect(payload.regions[0]?.centerline).toEqual(centerline);
    expect(payload.regions[1]?.centerline).toBeUndefined();

    const serialized = serializeTiffTextRegionsPayload(payload);
    const regions = serialized.regions as Record<string, unknown>[];
    expect(regions[0]?.centerline).toEqual(centerline);
    expect("centerline" in (regions[1] ?? {})).toBe(false);
  });
});
