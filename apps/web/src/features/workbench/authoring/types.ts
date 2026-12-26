import type {
  ArtifactTypeKey,
  EdgeCollectionMode,
  FailureCode,
  GraphConversion,
  GraphInputPlug,
  GraphProjectionShape,
  NodeSpec,
  Port,
  RunNodeResult,
  CanvasNode,
  ServiceContractKey,
} from "@/lib/api";
import { isConfigInputPort } from "./config-input-ports";
import { appendDynamicPorts, schemaFieldNames } from "./dynamic-ports";
import { initialInputPlugs, type WorkflowInputPlug } from "./input-plugs";
import type { WorkflowNodeLayout } from "./node-layout";
import type { CollectionMember } from "./collection-member";

export type { WorkflowInputPlug } from "./input-plugs";
export type { WorkflowNodeLayout } from "./node-layout";

export type WorkflowEdgeProjection = GraphProjectionShape;
export type WorkflowEdgeConversion = GraphConversion;
export type WorkflowEdgeConversionPath = readonly WorkflowEdgeConversion[];

export interface WorkflowEdgeRoute {
  projection?: WorkflowEdgeProjection;
  conversionPath: WorkflowEdgeConversionPath;
}

export interface WorkflowEdgeRouteOption extends WorkflowEdgeRoute {
  projectionTitle?: string;
  conversionTitles: readonly string[];
}

export interface WorkflowEdgeRouteOffset {
  x: number;
  y: number;
}

export interface WorkflowEdgeUpdate {
  enabled?: boolean;
  collectionMode?: EdgeCollectionMode;
  route?: WorkflowEdgeRoute;
}

export interface WorkflowEdgeData {
  enabled: boolean;
  collectionMode: EdgeCollectionMode;
  projection?: WorkflowEdgeProjection;
  conversionPath?: WorkflowEdgeConversionPath;
  /** Visual routing adjustment from the edge's natural midpoint. */
  routeOffset?: WorkflowEdgeRouteOffset;
  /** Registry compatibility failures disable editing and in-scope execution. */
  compatibilityIssues?: readonly string[];
  conversionTitles?: readonly string[];
  routeOptions?: readonly WorkflowEdgeRouteOption[];
  allowedCollectionModes?: readonly EdgeCollectionMode[];
}

export type XYPosition = { x: number; y: number };

/** Structured endpoint pair connecting one workflow node output to one input (or plug). */
export interface GraphConnection {
  readonly source: string;
  readonly sourcePort: string;
  readonly target: string;
  readonly targetPort: string;
  readonly targetPlug?: string | null;
}

export interface CanvasFitViewOptions {
  padding: number;
  maxZoom: number;
  /**
   * A readable floor for the view a graph opens at: a whole-graph fit that
   * lands below it opens at the floor instead. The manual Fit view has none,
   * so it still shows the whole graph at any zoom.
   */
  minZoom?: number;
  nodes?: readonly { id: string }[];
  /** A person's fit or show glides there; a fit the app makes jumps. */
  glide?: boolean;
}

export interface WorkflowNode {
  id: string;
  /** The Graph the step stands in, or null for a loose one. */
  graphId?: string | null;
  position: XYPosition;
  data: WorkflowNodeData;
  selected?: boolean;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  sourcePort: string;
  target: string;
  targetPort: string;
  targetPlug?: string | null;
  selected?: boolean;
  data?: WorkflowEdgeData;
}

export interface WorkflowEdgeTransport {
  collection_mode: EdgeCollectionMode;
  projection: GraphProjectionShape | null;
  conversion_path: readonly GraphConversion[];
}

export function serializeWorkflowEdgeTransport(
  data: WorkflowEdgeData | undefined,
): WorkflowEdgeTransport {
  return {
    collection_mode: data?.collectionMode ?? "direct",
    projection: data?.projection ? { path: [...data.projection.path] } : null,
    conversion_path: (data?.conversionPath ?? []).map((conversion) => ({
      id: conversion.id,
      version: conversion.version,
    })),
  };
}

/** Connect-time feed intent on output catalog satellite handles. */
export type HandleFeedIntent =
  { kind: "whole" } | { kind: "projection"; path: readonly string[] };

