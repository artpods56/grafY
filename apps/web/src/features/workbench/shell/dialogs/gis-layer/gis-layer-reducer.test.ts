import { describe, expect, it } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import {
  acceptedArtifactTypesForTab,
  canSubmitGisLayer,
  defaultMapTarget,
  fileStem,
  gisLayerReducer,
  initialGisLayerState,
  isGisLayerDirty,
  resolvedGisLayerTitle,
  serviceUrlProblem,
  validateWfs,
  validateWms,
  type GpkgLayerOption,
  type GisLayerState,
} from "./gis-layer-reducer";

function ref(id: string, type = "file.geojson"): ArtifactRef {
  return { artifact_id: id, artifact_type: type, schema_version: 1 };
}

function layer(overrides: Partial<GpkgLayerOption> = {}): GpkgLayerOption {
  return {
    name: "parcels",
    title: "Parcels",
    geometryType: "POLYGON",
    featureCount: 42,
    crs: "EPSG:2180",
    readable: true,
    ...overrides,
  };
}

function withGpkgReady(
  state: GisLayerState,
  artifactId = "art-1",
): GisLayerState {
  return gisLayerReducer(state, {
    type: "file-upload-success",
    tab: "gpkg",
    ref: ref(artifactId, "file.gpkg"),
    name: "parcels.gpkg",
  });
}

describe("gisLayerReducer", () => {
  it("preserves file state per tab when switching", () => {
    let state = initialGisLayerState();
    state = gisLayerReducer(state, {
      type: "file-upload-success",
      tab: "geojson",
      ref: ref("art-geo"),
      name: "roads.geojson",
    });
    state = gisLayerReducer(state, { type: "tab", tab: "gpkg" });
    state = gisLayerReducer(state, {
      type: "file-upload-success",
      tab: "gpkg",
      ref: ref("art-gpkg", "file.gpkg"),
      name: "parcels.gpkg",
    });
    state = gisLayerReducer(state, { type: "tab", tab: "geojson" });
    expect(state.files.geojson).toMatchObject({ phase: "ready" });
    expect(state.files.gpkg).toMatchObject({ phase: "ready" });
    expect(state.files.raster).toMatchObject({ phase: "empty" });
  });

  it("drops stale LAYERS_LOADED when the artifactId no longer matches", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-loading",
      artifactId: "art-1",
    });
    // The file changed underneath; the response for art-1 is now stale.
    state = gisLayerReducer(state, {
      type: "file-upload-success",
      tab: "gpkg",
      ref: ref("art-2", "file.gpkg"),
      name: "other.gpkg",
    });
    const before = state;
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [layer()],
    });
    expect(state).toBe(before);
    expect(state.layers.phase).toBe("idle");
  });

  it("drops stale LAYERS_FAILED when the artifactId no longer matches", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "file-upload-success",
      tab: "gpkg",
      ref: ref("art-2", "file.gpkg"),
      name: "other.gpkg",
    });
    const before = state;
    state = gisLayerReducer(state, {
      type: "layers-failed",
      artifactId: "art-1",
      message: "boom",
    });
    expect(state).toBe(before);
  });

  it("auto-selects a sole readable layer", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [layer({ name: "only", title: "Only layer" })],
    });
    expect(state.layers).toMatchObject({
      phase: "ready",
      selected: "only",
    });
  });

  it("does not auto-select when several layers are readable", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [layer({ name: "a" }), layer({ name: "b" })],
    });
    expect(state.layers).toMatchObject({ phase: "ready", selected: null });
  });

  it("auto-selects the one readable layer, never the unreadable one", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [
        layer({ name: "bad", readable: false, crs: null }),
        layer({ name: "good", readable: true }),
      ],
    });
    // Exactly one readable layer: it is selected, the unreadable one is not.
    expect(state.layers).toMatchObject({ phase: "ready", selected: "good" });
  });

  it("does not auto-select when no layer is readable", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [layer({ name: "bad", readable: false, crs: null })],
    });
    expect(state.layers).toMatchObject({ phase: "ready", selected: null });
  });

  it("keeps manual fallback name on layer load failure", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-failed",
      artifactId: "art-1",
      message: "Could not read layers",
    });
    expect(state.layers).toMatchObject({
      phase: "failed",
      message: "Could not read layers",
      manualName: "",
    });
    state = gisLayerReducer(state, {
      type: "layer-manual-name",
      name: "my_layer",
    });
    expect(state.layers).toMatchObject({
      phase: "failed",
      manualName: "my_layer",
    });
  });

  it("clears layers when the gpkg file is cleared", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [layer()],
    });
    state = gisLayerReducer(state, { type: "file-cleared", tab: "gpkg" });
    expect(state.layers.phase).toBe("idle");
    expect(state.files.gpkg.phase).toBe("empty");
  });
});

