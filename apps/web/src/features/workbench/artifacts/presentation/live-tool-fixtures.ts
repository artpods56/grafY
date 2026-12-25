import type { GraphDefinition, NodeSpec, Port } from "@/lib/api";

/**
 * A sibling Graph of one unwired lookup step. The step's open ports are the
 * Graph's (ADR 0040), so which ports it has is the spec a test registers.
 */
export function lookupGraph(
  id: string,
  operatorId = "gis.geonames.lookup",
): GraphDefinition {
  return {
    id,
    name: `Atlas ${id}`,
    document: {
      schema_version: 7,
      nodes: [
        {
          id: "lookup",
          kind: "builtin",
          operator_id: operatorId,
          operator_version: 1,
          position: { x: 0, y: 0 },
          config: {},
          input_plugs: [],
          artifact_type_bindings: [],
        },
      ],
      edges: [],
      origins: [],
      agents: [],
      presentation: {
        views: [],
        cards: [],
        links: [],
        bindings: [],
        annotations: [],
      },
    },
  };
}

/** A second unwired step: its open ports join the Graph's. */
export function withStep(
  graph: GraphDefinition,
  nodeId: string,
  operatorId: string,
): GraphDefinition {
  const added = lookupGraph(graph.id, operatorId).document.nodes.map(
    (node) => ({ ...node, id: nodeId }),
  );
  return {
    ...graph,
    document: {
      ...graph.document,
      nodes: [...graph.document.nodes, ...added],
    },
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
