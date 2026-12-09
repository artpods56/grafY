/**
 * Running a matched graph node on the current pane selection, and reading back
 * what it produced.
 *
 * `selection-tools.ts` decides *what* a selection can run; this module is the
 * one that asks the API to run it. Everything that turns a stored output into
 * something a pane can draw is a pure function here, so a preview is testable
 * without a renderer and a pane can reuse the parse it needs.
 *
 * The hook owns one live call at a time. A second run, a cancel, or the pane
 * moving to another page or record ends the previous call, and whatever that
 * call answers afterwards is dropped rather than shown: a TIFF page 2 window's
 * detection must never paint over page 3.
 */
"use client";

import * as React from "react";

import {
  callNodeTool,
  createArtifact,
  createdArtifactToRef,
  type ArtifactOutputValue,
  type ArtifactRef,
  type ArtifactRefSequence,
  type CallNodeToolArgument,
  type CallNodeToolRequest,
  type GraphConversion,
  type NodeRegistry,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import {
  MIN_POLYGON_VERTICES,
  type EditableTextRegion,
  type PixelPoint,
} from "../editors/tiff-text-regions/types";
import type { GeoMapCandidatePin } from "../geo-map/edit-overlay";
import {
  matchingGraphNodesForSelection,
  type ArtifactConversionStep,
  type LiveToolResult,
  type MatchedGraphTool,
  type PaneSelection,
} from "./selection-tools";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSequence(value: ArtifactOutputValue): value is ArtifactRefSequence {
  return Array.isArray((value as ArtifactRefSequence).item_refs);
}

function isArtifactRef(value: unknown): value is ArtifactRef {
  return isRecord(value) && typeof value.artifact_id === "string";
}

/**
 * The output the pane treats as this call's result: the primary port, or the
 * first port when the node declared no primary at all. A sequence answers with
 * its first item, which is what a single-card preview can show. Another port's
 * artifact is never a stand-in for a primary port that did not answer.
 */
export function extractPrimaryArtifactRef(
  outputs: Readonly<Record<string, ArtifactOutputValue>>,
  primaryOutputPort: string,
): ArtifactRef | null {
  const value = primaryOutputPort
    ? outputs[primaryOutputPort]
    : Object.values(outputs)[0];
  if (!value) return null;
  if (isSequence(value)) {
    const [first] = value.item_refs;
    return isArtifactRef(first) ? first : null;
  }
  return isArtifactRef(value) ? value : null;
}

/** Region keys the region parsers take over; the rest is kept verbatim. */
const REGION_READING_KEYS = new Set(["polygon", "reading"]);
const REGION_TEXT_KEYS = new Set(["polygon", "text", "score"]);
const READING_KEYS = new Set(["text", "confidence"]);

function restKeys(
  source: Readonly<Record<string, unknown>>,
  keep: ReadonlySet<string>,
): Record<string, unknown> {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!keep.has(key)) rest[key] = value;
  }
  return rest;
}

/**
 * A page-pixel corner. The editor refuses a negative coordinate, so a region
 * carrying one is dropped here rather than handed on as something to draw.
 */
function pixelPoint(value: unknown): PixelPoint | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [x, y] = value;
  if (typeof x !== "number" || typeof y !== "number") return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < 0 || y < 0) return null;
  return [x, y];
}

function confidenceOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function regionsOf(payload: unknown): Record<string, unknown>[] | null {
  if (!isRecord(payload) || !Array.isArray(payload.regions)) return null;
  const regions: Record<string, unknown>[] = [];
  for (const entry of payload.regions) {
    if (isRecord(entry)) regions.push(entry);
  }
  return regions;
}

/**
 * The `regions` of an `ocr.tiff_text_regions@1` detection, or of the
 * `ocr.tiff_recognized_text@1` artifact a recognizer wrote over it.
 *
 * A region with no polygon of at least three page-pixel corners cannot be
 * drawn, so it is left out. Keys this reader has no control for come back in
 * `extra` and `readingExtra` so a save writes them out untouched.
 */
