import type { CanvasEdge, NodeSpec, Port } from "@/lib/api";

import { addNodeCommand } from "../../authoring/graph-document-adapter";
import type { GraphCanvas } from "../../authoring/graph-interface";
import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";

/** A Graph of a test canvas: its steps and the wires between them. */
export interface GraphFixture {
  readonly id: string;
  readonly name: string;
  readonly steps: readonly {
    readonly id: string;
    readonly operatorId: string;
  }[];
  readonly edges: readonly CanvasEdge[];
}

/**
 * A Graph of one unwired lookup step, `<id>-lookup`. The step's open ports are
 * the Graph's (ADR 0040), so which ports it has is the spec a test registers.
 */
export function lookupGraph(
  id: string,
  operatorId = "gis.geonames.lookup",
): GraphFixture {
  return {
    id,
    name: `Atlas ${id}`,
    steps: [{ id: `${id}-lookup`, operatorId }],
    edges: [],
  };
}

/** A second unwired step: its open ports join the Graph's. */
export function withStep(
  graph: GraphFixture,
  id: string,
  operatorId: string,
): GraphFixture {
  return { ...graph, steps: [...graph.steps, { id, operatorId }] };
}

/** The live nodes of `graphs`, for the steps `specs` knows. */
export function graphSteps(
  graphs: readonly GraphFixture[],
  specs: readonly NodeSpec[],
): WorkflowNode[] {
  return graphs.flatMap((graph) =>
    graph.steps.flatMap(({ id, operatorId }) => {
      const spec = specs.find((entry) => entry.operator_id === operatorId);
      if (!spec) return [];
      const data = createWorkflowNodeData(spec);
      return [{ id, graphId: graph.id, position: { x: 0, y: 0 }, data }];
    }),
  );
}

/** The canvas that holds these live nodes and Graphs. */
export function canvasOf(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[] = [],
  graphs: readonly GraphFixture[] = [],
): GraphCanvas {
  return {
    graphs: graphs.map(({ id, name }) => ({
      id,
      name,
      color: "#475569",
      empty_position: null,
    })),
    nodes: [
      ...nodes.map(
        (node) =>
          addNodeCommand(
            node.id,
            node.data,
            node.position,
            node.graphId ?? null,
          ).node,
      ),
      ...graphs.flatMap((graph) =>
        graph.steps
          .filter((step) => !nodes.some((node) => node.id === step.id))
          .map((step) => ({
            id: step.id,
            kind: "builtin" as const,
            operator_id: step.operatorId,
            operator_version: 1,
            graph_id: graph.id,
            position: { x: 0, y: 0 },
            layout: null,
            config: {},
            input_plugs: [],
            artifact_type_bindings: [],
            refresh_generation: 0,
          })),
      ),
    ],
    edges: [
      ...edges.map((edge): CanvasEdge => ({
        id: edge.id,
        from_node: edge.source,
        from_port: edge.sourcePort,
        to_node: edge.target,
        to_port: edge.targetPort,
        to_plug: edge.targetPlug ?? null,
        enabled: edge.data?.enabled ?? true,
        collection_mode: edge.data?.collectionMode ?? "direct",
        projection: edge.data?.projection ?? null,
        conversion_path: edge.data?.conversionPath ?? [],
        route_offset: null,
      })),
      ...graphs.flatMap((graph) => graph.edges),
    ],
    origins: [],
  };
}

/** A lookup step's ports. A name is required; a point only if it says so. */
export function lookupSpec({
  operatorId = "gis.geonames.lookup",
  inputs = ["name", "near"],
  requiredNear = false,
  answerType = "table.data",
}: {
  readonly operatorId?: string;
  readonly inputs?: readonly ("name" | "near")[];
  readonly requiredNear?: boolean;
  readonly answerType?: string;
} = {}): NodeSpec {
  function port(
    name: string,
    direction: Port["direction"],
    artifactTypeId: string,
    required: boolean,
  ): Port {
    return {
      name,
      title: name,
      direction,
      kind: "artifact",
      artifact_type: { id: artifactTypeId, schema_version: 1 },
      shape: "one",
      accepted_shapes: ["one"],
      instance_plugs: false,
      variadic: false,
      required,
    };
  }
  return {
    role: "operator",
    operator_id: operatorId,
    operator_version: 1,
    plugin_slug: "test",
    origin: "builtin",
    title: "Lookup",
    description: "",
    pack_slugs: [],
    task_slugs: [],
    config_schema: {},
    input_schema: {},
    output_schema: {},
    runnable: true,
    catalog_visible: true,
    // A source that stays on the machine may follow records by itself.
    has_http_egress: false,
    inputs: inputs.map((name) =>
      port(
        name,
        "input",
        name === "near" ? "geo.point" : "scalar.text",
        name === "name" || requiredNear,
      ),
    ),
    outputs: [port("matches", "output", answerType, true)],
  };
}