describe("isGisLayerDirty", () => {
  it("is false for a fresh state", () => {
    expect(isGisLayerDirty(initialGisLayerState())).toBe(false);
  });

  it("is true during an upload", () => {
    const state = gisLayerReducer(initialGisLayerState(), {
      type: "file-upload-start",
      tab: "geojson",
      name: "roads.geojson",
    });
    expect(isGisLayerDirty(state)).toBe(true);
  });

  it("is true when a file is ready", () => {
    const state = gisLayerReducer(initialGisLayerState(), {
      type: "file-upload-success",
      tab: "raster",
      ref: ref("art-r", "file.tiff"),
      name: "ortho.tiff",
    });
    expect(isGisLayerDirty(state)).toBe(true);
  });

  it("is true when WMS fields are filled", () => {
    const state = gisLayerReducer(initialGisLayerState(), {
      type: "wms-field",
      field: "url",
      value: "https://example.com/wms",
    });
    expect(isGisLayerDirty(state)).toBe(true);
  });

  it("is true when a title override is set", () => {
    const state = gisLayerReducer(initialGisLayerState(), {
      type: "title",
      tab: "wms",
      value: "My layer",
    });
    expect(isGisLayerDirty(state)).toBe(true);
  });

  it("is false when only whitespace titles are set", () => {
    const state = gisLayerReducer(initialGisLayerState(), {
      type: "title",
      tab: "wms",
      value: "   ",
    });
    expect(isGisLayerDirty(state)).toBe(false);
  });
});