export function parseDetectedRegionsPayload(
  payload: unknown,
): EditableTextRegion[] {
  const regions = regionsOf(payload);
  if (!regions) return [];
  const parsed: EditableTextRegion[] = [];
  for (const region of regions) {
    const raw = region.polygon;
    if (!Array.isArray(raw)) continue;
    const polygon: PixelPoint[] = [];
    let broken = false;
    for (const vertex of raw) {
      const point = pixelPoint(vertex);
      if (!point) {
        broken = true;
        break;
      }
      polygon.push(point);
    }
    if (broken || polygon.length < MIN_POLYGON_VERTICES) continue;

    if ("reading" in region) {
      const reading = isRecord(region.reading) ? region.reading : null;
      const text = typeof reading?.text === "string" ? reading.text : null;
      const carried = reading ? restKeys(reading, READING_KEYS) : {};
      parsed.push({
        polygon,
        reading:
          text === null
            ? null
            : { text, confidence: confidenceOf(reading?.confidence) },
        readingField: "reading",
        extra: restKeys(region, REGION_READING_KEYS),
        readingExtra: carried,
      });
      continue;
    }
    const text = typeof region.text === "string" ? region.text : null;
    parsed.push({
      polygon,
      reading:
        text === null ? null : { text, confidence: confidenceOf(region.score) },
      readingField: "text",
      extra: restKeys(region, REGION_TEXT_KEYS),
      readingExtra: {},
    });
  }
  return parsed;
}

/** The words one recognized region carries, from `reading.text` or `text`. */
function regionReadingText(region: Record<string, unknown>): string | null {
  const reading = region.reading;
  if (isRecord(reading) && typeof reading.text === "string") {
    return reading.text;
  }
  if (typeof region.text === "string") return region.text;
  return null;
}

/**
 * The readings of an `ocr.tiff_recognized_text@1` artifact, lined up with the
 * regions the call was pointed at.
 *
 * The recognizer answers with only the regions it was given, in the order they
 * were sent, so `targetIndices` is where each answer belongs in the whole
 * page's region list. The result feeds `apply_recognized_readings` directly.
 * A region that came back with no words is skipped, leaving its old text.
 */
export function parseRecognizedReadingsPayload(
  payload: unknown,
  targetIndices: readonly number[],
): { readonly index: number; readonly text: string }[] {
  const regions = regionsOf(payload);
  if (!regions) return [];
  const readings: { readonly index: number; readonly text: string }[] = [];
  const count = Math.min(regions.length, targetIndices.length);
  for (let position = 0; position < count; position += 1) {
    const region = regions[position];
    const index = targetIndices[position];
    if (
      !region ||
      index === undefined ||
      !Number.isInteger(index) ||
      index < 0
    ) {
      continue;
    }
    const text = regionReadingText(region);
    if (text === null || text === "") continue;
    readings.push({ index, text });
  }
  return readings;
}

const LONGITUDE_COLUMNS = ["lon", "longitude", "lng", "long", "x"];
const LATITUDE_COLUMNS = ["lat", "latitude", "y"];
const LABEL_COLUMNS = [
  "name",
  "toponym",
  "label",
  "title",
  "place",
  "name_local",
];
const ID_COLUMNS = ["geoname_id", "candidate_id", "id"];
const DISTANCE_COLUMNS = ["distance_km", "distance"];

function normalizedKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/** Index of the first column whose id or title `names` lists, else -1. */
function findColumn(
  columns: readonly Record<string, unknown>[],
  names: readonly string[],
): number {
  for (const name of names) {
    for (let position = 0; position < columns.length; position += 1) {
      const column = columns[position];
      if (!column) continue;
      const id = column.id;
      const title = column.title;
      if (typeof id === "string" && normalizedKey(id) === name) return position;
      if (typeof title === "string" && normalizedKey(title) === name) {
        return position;
      }
    }
  }
  return -1;
}

function columnKey(
  columns: readonly Record<string, unknown>[],
  position: number,
): string | null {
  const column = columns[position];
  const id = column?.id;
  return typeof id === "string" ? id : null;
}

