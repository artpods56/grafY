import type { ArtifactRef, ArtifactTypeKey } from "@/lib/api";

/**
 * Add map layer (§3.2), pure: the dialog's tabs, per-tab file state, the
 * GeoPackage layer list, the WMS/WFS service forms, and the map target.
 * Zero React, zero DOM: the component renders from this state and dispatches
 * actions into the reducer.
 */

export type GisLayerTab = "geojson" | "gpkg" | "raster" | "wms" | "wfs";

export type GisFileTab = "geojson" | "gpkg" | "raster";

export interface GpkgLayerOption {
  readonly name: string;
  readonly title: string;
  readonly geometryType: string;
  readonly featureCount: number | null;
  readonly crs: string | null;
  readonly readable: boolean;
}

export type FileState =
  | { readonly phase: "empty" }
  | { readonly phase: "uploading"; readonly name: string }
  | { readonly phase: "failed"; readonly message: string }
  | {
      readonly phase: "ready";
      readonly ref: ArtifactRef;
      readonly name: string;
    };

export type LayersState =
  | { readonly phase: "idle" }
  | { readonly phase: "loading"; readonly artifactId: string }
  | {
      readonly phase: "failed";
      readonly artifactId: string;
      readonly message: string;
      readonly manualName: string;
    }
  | {
      readonly phase: "ready";
      readonly artifactId: string;
      readonly layers: readonly GpkgLayerOption[];
      readonly selected: string | null;
    };

export type MapTarget =
  | { readonly kind: "none" }
  | { readonly kind: "new" }
  | { readonly kind: "existing"; readonly nodeId: string };

export interface WmsFormState {
  readonly url: string;
  readonly layer: string;
  readonly west: string;
  readonly south: string;
  readonly east: string;
  readonly north: string;
  readonly attribution: string;
  readonly version: string;
  readonly format: string;
  readonly styleName: string;
  readonly showAdvanced: boolean;
}

export interface WfsFormState {
  readonly url: string;
  readonly typeName: string;
  readonly west: string;
  readonly south: string;
  readonly east: string;
  readonly north: string;
  readonly maxFeatures: string;
  readonly showAdvanced: boolean;
}

/** The WMS and WFS choices the backend accepts, the default one first. */
export const WMS_VERSIONS = ["1.3.0", "1.1.1"] as const;
export const WMS_FORMATS = ["image/png", "image/jpeg"] as const;
export const WFS_MAX_FEATURES = 10_000;

/** A service field (or bounds group) a person has typed in or left. */
export type ServiceFieldKey =
  | "wms.url"
  | "wms.layer"
  | "wms.attribution"
  | "wms.bounds"
  | "wfs.url"
  | "wfs.typeName"
  | "wfs.bounds";

export interface GisLayerState {
  readonly tab: GisLayerTab;
  /** One file state per file tab, so switching tabs loses nothing. */
  readonly files: Readonly<Record<GisFileTab, FileState>>;
  readonly layers: LayersState;
  readonly wms: WmsFormState;
  readonly wfs: WfsFormState;
  /** Per-tab title override; empty means "use the default". */
  readonly titles: Readonly<Record<GisLayerTab, string>>;
  readonly mapTarget: MapTarget;
  readonly submitError: string | null;
  /** Service fields that may show their error; the rest stay quiet. */
  readonly touched: ReadonlySet<ServiceFieldKey>;
}

export type GisLayerAction =
  | { readonly type: "tab"; readonly tab: GisLayerTab }
  | {
      readonly type: "file-upload-start";
      readonly tab: GisFileTab;
      readonly name: string;
    }
  | {
      readonly type: "file-upload-success";
      readonly tab: GisFileTab;
      readonly ref: ArtifactRef;
      readonly name: string;
    }
  | {
      readonly type: "file-upload-failed";
      readonly tab: GisFileTab;
      readonly message: string;
    }
  | { readonly type: "file-cleared"; readonly tab: GisFileTab }
  | { readonly type: "layers-loading"; readonly artifactId: string }
  | {
      readonly type: "layers-loaded";
      readonly artifactId: string;
      readonly layers: readonly GpkgLayerOption[];
    }
  | {
      readonly type: "layers-failed";
      readonly artifactId: string;
      readonly message: string;
    }
  | { readonly type: "layer-selected"; readonly name: string | null }
  | { readonly type: "layer-manual-name"; readonly name: string }
  | {
      readonly type: "wms-field";
      readonly field: keyof Omit<WmsFormState, "showAdvanced">;
      readonly value: string;
    }
  | { readonly type: "wms-toggle-advanced" }
  | {
      readonly type: "wfs-field";
      readonly field: keyof Omit<WfsFormState, "showAdvanced">;
      readonly value: string;
    }
  | { readonly type: "wfs-toggle-advanced" }
  | { readonly type: "service-field-left"; readonly field: ServiceFieldKey }
  | {
      readonly type: "title";
      readonly tab: GisLayerTab;
      readonly value: string;
    }
  | { readonly type: "map-target"; readonly target: MapTarget }
  | { readonly type: "submit-error"; readonly message: string | null }
  | {
      readonly type: "reset";
      readonly tab: GisLayerTab;
      readonly mapTarget: MapTarget;
    };

