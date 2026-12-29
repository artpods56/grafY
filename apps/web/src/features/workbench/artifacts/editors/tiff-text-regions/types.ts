/**
 * The `ocr.tiff_text_regions@1` payload, in the shape the editor works with.
 *
 * The wire shape is fixed by two Pydantic models, both of them `extra="forbid"`:
 * `TiffTextRegions` in `plugins/map_toponyms/.../text_regions.py` and `TextRegion`
 * in `libs/core/.../contracts/ocr.py`. A region of the *recognized* artifact
 * (`ocr.tiff_recognized_text@1`, `tiff_recognition.py`) is a `TextRegion` plus a
 * nullable `reading` of `{text, confidence, model}`, which is why a transcription
 * lives in one of two places and this module remembers which one it found.
 * Both models also carry an optional `raster` ref — the `image.virtual_raster@1`
 * a `Preprocess image` step produced — alongside `source`; it is parsed and
 * written back like `source`, and stays absent for artifacts stored before it.
 *
 * Nothing here is allowed to lose data it does not understand. An editor writes a
 * new version over a durable, digest-addressed artifact, so a field the editor has
 * no control for must still come back out of the serializer untouched — that is
 * what `extra`, `sourceExtra`, `windowExtra` and `readingExtra` are for, and why
 * they hold `unknown` rather than a copy of every key the contract happens to have
 * today.
 */

import type { TiffWindow } from "../../tiff-window";

export type PixelPoint = readonly [number, number];

/** A region's transcription, whichever wire key carried it. */
export type RegionReading = {
  readonly text: string;
  /** The recognizer's self-report, 0…1; null when nothing scored this text. */
  readonly confidence: number | null;
};

/** Where a region's transcription is written back: `text`/`score`, or `reading`. */
export type RegionReadingField = "text" | "reading";

export type EditableTextRegion = {
  /** Full-resolution page pixels. Closed implicitly, as the contract has it. */
  readonly polygon: readonly PixelPoint[];
  /** Optional ordered polyline tracing the text spine for curved ribbons. */
  readonly centerline?: readonly PixelPoint[] | null;
  /** Null when the region carries no transcription at all. */
  readonly reading: RegionReading | null;
  readonly readingField: RegionReadingField;
  /** Region keys outside the editor's reach (`text`/`score` when a `reading` won), verbatim. */
  readonly extra: Readonly<Record<string, unknown>>;
  /** Keys inside `reading` outside the editor's reach — `model` above all, verbatim. */
  readonly readingExtra: Readonly<Record<string, unknown>>;
};

/** `Ref[TiffFile]` or `Ref[VirtualRaster]`: a scan reference. Only its identity is modelled. */
export type TiffSourceReference = {
  readonly artifact_id: string;
  readonly artifact_type: string;
  readonly schema_version: number;
};

export type TiffTextRegionsPayload = {
  readonly source: TiffSourceReference;
  readonly sourceExtra: Readonly<Record<string, unknown>>;
  /**
   * The preprocessed raster (`image.virtual_raster@1`) the regions were
   * detected on, when the producer ran on one. `undefined` when the stored
   * payload has no `raster` key at all (artifacts written before it existed),
   * `null` when it carries an explicit null.
   */
  readonly raster: TiffSourceReference | null | undefined;
  /** Region keys of `raster` outside the editor's reach, verbatim. */
  readonly rasterExtra: Readonly<Record<string, unknown>>;
  readonly window: TiffWindow;
  readonly windowExtra: Readonly<Record<string, unknown>>;
  readonly regions: readonly EditableTextRegion[];
  /** Payload keys this schema version does not declare, verbatim. */
  readonly extra: Readonly<Record<string, unknown>>;
};

export type ParseTiffTextRegionsResult =
  | { readonly ok: true; readonly payload: TiffTextRegionsPayload }
  | { readonly ok: false; readonly reason: string };

/** A polygon is a closed area; the contract refuses fewer than this. */
export const MIN_POLYGON_VERTICES = 3;

const READING_KEYS = new Set(["text", "confidence"]);
/**
 * Which region keys the editor takes over. A region whose transcription is a
 * `reading` keeps its own `text` and `score` — they belong to the detector, and a
 * person editing the recognizer's words has no business overwriting them.
 */
const REGION_READING_KEYS = new Set(["polygon", "reading", "centerline"]);
const REGION_TEXT_KEYS = new Set(["polygon", "text", "score", "centerline"]);
const SOURCE_MODELLED_KEYS = new Set([
  "artifact_id",
  "artifact_type",
  "schema_version",
]);
const WINDOW_MODELLED_KEYS = new Set(["page", "col", "row", "width", "height"]);
const PAYLOAD_MODELLED_KEYS = new Set(["source", "window", "regions"]);

/** The default identity of a `raster` ref whose wire value omits its own. */
const VIRTUAL_RASTER_TYPE = "image.virtual_raster";