/** A coordinate the map can place: a number, or a numeric string from a cell. */
function coordinateOf(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function placeable(lon: number, lat: number): boolean {
  return lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}

function cellText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function pinIdentity(
  row: Readonly<Record<string, unknown>>,
  idKey: string | null,
  sourceLabel: string,
  ordinal: number,
): string {
  const named = idKey ? cellText(row[idKey]) : null;
  return named ?? `${sourceLabel}-${ordinal}`;
}

/** A `table.data@1` lookup result: coordinate columns turned into pins. */
function candidatesFromTable(
  payload: Record<string, unknown>,
  sourceLabel: string,
): GeoMapCandidatePin[] {
  if (!Array.isArray(payload.rows)) return [];
  const columns = (
    Array.isArray(payload.columns) ? payload.columns : []
  ).filter((column): column is Record<string, unknown> => isRecord(column));
  const lonKey = columnKey(columns, findColumn(columns, LONGITUDE_COLUMNS));
  const latKey = columnKey(columns, findColumn(columns, LATITUDE_COLUMNS));
  if (!lonKey || !latKey) return [];
  const labelKey = columnKey(columns, findColumn(columns, LABEL_COLUMNS));
  const idKey = columnKey(columns, findColumn(columns, ID_COLUMNS));
  const distanceKey = columnKey(columns, findColumn(columns, DISTANCE_COLUMNS));

  const pins: GeoMapCandidatePin[] = [];
  for (let ordinal = 0; ordinal < payload.rows.length; ordinal += 1) {
    const row = payload.rows[ordinal];
    if (!isRecord(row)) continue;
    const lon = coordinateOf(row[lonKey]);
    const lat = coordinateOf(row[latKey]);
    if (lon === null || lat === null || !placeable(lon, lat)) continue;
    const position = `${lon.toFixed(4)}, ${lat.toFixed(4)}`;
    const label = (labelKey ? cellText(row[labelKey]) : null) ?? position;
    const distance = distanceKey ? coordinateOf(row[distanceKey]) : null;
    pins.push({
      id: pinIdentity(row, idKey, sourceLabel, ordinal + 1),
      label,
      source: sourceLabel,
      lon,
      lat,
      distanceKm: distance,
    });
  }
  return pins;
}

const POINT_LABEL_KEYS = [
  "name",
  "toponym",
  "label",
  "title",
  "display_name",
  "candidateId",
];

function featureLabel(
  properties: Record<string, unknown>,
  index: number,
): string {
  for (const key of POINT_LABEL_KEYS) {
    const text = cellText(properties[key]);
    if (text) return text;
  }
  return `Candidate ${index + 1}`;
}

/** A `geo.feature_collection@1`: every `Point` feature becomes a pin. */
function candidatesFromFeatures(
  payload: Record<string, unknown>,
  sourceLabel: string,
): GeoMapCandidatePin[] {
  if (!Array.isArray(payload.features)) return [];
  const pins: GeoMapCandidatePin[] = [];
  for (let index = 0; index < payload.features.length; index += 1) {
    const feature = payload.features[index];
    if (!isRecord(feature)) continue;
    const geometry = feature.geometry;
    if (!isRecord(geometry) || geometry.type !== "Point") continue;
    const coordinates = geometry.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) continue;
    const lon = coordinateOf(coordinates[0]);
    const lat = coordinateOf(coordinates[1]);
    if (lon === null || lat === null || !placeable(lon, lat)) continue;
    const properties = isRecord(feature.properties) ? feature.properties : {};
    const id =
      cellText(feature.id) ??
      cellText(properties.candidateId) ??
      `${sourceLabel}-${index + 1}`;
    pins.push({
      id,
      label: featureLabel(properties, index),
      source: sourceLabel,
      lon,
      lat,
      distanceKm: coordinateOf(properties.distance_km),
    });
  }
  return pins;
}

/**
 * Temporary lookup pins for `GeoMapPreview`'s `grafy-edit-overlay`, from either
 * shape a geo lookup answers with: a `table.data@1` grid whose coordinate
 * columns are found by name, or a `geo.feature_collection@1` of points.
 *
 * `sourceLabel` names the artifact the pins came from, so two lookups on one
 * map stay tellable apart. A row or feature with no placeable point is skipped.
 */