const EMPTY_FILE: FileState = { phase: "empty" };

const EMPTY_WMS: WmsFormState = {
  url: "",
  layer: "",
  west: "",
  south: "",
  east: "",
  north: "",
  attribution: "",
  version: "",
  format: "",
  styleName: "",
  showAdvanced: false,
};

const EMPTY_WFS: WfsFormState = {
  url: "",
  typeName: "",
  west: "",
  south: "",
  east: "",
  north: "",
  maxFeatures: "",
  showAdvanced: false,
};

export function initialGisLayerState(): GisLayerState {
  return {
    tab: "geojson",
    files: { geojson: EMPTY_FILE, gpkg: EMPTY_FILE, raster: EMPTY_FILE },
    layers: { phase: "idle" },
    wms: EMPTY_WMS,
    wfs: EMPTY_WFS,
    titles: { geojson: "", gpkg: "", raster: "", wms: "", wfs: "" },
    mapTarget: { kind: "new" },
    submitError: null,
    touched: new Set(),
  };
}

function withTouched(
  touched: ReadonlySet<ServiceFieldKey>,
  field: ServiceFieldKey,
): ReadonlySet<ServiceFieldKey> {
  if (touched.has(field)) return touched;
  return new Set([...touched, field]);
}

/** The artifact id of the gpkg tab's ready file, when it has one. */
function gpkgReadyArtifactId(state: GisLayerState): string | null {
  const file = state.files.gpkg;
  return file.phase === "ready" ? file.ref.artifact_id : null;
}

export function gisLayerReducer(
  state: GisLayerState,
  action: GisLayerAction,
): GisLayerState {
  switch (action.type) {
    case "reset":
      return {
        ...initialGisLayerState(),
        tab: action.tab,
        mapTarget: action.mapTarget,
      };
    case "tab":
      return { ...state, tab: action.tab, submitError: null };
    case "file-upload-start":
      return {
        ...state,
        files: {
          ...state.files,
          [action.tab]: { phase: "uploading", name: action.name },
        },
        submitError: null,
      };
    case "file-upload-success": {
      // A new gpkg file invalidates any layer list the previous file loaded.
      const layers =
        action.tab === "gpkg"
          ? ({ phase: "idle" } as LayersState)
          : state.layers;
      return {
        ...state,
        files: {
          ...state.files,
          [action.tab]: {
            phase: "ready",
            ref: action.ref,
            name: action.name,
          },
        },
        layers,
        submitError: null,
      };
    }
    case "file-upload-failed":
      return {
        ...state,
        files: {
          ...state.files,
          [action.tab]: { phase: "failed", message: action.message },
        },
      };
    case "file-cleared": {
      const layers =
        action.tab === "gpkg"
          ? ({ phase: "idle" } as LayersState)
          : state.layers;
      return {
        ...state,
        files: { ...state.files, [action.tab]: EMPTY_FILE },
        layers,
      };
    }
    case "layers-loading":
      return {
        ...state,
        layers: { phase: "loading", artifactId: action.artifactId },
      };
    case "layers-loaded": {
      // Drop a stale response: the gpkg file changed since the request left.
      if (action.artifactId !== gpkgReadyArtifactId(state)) return state;
      const readable = action.layers.filter((layer) => layer.readable);
      const selected =
        readable.length === 1 ? (readable[0]?.name ?? null) : null;
      return {
        ...state,
        layers: {
          phase: "ready",
          artifactId: action.artifactId,
          layers: action.layers,
          selected,
        },
      };
    }
    case "layers-failed": {
      if (action.artifactId !== gpkgReadyArtifactId(state)) return state;
      return {
        ...state,
        layers: {
          phase: "failed",
          artifactId: action.artifactId,
          message: action.message,
          manualName: "",
        },
      };
    }
    case "layer-selected": {
      if (state.layers.phase !== "ready") return state;
      return {
        ...state,
        layers: { ...state.layers, selected: action.name },
      };
    }
    case "layer-manual-name": {
      if (state.layers.phase !== "failed") return state;
      return {
        ...state,
        layers: { ...state.layers, manualName: action.name },
      };
    }
    case "wms-field": {
      let touched = state.touched;
      if (
        action.field === "url" ||
        action.field === "layer" ||
        action.field === "attribution"
      ) {
        touched = withTouched(touched, `wms.${action.field}`);
      }
      return {
        ...state,
        wms: { ...state.wms, [action.field]: action.value },
        touched,
        submitError: null,
      };
    }
    case "wms-toggle-advanced":
      return {
        ...state,
        wms: { ...state.wms, showAdvanced: !state.wms.showAdvanced },
      };
    case "wfs-field": {
      let touched = state.touched;
      if (action.field === "url" || action.field === "typeName") {
        touched = withTouched(touched, `wfs.${action.field}`);
      }
      return {
        ...state,
        wfs: { ...state.wfs, [action.field]: action.value },
        touched,
        submitError: null,
      };
    }
    case "wfs-toggle-advanced":
      return {
        ...state,
        wfs: { ...state.wfs, showAdvanced: !state.wfs.showAdvanced },
      };
    case "service-field-left":
      return { ...state, touched: withTouched(state.touched, action.field) };
    case "title":
      return {
        ...state,
        titles: { ...state.titles, [action.tab]: action.value },
      };
    case "map-target":
      return { ...state, mapTarget: action.target };
    case "submit-error":
      return { ...state, submitError: action.message };
  }
}