describe("canSubmitGisLayer", () => {
  it("requires a ready file for geojson", () => {
    expect(canSubmitGisLayer(initialGisLayerState())).toBe(false);
    const state = gisLayerReducer(initialGisLayerState(), {
      type: "file-upload-success",
      tab: "geojson",
      ref: ref("art-1"),
      name: "roads.geojson",
    });
    expect(canSubmitGisLayer(state)).toBe(true);
  });

  it("requires a selected layer for gpkg when layers loaded", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, { type: "tab", tab: "gpkg" });
    expect(canSubmitGisLayer(state)).toBe(false);
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [layer({ name: "only" })],
    });
    expect(canSubmitGisLayer(state)).toBe(true);
  });

  it("accepts a manual layer name when layer loading failed", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, {
      type: "layers-failed",
      artifactId: "art-1",
      message: "boom",
    });
    expect(canSubmitGisLayer(state)).toBe(false);
    state = gisLayerReducer(state, {
      type: "layer-manual-name",
      name: "parcels",
    });
    // Still on the geojson tab; switch to gpkg.
    state = gisLayerReducer(state, { type: "tab", tab: "gpkg" });
    expect(canSubmitGisLayer(state)).toBe(true);
  });

  it("validates WMS before submit", () => {
    let state = gisLayerReducer(initialGisLayerState(), {
      type: "tab",
      tab: "wms",
    });
    expect(canSubmitGisLayer(state)).toBe(false);
    const fields: [keyof Omit<GisLayerState["wms"], "showAdvanced">, string][] =
      [
        ["url", "https://example.com/wms"],
        ["layer", "parcels"],
        ["west", "14"],
        ["south", "49"],
        ["east", "15"],
        ["north", "50"],
        ["attribution", "GUGiK"],
      ];
    for (const [field, value] of fields) {
      state = gisLayerReducer(state, { type: "wms-field", field, value });
    }
    expect(canSubmitGisLayer(state)).toBe(true);
  });

  it("validates WFS before submit", () => {
    let state = gisLayerReducer(initialGisLayerState(), {
      type: "tab",
      tab: "wfs",
    });
    expect(canSubmitGisLayer(state)).toBe(false);
    state = gisLayerReducer(state, {
      type: "wfs-field",
      field: "url",
      value: "https://example.com/wfs",
    });
    state = gisLayerReducer(state, {
      type: "wfs-field",
      field: "typeName",
      value: "parcels",
    });
    expect(canSubmitGisLayer(state)).toBe(true);
  });

  it("blocks submit while the title override exceeds 1024 characters (N5)", () => {
    let state = gisLayerReducer(initialGisLayerState(), {
      type: "tab",
      tab: "wfs",
    });
    state = gisLayerReducer(state, {
      type: "wfs-field",
      field: "url",
      value: "https://example.com/wfs",
    });
    state = gisLayerReducer(state, {
      type: "wfs-field",
      field: "typeName",
      value: "parcels",
    });
    expect(canSubmitGisLayer(state)).toBe(true);
    state = gisLayerReducer(state, {
      type: "title",
      tab: "wfs",
      value: "a".repeat(1025),
    });
    expect(canSubmitGisLayer(state)).toBe(false);
    state = gisLayerReducer(state, {
      type: "title",
      tab: "wfs",
      value: "a".repeat(1024),
    });
    expect(canSubmitGisLayer(state)).toBe(true);
  });

  it("blocks submit while the WMS style name exceeds 1024 characters (N5)", () => {
    let state = gisLayerReducer(initialGisLayerState(), {
      type: "tab",
      tab: "wms",
    });
    const fields: [keyof Omit<GisLayerState["wms"], "showAdvanced">, string][] =
      [
        ["url", "https://example.com/wms"],
        ["layer", "parcels"],
        ["west", "14"],
        ["south", "49"],
        ["east", "15"],
        ["north", "50"],
        ["attribution", "GUGiK"],
      ];
    for (const [field, value] of fields) {
      state = gisLayerReducer(state, { type: "wms-field", field, value });
    }
    expect(canSubmitGisLayer(state)).toBe(true);
    state = gisLayerReducer(state, {
      type: "wms-field",
      field: "styleName",
      value: "a".repeat(1025),
    });
    expect(canSubmitGisLayer(state)).toBe(false);
    state = gisLayerReducer(state, {
      type: "wms-field",
      field: "styleName",
      value: "a".repeat(1024),
    });
    expect(canSubmitGisLayer(state)).toBe(true);
  });

  it("blocks submit while a service field exceeds its limit (N5)", () => {
    let state = gisLayerReducer(initialGisLayerState(), {
      type: "tab",
      tab: "wms",
    });
    const fields: [keyof Omit<GisLayerState["wms"], "showAdvanced">, string][] =
      [
        ["url", "https://example.com/wms"],
        ["layer", "parcels"],
        ["west", "14"],
        ["south", "49"],
        ["east", "15"],
        ["north", "50"],
        ["attribution", "GUGiK"],
      ];
    for (const [field, value] of fields) {
      state = gisLayerReducer(state, { type: "wms-field", field, value });
    }
    expect(canSubmitGisLayer(state)).toBe(true);
    state = gisLayerReducer(state, {
      type: "wms-field",
      field: "attribution",
      value: "a".repeat(4097),
    });
    expect(canSubmitGisLayer(state)).toBe(false);
  });
});

describe("resolvedGisLayerTitle", () => {
  it("defaults to the file stem for geojson", () => {
    const state = gisLayerReducer(initialGisLayerState(), {
      type: "file-upload-success",
      tab: "geojson",
      ref: ref("art-1"),
      name: "roads.geojson",
    });
    expect(resolvedGisLayerTitle(state)).toBe("roads");
  });

  it("prefers the title override", () => {
    let state = gisLayerReducer(initialGisLayerState(), {
      type: "file-upload-success",
      tab: "geojson",
      ref: ref("art-1"),
      name: "roads.geojson",
    });
    state = gisLayerReducer(state, {
      type: "title",
      tab: "geojson",
      value: "My roads",
    });
    expect(resolvedGisLayerTitle(state)).toBe("My roads");
  });

  it("defaults to the selected gpkg layer title", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, { type: "tab", tab: "gpkg" });
    state = gisLayerReducer(state, {
      type: "layers-loaded",
      artifactId: "art-1",
      layers: [layer({ name: "parcels", title: "Cadastral parcels" })],
    });
    expect(resolvedGisLayerTitle(state)).toBe("Cadastral parcels");
  });

  it("falls back to the manual name when layer loading failed", () => {
    let state = withGpkgReady(initialGisLayerState(), "art-1");
    state = gisLayerReducer(state, { type: "tab", tab: "gpkg" });
    state = gisLayerReducer(state, {
      type: "layers-failed",
      artifactId: "art-1",
      message: "boom",
    });
    state = gisLayerReducer(state, {
      type: "layer-manual-name",
      name: "parcels",
    });
    expect(resolvedGisLayerTitle(state)).toBe("parcels");
  });

  it("defaults to the WMS layer name", () => {
    let state = gisLayerReducer(initialGisLayerState(), {
      type: "tab",
      tab: "wms",
    });
    state = gisLayerReducer(state, {
      type: "wms-field",
      field: "layer",
      value: "parcels",
    });
    expect(resolvedGisLayerTitle(state)).toBe("parcels");
  });
});