export function parseLiveGeoCandidatesPayload(
  payload: unknown,
  sourceLabel: string,
): GeoMapCandidatePin[] {
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.features)) {
    return candidatesFromFeatures(payload, sourceLabel);
  }
  return candidatesFromTable(payload, sourceLabel);
}

/** Everything the pane sees about this scope's live calls. */
interface LiveToolSession {
  /** The scope this session belongs to; anything else is a stale preview. */
  readonly scopeKey: string | undefined;
  /** The request whose answer this session is waiting for. */
  readonly requestId: number;
  readonly runningTool: MatchedGraphTool | null;
  readonly lastTool: MatchedGraphTool | null;
  readonly result: LiveToolResult | null;
  readonly error: string | null;
}

function idleSession(scopeKey: string | undefined): LiveToolSession {
  return {
    scopeKey,
    requestId: 0,
    runningTool: null,
    lastTool: null,
    result: null,
    error: null,
  };
}

const EMPTY_TOOLS: readonly MatchedGraphTool[] = [];

function conversionPath(
  steps: readonly ArtifactConversionStep[] | undefined,
): readonly GraphConversion[] {
  if (!steps) return [];
  return steps.map((step) => ({ id: step.id, version: step.version }));
}

function abortLike(failure: unknown): boolean {
  return (
    typeof failure === "object" &&
    failure !== null &&
    (failure as { name?: unknown }).name === "AbortError"
  );
}

function failureMessage(failure: unknown): string {
  if (failure instanceof ApiError) {
    if (failure.status === 401 || failure.status === 403) {
      return "You cannot run this tool here.";
    }
    if (failure.status === 404) {
      return "The node or graph this tool ran on is no longer there.";
    }
    if (failure.status === 409) {
      return "The graph moved. Select again and run it once more.";
    }
    if (failure.status === 422) {
      return "This selection does not fit what the saved node asks for.";
    }
    const detail = failure.detail.trim();
    if (detail) return detail;
    return `The tool call failed (HTTP ${failure.status}).`;
  }
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message;
  }
  return "The tool call did not answer.";
}

export interface UseLiveNodeToolInput {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly selection: PaneSelection | null;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly registry: NodeRegistry | null;
  readonly canStartRun: boolean;
  /** Changing this key (e.g. artifactId + page or active record key) aborts in-flight calls and clears stale previews. */
  readonly scopeKey?: string;
  readonly onResult?: (result: LiveToolResult) => void;
}

export interface UseLiveNodeToolResult {
  readonly tools: readonly MatchedGraphTool[];
  readonly runningTool: MatchedGraphTool | null;
  readonly lastTool: MatchedGraphTool | null;
  readonly result: LiveToolResult | null;
  readonly error: string | null;
  readonly run: (tool: MatchedGraphTool) => Promise<void>;
  readonly retry: () => Promise<void>;
  readonly cancel: () => void;
  readonly dismiss: () => void;
}

/**
 * The matched tools for a pane selection, and one live call at a time.
 *
 * A call is `POST …/nodes/{id}/call`: no Run, nothing stored on the graph. The
 * hook holds the answer for the pane to preview, and drops it the moment it
 * stops being about what the pane is looking at.
 */
