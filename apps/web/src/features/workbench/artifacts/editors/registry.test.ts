import { describe, expect, it } from "vitest";

import {
  parseEvalComparison,
  parseEvalItemResult,
  parseEvalSummary,
} from "../artifact-renderers/eval/eval-payload";
import {
  authorableArtifactTypes,
  getArtifactEditor,
  getDefaultPayloadForType,
  JSON_EDITOR,
  MARKDOWN_EDITOR,
  SCHEMA_EDITOR,
  TABLE_EDITOR,
  TEXT_EDITOR,
  typesFromDisabledPacks,
} from "./registry";

describe("getArtifactEditor", () => {
  it("returns the specialized editor for registered types", () => {
    expect(getArtifactEditor("scalar.text", 1)?.typeKey).toBe(
      TEXT_EDITOR.typeKey,
    );
    expect(getArtifactEditor("table.data", 1)?.typeKey).toBe(
      TABLE_EDITOR.typeKey,
    );
    expect(getArtifactEditor("text.markdown", 1)?.typeKey).toBe(
      MARKDOWN_EDITOR.typeKey,
    );
  });

  it("registers Answer format with its own view toggle", () => {
    expect(getArtifactEditor("json.schema", 1)).toBe(SCHEMA_EDITOR);
    expect(SCHEMA_EDITOR.ownsViewToggle).toBe(true);
    expect(getArtifactEditor("json.schema", 2)).toBe(JSON_EDITOR);
  });

  it("falls back to raw JSON for an authorable type without a specialized editor", () => {
    expect(getArtifactEditor("scalar.integer", 1, { authorable: true })).toBe(
      JSON_EDITOR,
    );
    expect(getArtifactEditor("ocr.tiff_text_regions", 1)).toBe(JSON_EDITOR);
    expect(getArtifactEditor("ocr.tiff_recognized_text", 1)).toBe(JSON_EDITOR);
  });

  it("returns null for a catalogued type that cannot be authored", () => {
    expect(getArtifactEditor("file.tiff", 1, { authorable: false })).toBeNull();
  });
});

describe("getDefaultPayloadForType", () => {
  it("returns the specialized starter JSON for known types", () => {
    expect(getDefaultPayloadForType("scalar.text", 1)).toEqual({ value: "" });
    expect(getDefaultPayloadForType("text.markdown", 1)).toEqual({
      markdown: "",
    });
    expect(getDefaultPayloadForType("scalar.integer", 1)).toEqual({
      value: 0,
    });
    expect(getDefaultPayloadForType("table.data", 1)).toEqual({
      columns: [{ id: "column_1", title: "Column 1", value_type: "text" }],
      rows: [{ column_1: "" }],
    });
    expect(getDefaultPayloadForType("json.schema", 1)).toEqual({
      value: '{"type":"object","properties":{},"additionalProperties":false}',
    });
    expect(getDefaultPayloadForType("geo.feature_collection", 1)).toEqual({
      type: "FeatureCollection",
      crs: "EPSG:4326",
      features: [],
      source_name: "untitled",
      bounds: null,
    });
  });

  it("starts evaluation artifacts from payloads their cards can read", () => {
    expect(
      parseEvalItemResult(getDefaultPayloadForType("eval.item_result", 1)),
    ).not.toBeNull();
    expect(
      parseEvalSummary(getDefaultPayloadForType("eval.summary", 1)),
    ).not.toBeNull();
    expect(
      parseEvalComparison(getDefaultPayloadForType("eval.comparison", 1)),
    ).not.toBeNull();
  });

  it("starts the other hand-written types from their required fields", () => {
    expect(getDefaultPayloadForType("image.regions", 1)).toEqual({
      pages: [{ index: 0, width: 1000, height: 1000 }],
      regions: [],
    });
    expect(getDefaultPayloadForType("json.data", 1)).toEqual({});
  });

  it("falls back to an empty object", () => {
    expect(getDefaultPayloadForType("json.raw", 1)).toEqual({});
  });
});

describe("json.data editor", () => {
  it("uses the raw JSON editor with an empty object starter", () => {
    expect(getArtifactEditor("json.data", 1)).toBe(JSON_EDITOR);
    expect(getDefaultPayloadForType("json.data", 1)).toEqual({});
  });
});

describe("authorableArtifactTypes", () => {
  it("keeps only catalog entries marked authorable", () => {
    expect(
      authorableArtifactTypes([
        {
          key: { id: "scalar.text", schema_version: 1 },
          title: "Text",
          authorable: true,
        },
        {
          key: { id: "file.tiff", schema_version: 1 },
          title: "TIFF",
          authorable: false,
        },
      ]).map((spec) => spec.key.id),
    ).toEqual(["scalar.text"]);
  });
});

describe("typesFromDisabledPacks", () => {
  const port = (id: string) => ({
    artifact_type: { id, schema_version: 1 },
  });
  it("hides a type only switched-off Packs use (tour #36)", () => {
    const hidden = typesFromDisabledPacks({
      packs: [
        { slug: "core", subscribed: false, always_on: true },
        { slug: "maps", subscribed: false, always_on: false },
        { slug: "ocr", subscribed: true, always_on: false },
      ],
      nodes: [
        { pack_slugs: ["core"], inputs: [port("scalar.text")], outputs: [] },
        { pack_slugs: ["maps"], inputs: [], outputs: [port("geo.vector")] },
        { pack_slugs: ["maps"], inputs: [port("table.rows")], outputs: [] },
        { pack_slugs: ["ocr"], inputs: [], outputs: [port("table.rows")] },
        { pack_slugs: [], inputs: [port("json.raw")], outputs: [] },
      ],
    });
    expect([...hidden]).toEqual(["geo.vector@1"]);
  });
});