describe("fileStem", () => {
  it("strips the last extension", () => {
    expect(fileStem("roads.geojson")).toBe("roads");
    expect(fileStem("parcels.gpkg")).toBe("parcels");
    expect(fileStem("ortho.tiff")).toBe("ortho");
    expect(fileStem("archive.tar.gz")).toBe("archive.tar");
    expect(fileStem("noext")).toBe("noext");
    expect(fileStem("/path/to/file.json")).toBe("file");
  });
});

describe("validateWms", () => {
  const valid = {
    url: "https://example.com/wms",
    layer: "parcels",
    west: "14",
    south: "49",
    east: "15",
    north: "50",
    attribution: "GUGiK",
    version: "",
    format: "",
    styleName: "",
    showAdvanced: false,
  };

  it("accepts a valid form", () => {
    const v = validateWms(valid);
    expect(v.url).toBe(true);
    expect(v.layer).toBe(true);
    expect(v.bounds).toBe(true);
    expect(v.attribution).toBe(true);
  });

  it("rejects a non-http URL", () => {
    expect(validateWms({ ...valid, url: "ftp://example.com" }).url).toBe(false);
    expect(validateWms({ ...valid, url: "not-a-url" }).url).toBe(false);
    expect(validateWms({ ...valid, url: "" }).url).toBe(false);
  });

  it("rejects empty layer and attribution", () => {
    expect(validateWms({ ...valid, layer: "  " }).layer).toBe(false);
    expect(validateWms({ ...valid, attribution: "" }).attribution).toBe(false);
  });

  it("rejects west >= east", () => {
    expect(validateWms({ ...valid, west: "15", east: "14" }).bounds).toBe(
      false,
    );
    expect(validateWms({ ...valid, west: "14", east: "14" }).bounds).toBe(
      false,
    );
  });

  it("rejects south >= north", () => {
    expect(validateWms({ ...valid, south: "50", north: "49" }).bounds).toBe(
      false,
    );
  });

  it("rejects bounds outside [-180,180] / [-90,90]", () => {
    expect(validateWms({ ...valid, west: "-181" }).bounds).toBe(false);
    expect(validateWms({ ...valid, east: "181" }).bounds).toBe(false);
    expect(validateWms({ ...valid, south: "-91" }).bounds).toBe(false);
    expect(validateWms({ ...valid, north: "91" }).bounds).toBe(false);
  });

  it("rejects non-numeric bounds", () => {
    expect(validateWms({ ...valid, west: "abc" }).bounds).toBe(false);
    expect(validateWms({ ...valid, east: "" }).bounds).toBe(false);
  });

  it("enforces the backend max_length on each text field (N5)", () => {
    // title/layer/styleName 1024, attribution 4096, url 2048.
    expect(validateWms({ ...valid, layer: "a".repeat(1024) }).layer).toBe(true);
    expect(validateWms({ ...valid, layer: "a".repeat(1025) }).layer).toBe(
      false,
    );
    expect(
      validateWms({ ...valid, attribution: "a".repeat(4096) }).attribution,
    ).toBe(true);
    expect(
      validateWms({ ...valid, attribution: "a".repeat(4097) }).attribution,
    ).toBe(false);
    expect(
      validateWms({ ...valid, styleName: "a".repeat(1024) }).styleName,
    ).toBe(true);
    expect(
      validateWms({ ...valid, styleName: "a".repeat(1025) }).styleName,
    ).toBe(false);
    // Measured trimmed, the text the submit path sends.
    expect(
      validateWms({ ...valid, layer: `${"a".repeat(1024)}  ` }).layer,
    ).toBe(true);
    const longUrl = `https://example.org/${"a".repeat(2048)}`;
    expect(longUrl.length).toBeGreaterThan(2048);
    expect(validateWms({ ...valid, url: longUrl }).url).toBe(false);
    expect(validateWms({ ...valid, url: "https://example.org/wms" }).url).toBe(
      true,
    );
  });
});

