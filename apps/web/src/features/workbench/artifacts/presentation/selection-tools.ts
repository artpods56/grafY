/**
 * Which configured nodes can run on a pane selection, and the arguments a
 * live call would hand them.
 *
 * A match is a port artifact type plus the config fields that selection fills.
 * A place lookup is matched by port types alone: the name goes to the node's
 * one `scalar.text` input and the pin to its one `geo.point` input, so no
 * config field has to carry a particular name. The node's title is the menu
 * label. React, the DOM, and fetch stay out of this module: the pane turns a
 * plan into a call.
 */
import type {
  ArtifactConversionSpec,
  ArtifactOutputValue,
  ArtifactRef,
  ArtifactTypeKey,
  NodeRegistry,
  NodeSpec,
  Port,
} from "@/lib/api";

import { shortestConversionPathsToAny } from "../../authoring/connection-routes";
import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
} from "../../authoring/project-graphs";
import {
  isServiceProviderNode,
  portIsService,
  resolvedPortArtifactType,
  type WorkflowArtifactTypeBindings,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { artifactTypeKey } from "../artifact-type-key";
import type { TiffWindow } from "../TiffWindowSelector";

/**
 * One step of a canonical conversion, in the order the call applies it.
 * Same identity the graph stores on an edge: conversion id and version.
 */
export interface ArtifactConversionStep {
  readonly id: string;
  readonly version: number;
}

export type PaneSelection =
  | {
      readonly kind: "tiff-window";
      readonly tiffRef: ArtifactRef;
      readonly window: TiffWindow;
    }
  | {
      readonly kind: "tiff-regions-subset";
      readonly tiffRef: ArtifactRef;
      /** Ephemeral `ocr.tiff_text_regions@1` payload, built just before the call. */
      readonly regionsPayload: Record<string, unknown>;
      readonly regionCount: number;
    }
  | {
      /** A place to look up: its name, and where the record puts it. */
      readonly kind: "geo-query";
      readonly name: string;
      readonly near: { readonly lon: number; readonly lat: number } | null;
    }
  | { readonly kind: "artifact-value"; readonly ref: ArtifactRef };

export interface ToolInvocationPlan {
  readonly artifactArgs: readonly {
    readonly toPort: string;
    readonly ref: ArtifactRef;
    readonly conversionPath?: readonly ArtifactConversionStep[];
  }[];
  readonly ephemeralArtifacts: readonly {
    readonly toPort: string;
    readonly artifactType: string;
    readonly schemaVersion: number;
    readonly payload: Record<string, unknown>;
    readonly conversionPath?: readonly ArtifactConversionStep[];
  }[];
  readonly configOverrides: Readonly<Record<string, unknown>>;
  readonly primaryOutputPort: string;
  readonly primaryOutputTypeKey: string | null;
}

export interface MatchedGraphTool {
  readonly nodeId: string;
  readonly title: string;
  readonly operatorId: string;
  readonly engineLabel: string | null;
  readonly binding: ToolInvocationPlan;
}

/** One finished live call, plus the output the pane treats as its result. */
export interface LiveToolResult {
  readonly tool: MatchedGraphTool;
  readonly fingerprint: string;
  readonly outputs: Readonly<Record<string, ArtifactOutputValue>>;
  readonly primaryRef: ArtifactRef | null;
}

/**
 * What a pane offers once a live call has a result. The callbacks close over
 * that pane, so the pane builds this value. The matcher never does.
 */
export interface PaneToolResultPreview {
  readonly summary: string;
  readonly actions: readonly {
    readonly id: string;
    readonly label: string;
    readonly primary?: boolean;
    readonly onSelect: () => void;
  }[];
  readonly onDismiss: () => void;
}

const TIFF_FILE: ArtifactTypeKey = { id: "file.tiff", schema_version: 1 };
const TIFF_TEXT_REGIONS: ArtifactTypeKey = {
  id: "ocr.tiff_text_regions",
  schema_version: 1,
};
const SCALAR_TEXT: ArtifactTypeKey = { id: "scalar.text", schema_version: 1 };
/** The gis plugin's `geo.point@1`: `{lon, lat}` in WGS84. */
const GEO_POINT: ArtifactTypeKey = { id: "geo.point", schema_version: 1 };
/** What a place lookup answers with; `parsePlaceCandidatesPayload` reads it. */
export const GEO_PLACE_CANDIDATES: ArtifactTypeKey = {
  id: "geo.place_candidates",
  schema_version: 1,
};

const WINDOW_CONFIG_FIELDS = ["page", "col", "row", "width", "height"] as const;

/**
 * `DetectTextConfig.scope` when the scan is the drawn window.
 * The other literal on that field is "Whole TIFF page".
 */
const SELECTED_AREA_SCOPE = "Selected area";

const NO_CONFIG_FIELDS: ReadonlySet<string> = new Set();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configFields(spec: NodeSpec): ReadonlySet<string> {
  if (!isRecord(spec.config_schema)) return NO_CONFIG_FIELDS;
  const properties = spec.config_schema.properties;
  if (!isRecord(properties)) return NO_CONFIG_FIELDS;
  return new Set(Object.keys(properties));
}

function hasEveryField(
  fields: ReadonlySet<string>,
  names: readonly string[],
): boolean {
  return names.every((name) => fields.has(name));
}

interface Acceptance {
  readonly steps: readonly ArtifactConversionSpec[];
}

function acceptedTypes(
  port: Port,
  bindings: WorkflowArtifactTypeBindings,
): ArtifactTypeKey[] {
  if (port.kind !== "artifact") return [];
  const accepted: ArtifactTypeKey[] = [];
  const seen = new Set<string>();
  const primary = resolvedPortArtifactType(port, bindings);
  if (primary) {
    accepted.push(primary);
    seen.add(artifactTypeKey(primary));
  }
  for (const extra of port.also_accepts ?? []) {
    const key = artifactTypeKey(extra);
    if (seen.has(key)) continue;
    seen.add(key);
    accepted.push(extra);
  }
  return accepted;
}

function compareSteps(
  left: ArtifactConversionSpec,
  right: ArtifactConversionSpec,
): number {
  const byId = left.key.id.localeCompare(right.key.id);
  if (byId !== 0) return byId;
  return left.key.version - right.key.version;
}

function comparePaths(
  left: readonly ArtifactConversionSpec[],
  right: readonly ArtifactConversionSpec[],
): number {
  if (left.length !== right.length) return left.length - right.length;
  for (let index = 0; index < left.length; index += 1) {
    const step = left[index];
    const other = right[index];
    if (!step || !other) break;
    const compared = compareSteps(step, other);
    if (compared !== 0) return compared;
  }
  return 0;
}

/** Direct acceptance, or the shortest canonical conversion into the port. */
function acceptanceFor(
  port: Port,
  offered: ArtifactTypeKey,
  bindings: WorkflowArtifactTypeBindings,
  conversions: readonly ArtifactConversionSpec[],
): Acceptance | null {
  const accepted = acceptedTypes(port, bindings);
  if (accepted.length === 0) return null;
  const offeredKey = artifactTypeKey(offered);
  if (accepted.some((type) => artifactTypeKey(type) === offeredKey)) {
    return { steps: [] };
  }
  const paths = shortestConversionPathsToAny(offered, accepted, conversions);
  if (paths === null || paths.length === 0) return null;
  const best = paths.filter((path) => path.length > 0).sort(comparePaths)[0];
  if (!best) return null;
  return { steps: best };
}

function conversionPath(
  steps: readonly ArtifactConversionSpec[],
): readonly ArtifactConversionStep[] | undefined {
  if (steps.length === 0) return undefined;
  return steps.map((step) => ({ id: step.key.id, version: step.key.version }));
}

function artifactArgument(
  toPort: string,
  ref: ArtifactRef,
  steps: readonly ArtifactConversionSpec[],
): ToolInvocationPlan["artifactArgs"][number] {
  const path = conversionPath(steps);
  return path === undefined
    ? { toPort, ref }
    : { toPort, ref, conversionPath: path };
}

function ephemeralArgument(
  toPort: string,
  artifactType: ArtifactTypeKey,
  payload: Record<string, unknown>,
  steps: readonly ArtifactConversionSpec[],
): ToolInvocationPlan["ephemeralArtifacts"][number] {
  const path = conversionPath(steps);
  const argument = {
    toPort,
    artifactType: artifactType.id,
    schemaVersion: artifactType.schema_version,
    payload,
  };
  return path === undefined ? argument : { ...argument, conversionPath: path };
}

function firstAcceptingInput(
  node: WorkflowNode,
  offered: ArtifactTypeKey,
  conversions: readonly ArtifactConversionSpec[],
): { readonly port: Port; readonly acceptance: Acceptance } | null {
  const bindings = node.data.artifactTypeBindings;
  for (const port of node.data.spec.inputs) {
    if (port.kind !== "artifact") continue;
    const acceptance = acceptanceFor(port, offered, bindings, conversions);
    if (!acceptance) continue;
    return { port, acceptance };
  }
  return null;
}

/**
 * The node's one input that takes `offered`, leaving out `except`. Two such
 * inputs are ambiguous, so neither is chosen and the node is not offered.
 */
function soleAcceptingInput(
  node: WorkflowNode,
  offered: ArtifactTypeKey,
  conversions: readonly ArtifactConversionSpec[],
  except: string | null = null,
): { readonly port: Port; readonly acceptance: Acceptance } | null {
  const bindings = node.data.artifactTypeBindings;
  let found: { readonly port: Port; readonly acceptance: Acceptance } | null =
    null;
  for (const port of node.data.spec.inputs) {
    if (port.kind !== "artifact" || port.name === except) continue;
    const acceptance = acceptanceFor(port, offered, bindings, conversions);
    if (!acceptance) continue;
    if (found) return null;
    found = { port, acceptance };
  }
  return found;
}

function primaryOutput(node: WorkflowNode): {
  readonly primaryOutputPort: string;
  readonly primaryOutputTypeKey: string | null;
} {
  const output = node.data.spec.outputs[0];
  if (!output) {
    return { primaryOutputPort: "", primaryOutputTypeKey: null };
  }
  const type = resolvedPortArtifactType(output, node.data.artifactTypeBindings);
  return {
    primaryOutputPort: output.name,
    primaryOutputTypeKey: type ? artifactTypeKey(type) : null,
  };
}

function planForTiffWindow(
  selection: Extract<PaneSelection, { kind: "tiff-window" }>,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  const fields = configFields(node.data.spec);
  if (!hasEveryField(fields, WINDOW_CONFIG_FIELDS)) return null;
  const match = firstAcceptingInput(node, TIFF_FILE, conversions);
  if (!match) return null;
  const { page, col, row, width, height } = selection.window;
  const configOverrides: Record<string, unknown> = {};
  if (fields.has("scope")) configOverrides.scope = SELECTED_AREA_SCOPE;
  configOverrides.page = page;
  configOverrides.col = col;
  configOverrides.row = row;
  configOverrides.width = width;
  configOverrides.height = height;
  return {
    artifactArgs: [
      artifactArgument(
        match.port.name,
        selection.tiffRef,
        match.acceptance.steps,
      ),
    ],
    ephemeralArtifacts: [],
    configOverrides,
    ...primaryOutput(node),
  };
}

function planForRegions(
  selection: Extract<PaneSelection, { kind: "tiff-regions-subset" }>,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  const match = firstAcceptingInput(node, TIFF_TEXT_REGIONS, conversions);
  if (!match) return null;
  const bindings = node.data.artifactTypeBindings;
  const artifactArgs: ToolInvocationPlan["artifactArgs"][number][] = [];
  for (const port of node.data.spec.inputs) {
    if (port.kind !== "artifact" || !port.required) continue;
    if (port.name === match.port.name) continue;
    const tiff = acceptanceFor(port, TIFF_FILE, bindings, conversions);
    if (!tiff) continue;
    artifactArgs.push(
      artifactArgument(port.name, selection.tiffRef, tiff.steps),
    );
  }
  return {
    artifactArgs,
    ephemeralArtifacts: [
      ephemeralArgument(
        match.port.name,
        TIFF_TEXT_REGIONS,
        selection.regionsPayload,
        match.acceptance.steps,
      ),
    ],
    configOverrides: {},
    ...primaryOutput(node),
  };
}

/**
 * A place lookup is a node with one `geo.point` input and one `scalar.text`
 * input. A record with no pin can still be looked up by name, unless the node
 * requires the point.
 */
function planForGeoQuery(
  selection: Extract<PaneSelection, { kind: "geo-query" }>,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  const point = soleAcceptingInput(node, GEO_POINT, conversions);
  if (!point) return null;
  const name = soleAcceptingInput(
    node,
    SCALAR_TEXT,
    conversions,
    point.port.name,
  );
  if (!name) return null;
  if (!selection.near && point.port.required) return null;
  const ephemeralArtifacts = [
    ephemeralArgument(
      name.port.name,
      SCALAR_TEXT,
      { value: selection.name },
      name.acceptance.steps,
    ),
  ];
  if (selection.near) {
    ephemeralArtifacts.push(
      ephemeralArgument(
        point.port.name,
        GEO_POINT,
        { lon: selection.near.lon, lat: selection.near.lat },
        point.acceptance.steps,
      ),
    );
  }
  return {
    artifactArgs: [],
    ephemeralArtifacts,
    configOverrides: {},
    ...primaryOutput(node),
  };
}

function planForArtifactValue(
  selection: Extract<PaneSelection, { kind: "artifact-value" }>,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  const required = node.data.spec.inputs.filter(
    (port) => port.kind === "artifact" && port.required,
  );
  if (required.length !== 1) return null;
  const port = required[0];
  if (!port) return null;
  const offered: ArtifactTypeKey = {
    id: selection.ref.artifact_type,
    schema_version: selection.ref.schema_version,
  };
  const acceptance = acceptanceFor(
    port,
    offered,
    node.data.artifactTypeBindings,
    conversions,
  );
  if (!acceptance) return null;
  return {
    artifactArgs: [
      artifactArgument(port.name, selection.ref, acceptance.steps),
    ],
    ephemeralArtifacts: [],
    configOverrides: {},
    ...primaryOutput(node),
  };
}

function invocationPlan(
  selection: PaneSelection,
  node: WorkflowNode,
  conversions: readonly ArtifactConversionSpec[],
): ToolInvocationPlan | null {
  switch (selection.kind) {
    case "tiff-window":
      return planForTiffWindow(selection, node, conversions);
    case "tiff-regions-subset":
      return planForRegions(selection, node, conversions);
    case "geo-query":
      return planForGeoQuery(selection, node, conversions);
    case "artifact-value":
      return planForArtifactValue(selection, node, conversions);
    default: {
      const exhaustive: never = selection;
      return exhaustive;
    }
  }
}

function isGraphBoundary(spec: NodeSpec): boolean {
  return (
    spec.operator_id === GRAPH_INPUT_OPERATOR_ID ||
    spec.operator_id === GRAPH_OUTPUT_OPERATOR_ID
  );
}

/** A required service input with no enabled edge cannot run. */
function requiredServiceMissing(
  node: WorkflowNode,
  edges: readonly WorkflowEdge[],
): boolean {
  return node.data.spec.inputs.some((port) => {
    if (!portIsService(port) || !port.required) return false;
    return !edges.some(
      (edge) =>
        edge.target === node.id &&
        edge.targetPort === port.name &&
        edge.data?.enabled !== false,
    );
  });
}

/** Title of the service-provider node wired into the first connected service input. */
function engineLabelFor(
  node: WorkflowNode,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
): string | null {
  for (const port of node.data.spec.inputs) {
    if (!portIsService(port)) continue;
    const edge = edges.find(
      (candidate) =>
        candidate.target === node.id &&
        candidate.targetPort === port.name &&
        candidate.data?.enabled !== false,
    );
    if (!edge) continue;
    const provider = nodes.find((candidate) => candidate.id === edge.source);
    if (!provider || !isServiceProviderNode(provider.data.spec)) continue;
    const title = provider.data.spec.title.trim();
    if (title) return title;
  }
  return null;
}

function toolTitle(spec: NodeSpec): string {
  const title = spec.title.trim();
  return title || spec.operator_id;
}

/**
 * Nodes in `nodes` whose ports and config can run `selection`.
 *
 * Conversions come from `registry.artifact_conversions`, the catalog's
 * canonical list. A service-provider node, a graph boundary node, and a node
 * whose required service input has no enabled edge are left out.
 */
export function matchingGraphNodesForSelection(
  selection: PaneSelection,
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  registry: Pick<NodeRegistry, "artifact_conversions">,
): MatchedGraphTool[] {
  const conversions = registry.artifact_conversions;
  const matched: MatchedGraphTool[] = [];
  for (const node of nodes) {
    const spec = node.data.spec;
    if (isServiceProviderNode(spec) || isGraphBoundary(spec)) continue;
    if (requiredServiceMissing(node, edges)) continue;
    const binding = invocationPlan(selection, node, conversions);
    if (!binding) continue;
    matched.push({
      nodeId: node.id,
      title: toolTitle(spec),
      operatorId: spec.operator_id,
      engineLabel: engineLabelFor(node, nodes, edges),
      binding,
    });
  }
  return matched;
}
