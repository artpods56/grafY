import { describe, expect, it } from "vitest";
import { hasEffectiveLayers, parseVirtualRaster } from "./virtual-raster";
import { recognitionSource } from "./recognition-history";

const source = {
  artifact_id: "source",
  artifact_type: "file.tiff",
  schema_version: 1,
};
const features = {
  artifact_id: "mask",
  artifact_type: "geo.feature_collection",
  schema_version: 1,
};

describe("virtual raster descriptors", () => {
  it.each([
    { steps: [], masks: [], page: 0, expected: false },
    {
      steps: [{ transform_id: "image.median_denoise" }],
      masks: [],
      page: 3,
      expected: true,
    },
    { steps: [], masks: [{ features, page: 2 }], page: 2, expected: true },
    { steps: [], masks: [{ features, page: 2 }], page: 1, expected: false },
  ])("resolves effective layers for %o", ({ steps, masks, page, expected }) => {
    const raster = parseVirtualRaster({ source, steps, masks });

    const effective = hasEffectiveLayers(raster, page);

    expect(effective).toBe(expected);
  });

  it.each([
    null,
    { source: features },
    { source, steps: [null] },
    { source, steps: [{ transform_id: "blur", config: [] }] },
    { source, masks: [{ features, page: -1 }] },
    { source, masks: [{ features: source }] },
    { source, masks: [{ features, fill: [-1, 2, 3] }] },
  ])("rejects malformed descriptor %o", (value) => {
    const parse = () => parseVirtualRaster(value);

    expect(parse).toThrow("Invalid virtual raster");
  });
});

describe("recognition history", () => {
  const result = {
    artifact_id: "recognized",
    artifact_type: "ocr.tiff_recognized_text",
    schema_version: 1,
  };
  const origin = { nodeId: "read", port: "text", fingerprint: "fp" };
  const entry = {
    id: "entry",
    current: true,
    run_id: "run",
    fingerprint: "fp",
    outputs: { text: result },
    settings: { config: { crop_source: "Preprocessed raster" } },
    recorded_at: "",
    started_by: null,
  };

  it.each([
    { entries: [entry], expected: "Virtual raster" },
    {
      entries: [
        { ...entry, settings: { config: { crop_source: "Original TIFF" } } },
      ],
      expected: "Original TIFF",
    },
    { entries: [{ ...entry, run_id: null }], expected: "Unknown" },
    { entries: [{ ...entry, settings: null }], expected: "Unknown" },
    { entries: [{ ...entry, outputs: { text: source } }], expected: "Unknown" },
    { entries: [{ ...entry, fingerprint: "other" }], expected: "Unknown" },
    { entries: [entry, { ...entry, id: "duplicate" }], expected: "Unknown" },
  ])(
    "requires a single exact recorded output for $expected",
    ({ entries, expected }) => {
      const recognition = recognitionSource(
        { entries },
        origin,
        result.artifact_id,
        true,
      );

      expect(recognition).toBe(expected);
    },
  );

  it("uses the chosen historical entry even after another run becomes current", () => {
    const history = {
      entries: [
        entry,
        {
          ...entry,
          id: "past",
          current: false,
          settings: { config: { crop_source: "Original TIFF" } },
        },
      ],
    };

    const recognition = recognitionSource(
      history,
      { ...origin, historyId: "past" },
      result.artifact_id,
      true,
    );

    expect(recognition).toBe("Original TIFF");
  });
});