describe("validateWfs", () => {
  const valid = {
    url: "https://example.com/wfs",
    typeName: "parcels",
    west: "",
    south: "",
    east: "",
    north: "",
    maxFeatures: "",
    showAdvanced: false,
  };

  it("accepts a minimal valid form", () => {
    const v = validateWfs(valid);
    expect(v.url).toBe(true);
    expect(v.typeName).toBe(true);
    expect(v.bounds).toBe(true);
    expect(v.maxFeatures).toBe(true);
  });

  it("rejects a non-http URL and empty typeName", () => {
    expect(validateWfs({ ...valid, url: "ftp://x" }).url).toBe(false);
    expect(validateWfs({ ...valid, typeName: " " }).typeName).toBe(false);
  });

  it("accepts empty bounds (optional)", () => {
    expect(validateWfs(valid).bounds).toBe(true);
  });

  it("requires all four bounds when any is filled", () => {
    expect(validateWfs({ ...valid, west: "14" }).bounds).toBe(false);
    expect(
      validateWfs({
        ...valid,
        west: "14",
        south: "49",
        east: "15",
        north: "50",
      }).bounds,
    ).toBe(true);
  });

  it("validates bound ranges when filled", () => {
    expect(
      validateWfs({
        ...valid,
        west: "15",
        south: "49",
        east: "14",
        north: "50",
      }).bounds,
    ).toBe(false);
    expect(
      validateWfs({
        ...valid,
        west: "-200",
        south: "49",
        east: "14",
        north: "50",
      }).bounds,
    ).toBe(false);
  });

  it.each(["18,5", "abc", " 14 "])(
    "treats %j in one bound as entered bounds that block submit",
    (west) => {
      const result = validateWfs({ ...valid, west });

      expect(result.bounds).toBe(false);
    },
  );

  it("rejects four bounds when one has a decimal comma", () => {
    const result = validateWfs({
      ...valid,
      west: "18,5",
      south: "49",
      east: "19",
      north: "50",
    });

    expect(result.bounds).toBe(false);
  });

  it("validates maxFeatures as optional positive integer 1..10000", () => {
    expect(validateWfs({ ...valid, maxFeatures: "" }).maxFeatures).toBe(true);
    expect(validateWfs({ ...valid, maxFeatures: "1" }).maxFeatures).toBe(true);
    expect(validateWfs({ ...valid, maxFeatures: "10000" }).maxFeatures).toBe(
      true,
    );
    expect(validateWfs({ ...valid, maxFeatures: "0" }).maxFeatures).toBe(false);
    expect(validateWfs({ ...valid, maxFeatures: "10001" }).maxFeatures).toBe(
      false,
    );
    expect(validateWfs({ ...valid, maxFeatures: "-5" }).maxFeatures).toBe(
      false,
    );
    expect(validateWfs({ ...valid, maxFeatures: "1.5" }).maxFeatures).toBe(
      false,
    );
    expect(validateWfs({ ...valid, maxFeatures: "abc" }).maxFeatures).toBe(
      false,
    );
  });

  it("enforces the backend max_length on url and typeName (N5)", () => {
    expect(validateWfs({ ...valid, typeName: "a".repeat(1024) }).typeName).toBe(
      true,
    );
    expect(validateWfs({ ...valid, typeName: "a".repeat(1025) }).typeName).toBe(
      false,
    );
    const longUrl = `https://example.org/${"a".repeat(2048)}`;
    expect(validateWfs({ ...valid, url: longUrl }).url).toBe(false);
    expect(validateWfs({ ...valid, url: "https://example.org/wfs" }).url).toBe(
      true,
    );
  });
});