/**
 * Read the optional `raster` ref. `undefined` means the key is absent (or not
 * a ref), so it is left in `extra` verbatim and a save writes it back untouched;
 * a readable ref is modelled with its extra keys in `rasterExtra`.
 */
function parseRasterRef(value: unknown): {
  raster: TiffSourceReference | null | undefined;
  rasterExtra: Record<string, unknown>;
  modelled: boolean;
} {
  if (value === undefined)
    return { raster: undefined, rasterExtra: {}, modelled: false };
  if (value === null) return { raster: null, rasterExtra: {}, modelled: true };
  const ref = record(value);
  if (!ref || typeof ref.artifact_id !== "string" || !ref.artifact_id) {
    return { raster: undefined, rasterExtra: {}, modelled: false };
  }
  return {
    raster: {
      artifact_id: ref.artifact_id,
      artifact_type:
        typeof ref.artifact_type === "string"
          ? ref.artifact_type
          : VIRTUAL_RASTER_TYPE,
      schema_version:
        typeof ref.schema_version === "number" ? ref.schema_version : 1,
    },
    rasterExtra: restKeys(ref, SOURCE_MODELLED_KEYS),
    modelled: true,
  };
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/** Every key of `source` except the ones `keep` names. */
function restKeys(
  source: Readonly<Record<string, unknown>>,
  keep: ReadonlySet<string>,
): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (keep.has(key)) continue;
    rest[key] = value;
  }
  return rest;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

function parsePoint(value: unknown): PixelPoint | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [x, y] = value;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    y < 0
  ) {
    return null;
  }
  return [x, y];
}

function parseReading(value: unknown): RegionReading | null {
  const reading = record(value);
  if (!reading || typeof reading.text !== "string") return null;
  return { text: reading.text, confidence: finiteOrNull(reading.confidence) };
}

export function parseCenterline(
  value: unknown,
): readonly PixelPoint[] | undefined {
  if (!Array.isArray(value) || value.length < 2 || value.length > 512)
    return undefined;
  const points: PixelPoint[] = [];
  for (const item of value) {
    const point = parsePoint(item);
    if (!point) return undefined;
    points.push(point);
  }
  return points;
}

export function parseRegion(value: unknown): EditableTextRegion | null {
  const region = record(value);
  if (!region || !Array.isArray(region.polygon)) return null;
  const polygon: PixelPoint[] = [];
  for (const vertex of region.polygon) {
    const point = parsePoint(vertex);
    if (!point) return null;
    polygon.push(point);
  }
  if (polygon.length < MIN_POLYGON_VERTICES) return null;

  const centerline = parseCenterline(region.centerline);
  const extra = restKeys(
    region,
    "reading" in region ? REGION_READING_KEYS : REGION_TEXT_KEYS,
  );
  const centerlinePart = centerline ? { centerline } : {};
  // A `reading` key at all means a recognizer spoke for this region, so its text
  // is the transcription a person reads and `text`/`score` stay in `extra`.
  if ("reading" in region) {
    const reading = parseReading(region.reading);
    const source = record(region.reading);
    return {
      polygon,
      ...centerlinePart,
      reading,
      readingField: "reading",
      extra,
      readingExtra: source ? restKeys(source, READING_KEYS) : {},
    };
  }
  const text = typeof region.text === "string" ? region.text : null;
  const confidence = finiteOrNull(region.score);
  // MapText scores the outline even when there is no transcription to score.
  if (text === null && confidence !== null) extra.score = confidence;
  return {
    polygon,
    ...centerlinePart,
    reading: text === null ? null : { text, confidence },
    readingField: "text",
    extra,
    readingExtra: {},
  };
}

/** Read a stored artifact payload into the editor's model, or say why it cannot. */
export function parseTiffTextRegionsPayload(
  raw: unknown,
): ParseTiffTextRegionsResult {
  const payload = record(raw);
  if (!payload) {
    return {
      ok: false,
      reason: "This artifact is not a set of TIFF text regions.",
    };
  }
  const source = record(payload.source);
  if (
    !source ||
    typeof source.artifact_id !== "string" ||
    !source.artifact_id
  ) {
    return {
      ok: false,
      reason:
        "These text regions name no source scan, so they cannot be edited.",
    };
  }
  const window = record(payload.window);
  if (!window || !Array.isArray(payload.regions)) {
    return {
      ok: false,
      reason:
        "These text regions are missing their page window or region list.",
    };
  }
  const page = nonNegativeInteger(window.page);
  const col = nonNegativeInteger(window.col);
  const row = nonNegativeInteger(window.row);
  const width = nonNegativeInteger(window.width);
  const height = nonNegativeInteger(window.height);
  if (page === null || col === null || row === null || width === null) {
    return {
      ok: false,
      reason: "These text regions describe an invalid page window.",
    };
  }
  if (height === null || height <= 0) {
    return {
      ok: false,
      reason: "These text regions describe an empty page window.",
    };
  }

  const regions: EditableTextRegion[] = [];
  for (const [index, value] of payload.regions.entries()) {
    const region = parseRegion(value);
    if (!region) {
      return {
        ok: false,
        reason: `Region ${index + 1} has no polygon this editor can draw.`,
      };
    }
    regions.push(region);
  }

  const schemaVersion =
    typeof source.schema_version === "number" ? source.schema_version : 1;
  const artifactType =
    typeof source.artifact_type === "string"
      ? source.artifact_type
      : "file.tiff";

  const parsedRaster = parseRasterRef(payload.raster);
  const modelledKeys = parsedRaster.modelled
    ? new Set([...PAYLOAD_MODELLED_KEYS, "raster"])
    : PAYLOAD_MODELLED_KEYS;

  return {
    ok: true,
    payload: {
      source: {
        artifact_id: source.artifact_id,
        artifact_type: artifactType,
        schema_version: schemaVersion,
      },
      sourceExtra: restKeys(source, SOURCE_MODELLED_KEYS),
      raster: parsedRaster.raster,
      rasterExtra: parsedRaster.rasterExtra,
      window: { page, col, row, width, height },
      windowExtra: restKeys(window, WINDOW_MODELLED_KEYS),
      regions,
      extra: restKeys(payload, modelledKeys),
    },
  };
}