interface PortMetaBase {
  portName: string;
  shape: Port["shape"];
  direction: "input" | "output";
  plugId?: string;
  /** Connect-time only; catalog satellites. Never persisted on saved edges. */
  feed?: HandleFeedIntent;
  /** Additional artifact types an input port accepts, after the primary one. */
  alsoAccepts?: readonly ArtifactTypeKey[];
}

/** Structured port metadata used for typed connection routing and discovery. */
export type PortMeta = PortMetaBase &
  (
    | {
        artifactTypeId: string;
        schemaVersion: number;
        artifactTypeVariable?: never;
        serviceContracts?: never;
      }
    | {
        artifactTypeId?: never;
        schemaVersion?: never;
        artifactTypeVariable: string;
        serviceContracts?: never;
      }
    | {
        artifactTypeId?: never;
        schemaVersion?: never;
        artifactTypeVariable?: never;
        serviceContracts: readonly ServiceContractKey[];
      }
  );

export type WorkflowArtifactTypeBindings = Readonly<
  Record<string, ArtifactTypeKey>
>;

export interface WorkflowArtifactTypeBindingInput {
  variable: string;
  artifact_type: ArtifactTypeKey;
}

export type WorkflowNodeConfig = Record<string, unknown>;

export type NodeExecutionStatus =
  | "idle"
  | "queued"
  | "running"
  | "cancelling"
  | "cancelled"
  | "succeeded"
  | "failed"
  | "skipped";

/**
 * Why a step failed, as a code and its detail. The raw server message is left
 * out on purpose: it can hold node ids and exception class names.
 */
export interface NodeFailure {
  readonly code: FailureCode;
  readonly detail?: Readonly<Record<string, unknown>> | null;
}

export interface NodeExecution {
  status: NodeExecutionStatus;
  failure?: NodeFailure;
}

export interface WorkflowNodeProgressEntry {
  sequence: number;
  message: string;
  current: number | null;
  total: number | null;
  sourceNodePath: readonly string[];
  invocationIndex: number | null;
  invocationPath: readonly number[];
}

export interface WorkflowNodeProgress {
  entries: readonly WorkflowNodeProgressEntry[];
  omittedCount: number;
}

export interface WorkflowCompatibilityEndpoint {
  portName: string;
  plugId?: string;
}

export type WorkflowNodeCompatibility =
  | {
      status: "supported";
    }
  | {
      status: "unsupported" | "invalid";
      issues: readonly string[];
      inputs: readonly WorkflowCompatibilityEndpoint[];
      outputs: readonly WorkflowCompatibilityEndpoint[];
      /** Exact API transport retained while the live contract is unavailable. */
      persistedNode: CanvasNode;
    };

export interface WorkflowNodeData {
  spec: CallNodeSpec;
  compatibility: WorkflowNodeCompatibility;
  /** Persisted concrete choices for artifact type variables declared by ports. */
  artifactTypeBindings: WorkflowArtifactTypeBindings;
  /** Ordered, serializable input instances. Their ids remain stable on reorder. */
  inputPlugs: readonly WorkflowInputPlug[];
  /** Derived from incoming map edges/origins; never persisted as node configuration. */
  mappedInputPorts: readonly string[];
  config: WorkflowNodeConfig;
  /** Canvas chrome sizes; persisted with the saved graph, not with run transport. */
  layout: WorkflowNodeLayout | null;
  run: RunNodeResult | null;
  execution: NodeExecution;
  /** Bounded, ephemeral live telemetry; never serialized with the graph. */
  progress: WorkflowNodeProgress | null;
  /** A collection's members in plug order; derived, never persisted. */
  collectionMembers?: readonly CollectionMember[];
}

export const GIS_COMPOSE_MAP_OPERATOR_ID = "gis.map.compose";

export function workflowNodeIsSupported(data: WorkflowNodeData): boolean {
  return data.compatibility.status === "supported";
}

