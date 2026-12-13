import type { GraphDefinition, SavedGraphNode } from "@/lib/api";

/** A sibling with optional public ports and a private lookup step. */
export function lookupGraph(
  id: string,
  inputs: readonly ("name" | "near")[] = [],
  requiredNear = false,
  answerType = "geo.place_candidates",
): GraphDefinition {
  function node(
    id: string,
    operator_id: string,
    type?: string,
  ): SavedGraphNode {
    return {
      id,
      kind: "builtin",
      operator_id,
      operator_version: 1,
      position: { x: 0, y: 0 },
      config: type
        ? { public_name: id, required: id !== "near" || requiredNear }
        : {},
      input_plugs: [],
      artifact_type_bindings: type
        ? [{ variable: "T", artifact_type: { id: type, schema_version: 1 } }]
        : [],
    };
  }
  const nodes = [node("lookup", "gis.geonames.lookup")];
  for (const name of inputs)
    nodes.push(
      node(name, "graph.input", name === "near" ? "geo.point" : "scalar.text"),
    );
  if (inputs.length)
    nodes.push(
      node("notes", "graph.output", "scalar.text"),
      node("matches", "graph.output", answerType),
    );
  return {
    id,
    name: `Atlas ${id}`,
    document: {
      schema_version: 7,
      nodes,
      edges: [],
      origins: [],
      agents: [],
      presentation: {
        views: [],
        viewers: [],
        links: [],
        bindings: [],
        annotations: [],
      },
    },
  };
}