/** The file name without its last extension: "parcel.gpkg" → "parcel". */
export function fileStem(filename: string): string {
  const base = filename.split("/").pop() ?? filename;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/** The title the layer node takes: the override, else the file stem or layer name. */
export function resolvedGisLayerTitle(state: GisLayerState): string {
  const override = state.titles[state.tab].trim();
  if (override) return override;
  switch (state.tab) {
    case "geojson":
    case "raster": {
      const file = state.files[state.tab];
      return file.phase === "ready" ? fileStem(file.name) : "";
    }
    case "gpkg": {
      const layers = state.layers;
      if (layers.phase === "ready" && layers.selected) {
        const layer = layers.layers.find(
          (candidate) => candidate.name === layers.selected,
        );
        if (layer) return layer.title || layer.name;
      }
      if (layers.phase === "failed") {
        return layers.manualName.trim();
      }
      const file = state.files.gpkg;
      return file.phase === "ready" ? fileStem(file.name) : "";
    }
    case "wms":
      return state.wms.layer.trim();
    case "wfs":
      return state.wfs.typeName.trim();
  }
}

/** Whether the dialog holds anything a person entered. */
export function isGisLayerDirty(state: GisLayerState): boolean {
  for (const tab of ["geojson", "gpkg", "raster"] as const) {
    if (state.files[tab].phase !== "empty") return true;
  }
  if (state.layers.phase !== "idle") return true;
  const { wms, wfs } = state;
  if (
    wms.url ||
    wms.layer ||
    wms.west ||
    wms.south ||
    wms.east ||
    wms.north ||
    wms.attribution ||
    wms.version ||
    wms.format ||
    wms.styleName
  )
    return true;
  if (
    wfs.url ||
    wfs.typeName ||
    wfs.west ||
    wfs.south ||
    wfs.east ||
    wfs.north ||
    wfs.maxFeatures
  )
    return true;
  return Object.values(state.titles).some((title) => title.trim() !== "");
}

export type ServiceUrlProblem = "invalid" | "query" | "local";

/** Loopback and unspecified hosts, which the server refuses to dial. */
function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    /^127(\.\d+){3}$/.test(host) ||
    host === "0.0.0.0" ||
    host === "[::1]"
  );
}

/** Why the server would refuse this WMS or WFS address, or null. */
export function serviceUrlProblem(value: string): ServiceUrlProblem | null {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "invalid";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "invalid";
  if (url.username || url.password) return "invalid";
  // The raw text too: a bare trailing "?" or "#" parses to an empty part.
  if (trimmed.includes("?") || trimmed.includes("#")) return "query";
  if (isLocalHost(url.hostname)) return "local";
  return null;
}