/** Resolve shapes and dynamic ports from the same settings as Core. */
export function resolveInstancePorts(
  spec: NodeSpec,
  config: WorkflowNodeConfig,
): NodeSpec {
  const field = spec.dynamic_ports_config_field;
  const hasShapes = [...spec.inputs, ...spec.outputs].some(
    (port) => port.shape_field,
  );
  if (!hasShapes && field == null) return spec;
  const settings = { ...defaultNodeConfig(spec), ...config };
  const resolved = hasShapes ? resolveInstancePortShapes(spec, settings) : spec;
  return field == null
    ? resolved
    : appendDynamicPorts(resolved, settings[field]);
}

function resolveInstancePortShapes(
  spec: NodeSpec,
  settings: WorkflowNodeConfig,
): NodeSpec {
  const resolve = (port: Port): Port => {
    const shape = port.shape_field ? settings[port.shape_field] : undefined;
    return shape === "one" || shape === "many"
      ? { ...port, shape, accepted_shapes: [shape] }
      : port;
  };
  return {
    ...spec,
    inputs: spec.inputs.map(resolve),
    outputs: spec.outputs.map(resolve),
  };
}

export function defaultNodeLayout(spec: NodeSpec): WorkflowNodeLayout | null {
  // Width only: the appendix band sizes itself to its output rows, and a
  // pinned appendix height leaves a mostly blank band under a single output.
  return spec.operator_id === GIS_COMPOSE_MAP_OPERATOR_ID
    ? { width: 620 }
    : null;
}

function schemaRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function defaultNodeConfig(spec: NodeSpec): WorkflowNodeConfig {
  const schema = schemaRecord(spec.config_schema);
  const properties = schemaRecord(schema?.properties);
  const config: WorkflowNodeConfig = {};

  if (properties) {
    for (const [name, propertyValue] of Object.entries(properties)) {
      const property = schemaRecord(propertyValue);
      if (property && "default" in property) {
        config[name] = property.default;
      }
    }
  }

  return config;
}

export function createWorkflowNodeData(
  spec: NodeSpec,
  savedInputPlugs?: readonly GraphInputPlug[],
): WorkflowNodeData {
  const config = defaultNodeConfig(spec);
  return workflowNodeDataFromResolvedSpec(
    resolveInstancePorts(spec, config),
    config,
    savedInputPlugs,
  );
}

/** Hydration already resolved the saved manifest, including its per-direction limit. */
export function workflowNodeDataFromResolvedSpec(
  spec: NodeSpec,
  config: WorkflowNodeConfig,
  savedInputPlugs?: readonly GraphInputPlug[],
): WorkflowNodeData {
  const inputPlugs = savedInputPlugs
    ? savedInputPlugs.map((plug) => ({
        id: plug.id,
        portName: plug.port,
      }))
    : initialInputPlugs(spec);
  return {
    spec,
    compatibility: { status: "supported" },
    artifactTypeBindings: {},
    inputPlugs,
    mappedInputPorts: [],
    config,
    layout: defaultNodeLayout(spec),
    run: null,
    execution: { status: "idle" },
    progress: null,
  };
}

export function serializeRunNode(
  id: string,
  data: WorkflowNodeData,
  activeInputPlugIds?: ReadonlySet<string>,
): CanvasNode {
  if (!workflowNodeIsSupported(data)) {
    throw new Error(
      `Cannot serialize unsupported node ${id} (${data.spec.operator_id}@${data.spec.operator_version}) for execution`,
    );
  }
  const inputPlugs = serializeInputPlugs(data);
  return {
    kind: "builtin",
    id,
    position: { x: 0, y: 0 },
    operator_id: data.spec.operator_id,
    operator_version: data.spec.operator_version,
    config: data.config,
    input_plugs: activeInputPlugIds
      ? inputPlugs.filter((plug) => activeInputPlugIds.has(plug.id))
      : inputPlugs,
    artifact_type_bindings: serializeArtifactTypeBindings(data),
    refresh_generation: 0,
  };
}

export function serializeInputPlugs(data: WorkflowNodeData): GraphInputPlug[] {
  return data.inputPlugs.map((plug) => ({
    id: plug.id,
    port: plug.portName,
  }));
}