/**
 * A region the editor drew.
 *
 * The caller supplies the wire shape even when the page has no existing regions.
 */
export function newEditableRegion(
  polygon: readonly PixelPoint[],
  readingField: RegionReadingField,
): EditableTextRegion {
  return {
    polygon,
    reading: null,
    readingField,
    extra: {},
    readingExtra: {},
  };
}

function serializeRegion(region: EditableTextRegion): Record<string, unknown> {
  const serialized: Record<string, unknown> = { ...region.extra };
  delete serialized.centerline;
  serialized.polygon = region.polygon.map(([x, y]) => [x, y] as PixelPoint);
  if (region.centerline && region.centerline.length >= 2) {
    serialized.centerline = region.centerline.map(
      ([x, y]) => [x, y] as PixelPoint,
    );
  }
  if (region.readingField === "reading") {
    // `model` names the recognizer the contract says wrote these words. One that
    // came with the region is kept exactly as it came — a correction of the words
    // is not a correction of who read them — and words with no recognizer behind
    // them at all are named as the editor's own.
    serialized.reading =
      region.reading === null
        ? null
        : {
            model: "manual",
            ...region.readingExtra,
            text: region.reading.text,
            confidence: region.reading.confidence,
          };
    return serialized;
  }
  serialized.text = region.reading?.text ?? null;
  serialized.score = region.reading?.confidence ?? region.extra.score ?? null;
  return serialized;
}

/** Compare only changed regions. Every editor action preserves the source and window. */
export function sameTiffRegions(
  previous: readonly EditableTextRegion[],
  next: readonly EditableTextRegion[],
): boolean {
  return (
    previous === next ||
    (previous.length === next.length &&
      next.every((region, index) => {
        const old = previous[index];
        return (
          region === old ||
          (old !== undefined &&
            JSON.stringify(serializeRegion(region)) ===
              JSON.stringify(serializeRegion(old)))
        );
      }))
  );
}

/** Anything the editor was built around a state for, or the payload on its own. */
export type SerializableTiffTextRegions =
  TiffTextRegionsPayload | { readonly payload: TiffTextRegionsPayload };

function payloadFrom(
  state: SerializableTiffTextRegions,
): TiffTextRegionsPayload {
  if ("payload" in state) return state.payload;
  return state;
}

/**
 * Write the editor's model back to the artifact payload.
 *
 * Accepts the payload or a whole editor state so a call site cannot pick the wrong
 * one by hand. `source`, `raster` and `window` are written from what parse kept,
 * so a save moves only the regions — an absent `raster` key stays absent.
 */
export function serializeTiffTextRegionsPayload(
  state: SerializableTiffTextRegions,
): Record<string, unknown> {
  const payload = payloadFrom(state);
  const serialized: Record<string, unknown> = { ...payload.extra };
  serialized.source = {
    ...payload.sourceExtra,
    artifact_id: payload.source.artifact_id,
    artifact_type: payload.source.artifact_type,
    schema_version: payload.source.schema_version,
  };
  if (payload.raster !== undefined) {
    serialized.raster =
      payload.raster === null
        ? null
        : {
            ...payload.rasterExtra,
            artifact_id: payload.raster.artifact_id,
            artifact_type: payload.raster.artifact_type,
            schema_version: payload.raster.schema_version,
          };
  }
  serialized.window = {
    ...payload.windowExtra,
    page: payload.window.page,
    col: payload.window.col,
    row: payload.window.row,
    width: payload.window.width,
    height: payload.window.height,
  };
  serialized.regions = payload.regions.map(serializeRegion);
  return serialized;
}

/** The text a region shows in the list and the inspector; blank when it has none. */
export function regionText(region: EditableTextRegion): string {
  return region.reading?.text ?? "";
}