describe("serviceUrlProblem", () => {
  it.each([
    ["https://example.com/wms", null],
    ["http://93.184.216.34:8080/geoserver/wms", null],
    ["ftp://example.com/wms", "invalid"],
    ["https://user:secret@example.com/wms", "invalid"],
    ["https://example.com/wms?service=WMS", "query"],
    ["https://example.com/wms?", "query"],
    ["https://example.com/wms#layers", "query"],
    ["http://localhost/wms", "local"],
    ["http://LOCALHOST./wms", "local"],
    ["http://maps.localhost:8080/wms", "local"],
    ["http://127.0.0.1/wms", "local"],
    ["http://127.1/wms", "local"],
    ["http://[::1]/wms", "local"],
    ["http://0.0.0.0/wms", "local"],
    // Private, CGNAT, link-local, and reserved IPv4 (N5).
    ["http://10.0.0.1/wms", "local"],
    ["http://172.16.0.1/wms", "local"],
    ["http://172.31.255.255/wms", "local"],
    ["http://192.168.1.1/wms", "local"],
    ["http://100.64.0.1/wms", "local"],
    ["http://100.127.255.254/wms", "local"],
    ["http://169.254.169.254/wms", "local"],
    ["http://192.0.0.1/wms", "local"],
    ["http://192.0.2.1/wms", "local"],
    ["http://198.18.0.1/wms", "local"],
    ["http://198.51.100.1/wms", "local"],
    ["http://203.0.113.1/wms", "local"],
    ["http://224.0.0.1/wms", "local"],
    ["http://240.0.0.1/wms", "local"],
    ["http://255.255.255.255/wms", "local"],
    // Decimal, octal, hex, and short literals normalize to a dotted-quad.
    ["http://0/wms", "local"],
    ["http://2130706433/wms", "local"],
    ["http://0x7f.1/wms", "local"],
    ["http://0177.0.0.1/wms", "local"],
    // IPv6: unspecified, unique-local, link-local, multicast (N5).
    ["http://[::]/wms", "local"],
    ["http://[fc00::1]/wms", "local"],
    ["http://[fd12::1]/wms", "local"],
    ["http://[fe80::1]/wms", "local"],
    ["http://[febf::1]/wms", "local"],
    ["http://[ff02::1]/wms", "local"],
    // IPv4-mapped IPv6, in dotted-quad and in hex (N5).
    ["http://[::ffff:127.0.0.1]/wms", "local"],
    ["http://[::ffff:7f00:1]/wms", "local"],
    ["http://[::ffff:10.0.0.1]/wms", "local"],
    ["http://[::ffff:169.254.169.254]/wms", "local"],
    ["http://[::ffff:192.168.1.1]/wms", "local"],
    // Public addresses still pass, including just outside each range.
    ["http://8.8.8.8/wms", null],
    ["http://1.1.1.1/wms", null],
    ["http://11.0.0.1/wms", null],
    ["http://172.32.0.1/wms", null],
    ["http://100.128.0.1/wms", null],
    ["https://wms.example.org/ows", null],
    ["http://[::ffff:8.8.8.8]/wms", null],
    ["http://[::ffff:808:808]/wms", null],
    ["http://[2001:4860:4860::8888]/wms", null],
    ["http://[fec0::1]/wms", null],
  ])("reads %s as %s", (url, expected) => {
    const problem = serviceUrlProblem(url);

    expect(problem).toBe(expected);
  });
});

describe("defaultMapTarget", () => {
  it("prefers the selected compose node", () => {
    expect(defaultMapTarget(["a", "b"], "b")).toEqual({
      kind: "existing",
      nodeId: "b",
    });
  });

  it("falls back to the only compose node", () => {
    expect(defaultMapTarget(["only"], null)).toEqual({
      kind: "existing",
      nodeId: "only",
    });
  });

  it("falls back to a new map when there are several and none selected", () => {
    expect(defaultMapTarget(["a", "b"], null)).toEqual({ kind: "new" });
  });

  it("falls back to a new map when there are none", () => {
    expect(defaultMapTarget([], null)).toEqual({ kind: "new" });
  });

  it("ignores a selected id that is not in the list", () => {
    expect(defaultMapTarget(["a"], "ghost")).toEqual({
      kind: "existing",
      nodeId: "a",
    });
  });
});

describe("acceptedArtifactTypesForTab", () => {
  it("lists the accepted types per file tab", () => {
    expect(acceptedArtifactTypesForTab("geojson")).toEqual([
      { id: "file.geojson", schema_version: 1 },
      { id: "geo.feature_collection", schema_version: 1 },
    ]);
    expect(acceptedArtifactTypesForTab("gpkg")).toEqual([
      { id: "file.gpkg", schema_version: 1 },
    ]);
    expect(acceptedArtifactTypesForTab("raster")).toEqual([
      { id: "file.tiff", schema_version: 1 },
      { id: "image.virtual_raster", schema_version: 1 },
    ]);
  });
});