export function serializeArtifactTypeBindings(
  data: WorkflowNodeData,
): WorkflowArtifactTypeBindingInput[] {
  return Object.entries(data.artifactTypeBindings)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([variable, artifactType]) => ({
      variable,
      artifact_type: {
        id: artifactType.id,
        schema_version: artifactType.schema_version,
      },
    }));
}

export function declaredArtifactTypeVariables(
  spec: NodeSpec,
): readonly string[] {
  return [
    ...new Set(
      [...spec.inputs, ...spec.outputs].flatMap((port) => {
        const variable = portArtifactTypeVariable(port);
        return variable ? [variable] : [];
      }),
    ),
  ];
}

export function effectivePortShape(
  data: WorkflowNodeData,
  port: Port,
): Port["shape"] {
  if (!data.mappedInputPorts.length) return port.shape;
  if (port.direction === "output") {
    const mapped = data.mappedInputPorts.filter(
      (input) =>
        data.spec.inputs.some((candidate) => candidate.name === input) &&
        supportsMappedOutputs(data.spec, input),
    );
    return outputRunsPerItem(data.spec, port, new Set(mapped))
      ? "many"
      : port.shape;
  }
  return data.mappedInputPorts.includes(port.name) ? "many" : port.shape;
}

export function portIsService(port: Port): boolean {
  return port.kind === "service";
}

/** A provider node: every output is a service port (no stored artifact). */
export function isServiceProviderNode(spec: NodeSpec): boolean {
  return (
    spec.outputs.length > 0 && spec.outputs.every((port) => portIsService(port))
  );
}

export function portMetaForPort(
  port: Port,
  shape: Port["shape"] = port.shape,
  plugId?: string,
  artifactTypeBindings: WorkflowArtifactTypeBindings = {},
): PortMeta {
  const base = {
    portName: port.name,
    shape,
    direction: port.direction,
    ...(plugId ? { plugId } : {}),
  };
  if (portIsService(port)) {
    const serviceContracts = port.service_contracts ?? [];
    if (!serviceContracts.length) {
      throw new Error(
        `Cannot describe service port ${port.name}: it names no service contract`,
      );
    }
    return {
      ...base,
      serviceContracts,
    };
  }

  const artifactType = resolvedPortArtifactType(port, artifactTypeBindings);
  if (artifactType) {
    const alsoAccepts = port.also_accepts ?? [];
    return {
      ...base,
      artifactTypeId: artifactType.id,
      schemaVersion: artifactType.schema_version,
      ...(alsoAccepts.length ? { alsoAccepts } : {}),
    };
  }

  const variable = portArtifactTypeVariable(port);
  if (!variable) {
    throw new Error(
      `Cannot describe port ${port.name}: it has no artifact type or artifact type variable`,
    );
  }
  return {
    ...base,
    artifactTypeVariable: variable,
  };
}

export function portArtifactType(port: Port): ArtifactTypeKey | null {
  return port.artifact_type ?? null;
}

export function portArtifactTypeVariable(port: Port): string | null {
  return port.artifact_type_variable ?? null;
}

export function resolvedPortArtifactType(
  port: Port,
  artifactTypeBindings: WorkflowArtifactTypeBindings = {},
): ArtifactTypeKey | null {
  const artifactType = portArtifactType(port);
  if (artifactType) return artifactType;

  const variable = portArtifactTypeVariable(port);
  return variable ? (artifactTypeBindings[variable] ?? null) : null;
}

export function acceptedPortShapes(port: Port): readonly Port["shape"][] {
  return port.accepted_shapes?.length ? port.accepted_shapes : [port.shape];
}

/** The inner step behind each port of a call node, by port name. */
export interface CallPortSteps {
  readonly inputs: Readonly<Record<string, string>>;
  readonly outputs: Readonly<Record<string, string>>;
  /** Accounts for hidden outputs and the consumers of each inner step. */
  readonly supportsMap?: Readonly<Record<string, boolean>>;
}

/** The catalog entry of a sibling Graph, built in the Web and never on wire. */
export type CallNodeSpec = NodeSpec & {
  readonly port_steps?: CallPortSteps;
  /** Why the Graph runs on the canvas but not as this step; null when it can. */
  readonly uncallable_reason?: string | null;
};