export function useLiveNodeTool(
  input: UseLiveNodeToolInput,
): UseLiveNodeToolResult {
  const {
    workspaceId,
    projectId,
    graphId,
    selection,
    nodes,
    edges,
    registry,
    canStartRun,
    scopeKey,
    onResult,
  } = input;

  const tools = React.useMemo(() => {
    if (!selection || !registry || !projectId || !graphId) return EMPTY_TOOLS;
    return matchingGraphNodesForSelection(selection, nodes, edges, registry);
  }, [edges, graphId, nodes, projectId, registry, selection]);

  const [session, setSession] = React.useState<LiveToolSession>(() =>
    idleSession(scopeKey),
  );

  // The pane moved to another page, record, or artifact. Nothing a previous
  // scope was owed may still read as this one's result, so the session starts
  // over during this render rather than one frame later.
  if (session.scopeKey !== scopeKey) {
    setSession(idleSession(scopeKey));
  }

  const requestIdRef = React.useRef(0);
  const activeRef = React.useRef<AbortController | null>(null);
  const onResultRef = React.useRef(onResult);

  React.useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  // Leaving the scope, or unmounting, ends the call it was owed. The bumped
  // request id is what makes a response that arrives afterwards belong to
  // nobody: the session already answers for the new scope.
  React.useEffect(() => {
    return () => {
      const active = activeRef.current;
      if (active) {
        active.abort();
        activeRef.current = null;
      }
      requestIdRef.current += 1;
    };
  }, [scopeKey]);

  /** Writes an answer, but only while this request is still the one owed. */
  const settle = React.useCallback(
    (
      requestId: number,
      next: (current: LiveToolSession) => LiveToolSession,
    ) => {
      setSession((current) =>
        current.requestId === requestId ? next(current) : current,
      );
    },
    [],
  );

  const run = React.useCallback(
    async (tool: MatchedGraphTool) => {
      if (!canStartRun || !projectId || !graphId) return;

      const previous = activeRef.current;
      if (previous) previous.abort();
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      const controller = new AbortController();
      activeRef.current = controller;
      const stale = (): boolean =>
        controller.signal.aborted || requestIdRef.current !== requestId;

      setSession({
        scopeKey,
        requestId,
        runningTool: tool,
        lastTool: tool,
        result: null,
        error: null,
      });

      const args: CallNodeToolArgument[] = [];
      for (const arg of tool.binding.artifactArgs) {
        args.push({
          to_port: arg.toPort,
          value: arg.ref,
          conversion_path: conversionPath(arg.conversionPath),
        });
      }

      try {
        for (const ephemeral of tool.binding.ephemeralArtifacts) {
          const created = await createArtifact(
            workspaceId,
            {
              artifact_type: ephemeral.artifactType,
              schema_version: ephemeral.schemaVersion,
              payload: ephemeral.payload,
            },
            controller.signal,
          );
          // The artifact exists either way; only the pane's patience ended.
          if (stale()) return;
          args.push({
            to_port: ephemeral.toPort,
            value: createdArtifactToRef(created),
            conversion_path: conversionPath(ephemeral.conversionPath),
          });
        }

        const body: CallNodeToolRequest = {
          arguments: args,
          call_path: [],
          config_overrides: { ...tool.binding.configOverrides },
        };
        const response = await callNodeTool(
          workspaceId,
          projectId,
          graphId,
          tool.nodeId,
          body,
          controller.signal,
        );
        if (stale()) return;
        if (activeRef.current === controller) activeRef.current = null;

        const result: LiveToolResult = {
          tool,
          fingerprint: response.fingerprint,
          outputs: response.outputs,
          primaryRef: extractPrimaryArtifactRef(
            response.outputs,
            tool.binding.primaryOutputPort,
          ),
        };
        settle(requestId, (current) => ({
          ...current,
          runningTool: null,
          result,
          error: null,
        }));
        onResultRef.current?.(result);
      } catch (failure: unknown) {
        // A cancel, a newer run, or a scope change owns the pane now; whatever
        // this call threw is not news to it.
        if (stale() || abortLike(failure)) return;
        if (activeRef.current === controller) activeRef.current = null;
        settle(requestId, (current) => ({
          ...current,
          runningTool: null,
          error: failureMessage(failure),
        }));
      }
    },
    [canStartRun, graphId, projectId, scopeKey, settle, workspaceId],
  );

  const lastTool = session.lastTool;
  const retry = React.useCallback(async () => {
    if (lastTool) await run(lastTool);
  }, [lastTool, run]);

  const cancel = React.useCallback(() => {
    const active = activeRef.current;
    if (active) {
      active.abort();
      activeRef.current = null;
    }
    const requestId = requestIdRef.current;
    requestIdRef.current = requestId + 1;
    setSession((current) =>
      current.requestId === requestId
        ? { ...current, requestId: requestId + 1, runningTool: null }
        : current,
    );
  }, []);

  const dismiss = React.useCallback(() => {
    setSession((current) => ({ ...current, result: null, error: null }));
  }, []);

  return {
    tools,
    runningTool: session.runningTool,
    lastTool: session.lastTool,
    result: session.result,
    error: session.error,
    run,
    retry,
    cancel,
    dismiss,
  };
}
