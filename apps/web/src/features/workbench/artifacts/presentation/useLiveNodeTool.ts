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
  type ArtifactOutputValue,
  type ArtifactRef,
  type ArtifactRefSequence,
  type CallNodeToolArgument,
  type CallNodeToolRequest,
  type GraphDefinition,
  type GraphConversion,
  type NodeRegistry,
} from "@/lib/api";
import { callNodeTool, callGraphTool } from "@/lib/api/runs";
import { ApiError } from "@/lib/api/client";

import type { ToolSecretStatuses } from "./types";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import {
  MIN_POLYGON_VERTICES,
  type EditableTextRegion,
  type PixelPoint,
} from "../editors/tiff-text-regions/types";
import type { GeoMapCandidatePin } from "../geo-map/edit-overlay";
import {
  matchingGraphNodesForSelection,
  matchingProjectToolsForSelection,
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

/**
 * Lookup pins for `GeoMapPreview`'s `grafy-edit-overlay`, read from a
 * `geo.place_candidates@1` payload: `{source, candidates: [{id, label, lon,
 * lat, distance_km}]}`. Every field is named by the type, so nothing here
 * guesses which column holds a coordinate or a name. A candidate missing its
 * id, label, or a placeable point is skipped, and anything that is not that
 * shape gives no pins.
 */
export function parsePlaceCandidatesPayload(
  payload: unknown,
): GeoMapCandidatePin[] {
  if (!isRecord(payload) || !Array.isArray(payload.candidates)) return [];
  const source = typeof payload.source === "string" ? payload.source : "";
  const pins: GeoMapCandidatePin[] = [];
  for (const candidate of payload.candidates) {
    if (!isRecord(candidate)) continue;
    const { id, label, lon, lat, distance_km: distance } = candidate;
    if (typeof id !== "string" || typeof label !== "string") continue;
    if (typeof lon !== "number" || lon < -180 || lon > 180) continue;
    if (typeof lat !== "number" || lat < -90 || lat > 90) continue;
    pins.push({
      id,
      label,
      source,
      lon,
      lat,
      distanceKm: typeof distance === "number" ? distance : null,
    });
  }
  return pins;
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

export function abortLike(failure: unknown): boolean {
  return (
    typeof failure === "object" &&
    failure !== null &&
    (failure as { name?: unknown }).name === "AbortError"
  );
}

/**
 * The 422 codes whose message says why the call itself could not finish (a
 * source's request limit, a missing key, a bad setting). Every other 422 is the
 * saved node refusing the selection.
 */
const CALL_FAILURE_CODES: ReadonlySet<string> = new Set([
  "tool_call_failed",
  "invalid_config_override",
  "nothing_to_compute",
]);

export function failureMessage(failure: unknown): string {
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
    const detail = failure.detail.trim();
    if (failure.status === 422) {
      if (detail && failure.code && CALL_FAILURE_CODES.has(failure.code)) {
        return detail;
      }
      return "This selection does not fit what the saved node asks for.";
    }
    if (detail) return detail;
    return `The tool call failed (HTTP ${failure.status}).`;
  }
  if (failure instanceof Error && failure.message.trim()) {
    return failure.message;
  }
  return "The tool call did not answer.";
}

/**
 * The code a failed call carried, for telling a source's request limit from a
 * failure about this record. An HTTP 429 with no code of its own answers `429`.
 */
export function failureCode(failure: unknown): string | null {
  if (!(failure instanceof ApiError)) return null;
  if (failure.code) return failure.code;
  return failure.status === 429 ? "429" : null;
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  const aborted = new Error("The tool call was cancelled.");
  aborted.name = "AbortError";
  throw aborted;
}

export interface CallMatchedToolInput {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly graphId: string;
  readonly tool: MatchedGraphTool;
  readonly signal: AbortSignal;
}

/**
 * Inline arguments share server-side identities across visits to a record.
 * Throw an AbortError after cancellation so a caller
 * that moved on never reads an answer that is no longer about it.
 */
export async function callMatchedTool({
  workspaceId,
  projectId,
  graphId,
  tool,
  signal,
}: CallMatchedToolInput): Promise<LiveToolResult> {
  const args: CallNodeToolArgument[] = [];
  for (const arg of tool.binding.artifactArgs) {
    args.push({
      to_port: arg.toPort,
      value: arg.ref,
      conversion_path: conversionPath(arg.conversionPath),
    });
  }
  for (const ephemeral of tool.binding.ephemeralArtifacts) {
    args.push({
      to_port: ephemeral.toPort,
      inline: {
        artifact_type: ephemeral.artifactType,
        schema_version: ephemeral.schemaVersion,
        payload: ephemeral.payload,
      },
      conversion_path: conversionPath(ephemeral.conversionPath),
    });
  }
  throwIfAborted(signal);
  const targetGraphId = tool.graphId ?? graphId;
  const body: CallNodeToolRequest = {
    arguments: args,
    call_path: [],
    config_overrides: { ...tool.binding.configOverrides },
  };
  const response =
    tool.nodeId == null
      ? await callGraphTool(
          workspaceId,
          projectId,
          targetGraphId,
          { arguments: args },
          signal,
        )
      : await callNodeTool(
          workspaceId,
          projectId,
          targetGraphId,
          tool.nodeId,
          body,
          signal,
        );
  throwIfAborted(signal);
  return {
    tool,
    fingerprint: response.fingerprint,
    outputs: response.outputs,
    primaryRef: extractPrimaryArtifactRef(
      response.outputs,
      tool.binding.primaryOutputPort,
    ),
  };
}

export interface UseLiveNodeToolInput {
  readonly projectGraphs?: readonly GraphDefinition[];
  readonly secretStatusesByGraph?: ToolSecretStatuses;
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
 * Node and Graph calls record no Run and leave the Graph unchanged. The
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
    projectGraphs,
    secretStatusesByGraph,
    nodes,
    edges,
    registry,
    canStartRun,
    scopeKey: selectionScope,
    onResult,
  } = input;

  const tools = React.useMemo(() => {
    if (!selection || !registry || !projectId || !graphId) return EMPTY_TOOLS;
    if (selection.kind === "geo-query")
      return matchingProjectToolsForSelection(
        selection,
        { graphId, nodes, edges, secretStatusesByGraph },
        projectGraphs,
        registry,
      );
    return matchingGraphNodesForSelection(selection, nodes, edges, registry);
  }, [
    edges,
    graphId,
    nodes,
    projectId,
    registry,
    selection,
    projectGraphs,
    secretStatusesByGraph,
  ]);

  const scopeKey =
    selection?.kind === "geo-query"
      ? JSON.stringify([
          selectionScope,
          selection,
          tools.map((tool) => [tool.toolKey, tool.configRevision]),
        ])
      : selection?.kind === "tiff-window"
        ? JSON.stringify([
            selectionScope,
            selection,
            tools.map((tool) => [
              tool.nodeId,
              tool.operatorId,
              nodes.find((n) => n.id === tool.nodeId)?.data.config,
              tool.configRevision,
            ]),
          ])
        : selectionScope;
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
      if (!canStartRun || !projectId || !graphId || tool.disabledReason) return;
      if (
        selection?.kind === "tiff-window" &&
        !tools.some(
          (current) =>
            !current.disabledReason &&
            current.nodeId === tool.nodeId &&
            JSON.stringify(current.binding) === JSON.stringify(tool.binding),
        )
      )
        return;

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

      try {
        const result = await callMatchedTool({
          workspaceId,
          projectId,
          graphId,
          tool,
          signal: controller.signal,
        });
        if (stale()) return;
        if (activeRef.current === controller) activeRef.current = null;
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
    [
      canStartRun,
      graphId,
      projectId,
      scopeKey,
      settle,
      workspaceId,
      selection?.kind,
      tools,
    ],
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