function parseBound(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export type BoundsProblem = "incomplete" | "order";

interface BoundsForm {
  readonly west: string;
  readonly south: string;
  readonly east: string;
  readonly north: string;
}

/** Why these four fields are not a box, or null. All four must be numbers. */
export function boundsProblem(form: BoundsForm): BoundsProblem | null {
  const west = parseBound(form.west);
  const south = parseBound(form.south);
  const east = parseBound(form.east);
  const north = parseBound(form.north);
  if (west === null || south === null || east === null || north === null) {
    return "incomplete";
  }
  const ordered =
    west < east &&
    south < north &&
    west >= -180 &&
    east <= 180 &&
    south >= -90 &&
    north <= 90;
  return ordered ? null : "order";
}

export interface WmsValidation {
  readonly url: boolean;
  readonly layer: boolean;
  readonly bounds: boolean;
  readonly attribution: boolean;
}

export function validateWms(wms: WmsFormState): WmsValidation {
  return {
    url: serviceUrlProblem(wms.url) === null,
    layer: wms.layer.trim() !== "",
    bounds: boundsProblem(wms) === null,
    attribution: wms.attribution.trim() !== "",
  };
}

export interface WfsValidation {
  readonly url: boolean;
  readonly typeName: boolean;
  readonly bounds: boolean;
  readonly maxFeatures: boolean;
}

export function validateWfs(wfs: WfsFormState): WfsValidation {
  // Bounds are optional, but any text in them means they were meant.
  const boundsEntered = [wfs.west, wfs.south, wfs.east, wfs.north].some(
    (value) => value.trim() !== "",
  );
  const maxRaw = wfs.maxFeatures.trim();
  const maxFeatures =
    maxRaw === "" ||
    (/^\d+$/.test(maxRaw) &&
      Number(maxRaw) >= 1 &&
      Number(maxRaw) <= WFS_MAX_FEATURES);
  return {
    url: serviceUrlProblem(wfs.url) === null,
    typeName: wfs.typeName.trim() !== "",
    bounds: !boundsEntered || boundsProblem(wfs) === null,
    maxFeatures,
  };
}

/** Whether the current tab's form is filled well enough to submit. */
export function canSubmitGisLayer(state: GisLayerState): boolean {
  switch (state.tab) {
    case "geojson":
    case "raster":
      return state.files[state.tab].phase === "ready";
    case "gpkg": {
      if (state.files.gpkg.phase !== "ready") return false;
      if (state.layers.phase === "ready") {
        return state.layers.selected !== null;
      }
      if (state.layers.phase === "failed") {
        return state.layers.manualName.trim() !== "";
      }
      return false;
    }
    case "wms": {
      const v = validateWms(state.wms);
      return v.url && v.layer && v.bounds && v.attribution;
    }
    case "wfs": {
      const v = validateWfs(state.wfs);
      return v.url && v.typeName && v.bounds && v.maxFeatures;
    }
  }
}

/**
 * The map target the dialog opens with: the selected compose node, else the
 * only compose node in the graph, else a new map.
 */
export function defaultMapTarget(
  composeNodeIds: readonly string[],
  selectedComposeNodeId: string | null,
): MapTarget {
  if (selectedComposeNodeId && composeNodeIds.includes(selectedComposeNodeId)) {
    return { kind: "existing", nodeId: selectedComposeNodeId };
  }
  if (composeNodeIds.length === 1 && composeNodeIds[0]) {
    return { kind: "existing", nodeId: composeNodeIds[0] };
  }
  return { kind: "new" };
}

/** Whether a file tab can use this artifact. */
export function isAcceptedForTab(ref: ArtifactRef, tab: GisFileTab): boolean {
  return acceptedArtifactTypesForTab(tab).some(
    (key) =>
      key.id === ref.artifact_type && key.schema_version === ref.schema_version,
  );
}

/** The artifact types the Library picker accepts for a file tab. */
export function acceptedArtifactTypesForTab(
  tab: GisFileTab,
): readonly ArtifactTypeKey[] {
  switch (tab) {
    case "geojson":
      return [
        { id: "file.geojson", schema_version: 1 },
        { id: "geo.feature_collection", schema_version: 1 },
      ];
    case "gpkg":
      return [{ id: "file.gpkg", schema_version: 1 }];
    case "raster":
      return [
        { id: "file.tiff", schema_version: 1 },
        { id: "image.virtual_raster", schema_version: 1 },
      ];
  }
}