export type MapTarget = Pick<CallNodeSpec, "outputs" | "port_steps"> &
  Partial<Pick<NodeSpec, "output_schema">>;

/** A mapped invocation collects one artifact per output and per item. */
export function hasMappableOutputs({
  outputs,
  output_schema,
}: MapTarget): boolean {
  for (const field of schemaFieldNames(output_schema)) {
    if (!outputs.some((port) => port.name === field)) return false;
  }
  let found = false;
  for (const output of outputs) {
    if (output.kind !== "artifact") continue;
    if (output.shape !== "one") return false;
    found = true;
  }
  return found;
}

export function supportsMappedOutputs(
  target: MapTarget,
  input: string,
): boolean {
  const steps = target.port_steps;
  if (!steps) return hasMappableOutputs(target);
  const owner = steps.inputs[input];
  if (owner === undefined) return false;
  return (
    steps.supportsMap?.[owner] ??
    hasMappableOutputs({
      outputs: target.outputs.filter(
        (output) => steps.outputs[output.name] === owner,
      ),
    })
  );
}

/**
 * Whether `output` is a list because its step runs once per item, given the
 * node's mapped inputs. An operator is one step. A call node holds its callee's
 * steps, and only one that owns a mapped input repeats (ADR 0040). An engine is
 * never a list.
 */
export function outputRunsPerItem(
  spec: MapTarget,
  output: Pick<Port, "name" | "kind">,
  mappedInputs: ReadonlySet<string> | undefined,
): boolean {
  if (!mappedInputs?.size || output.kind === "service") return false;
  const steps = spec.port_steps;
  if (!steps) return true;
  const step = steps.outputs[output.name];
  if (step === undefined) return false;
  return [...mappedInputs].some((input) => steps.inputs[input] === step);
}

export function portHasInstancePlugs(port: Port): boolean {
  return port.direction === "input" && port.instance_plugs === true;
}

/**
 * Collection modes an artifact input may use, the default first. A many-only
 * port takes one artifact by holding it as a sequence of one. A sequence on a
 * port that takes one item maps the node over its items; on a port that takes
 * a sequence it may also be mapped, one sequence of one per item.
 */
export function originCollectionModes(
  port: Port,
  shape: Port["shape"],
  target?: MapTarget,
): EdgeCollectionMode[] {
  const accepted = acceptedPortShapes(port);
  const modes: EdgeCollectionMode[] = [];
  if (
    accepted.includes(shape) ||
    (shape === "one" && accepted.includes("many"))
  )
    modes.push("direct");
  if (
    shape === "many" &&
    !port.variadic &&
    !portHasInstancePlugs(port) &&
    !isConfigInputPort(port) &&
    (port.shape === "many" || !accepted.includes("many")) &&
    (!target || supportsMappedOutputs(target, port.name))
  )
    modes.push("map");
  return modes;
}

/**
 * Collection modes an edge may use from a source of `sourceShape` into
 * `targetPort`, whose effective shape is `targetShape`; the default comes first.
 * A sequence feeding a non-variadic sequence input may be passed whole or
 * mapped, in which case each invocation receives a sequence of one.
 */
export function collectionModesForShapes(
  sourceShape: Port["shape"],
  targetPort: Port,
  targetShape: Port["shape"],
  target?: MapTarget,
): EdgeCollectionMode[] {
  const modes: EdgeCollectionMode[] = [];
  const instancePlugs = portHasInstancePlugs(targetPort);
  if (
    acceptedPortShapes(targetPort).includes(sourceShape) ||
    (!instancePlugs && sourceShape === targetShape)
  ) {
    modes.push("direct");
  }
  if (
    sourceShape === "many" &&
    !instancePlugs &&
    !isConfigInputPort(targetPort) &&
    !targetPort.variadic &&
    (!target || supportsMappedOutputs(target, targetPort.name)) &&
    ((targetShape === "one" &&
      !acceptedPortShapes(targetPort).includes("many")) ||
      targetPort.shape === "many")
  ) {
    modes.push("map");
  }
  return modes;
}
