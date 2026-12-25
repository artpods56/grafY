import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphEdge,
  type AuthoredGraphNode,
} from "@/features/workbench/authoring/graph-document";
import { defaultNodeConfig } from "@/features/workbench/authoring/types";
import { CELL_SIZE } from "@/features/workbench/cell-canvas/cell-model";
import { nodeFixtureRegistry } from "./canvas-nodes";

function at(col: number, row: number) {
  return { x: col * CELL_SIZE, y: row * CELL_SIZE };
}

function step(
  id: string,
  operator: string,
  graphId: string | null,
  position: { x: number; y: number },
): AuthoredGraphNode {
  const spec = nodeFixtureRegistry.nodes.find(
    (node) => node.operator_id === operator,
  );
  if (!spec) throw new Error(`Missing catalog fixture for ${operator}`);
  return {
    id,
    kind: "builtin",
    operator_id: spec.operator_id,
    operator_version: spec.operator_version,
    graph_id: graphId,
    position,
    layout: null,
    config: defaultNodeConfig(spec),
    input_plugs: [],
    artifact_type_bindings: [],
    refresh_generation: 0,
  };
}

/** A step that runs the Graph `calls`. */
function call(
  id: string,
  calls: string,
  graphId: string | null,
  position: { x: number; y: number },
): AuthoredGraphNode {
  return {
    ...step(id, "text.input", graphId, position),
    kind: "call",
    operator_id: calls,
    operator_version: 1,
    config: {},
  };
}

function wire(
  from_node: string,
  from_port: string,
  to_node: string,
  to_port: string,
): AuthoredGraphEdge {
  return {
    id: `${from_node}-${to_node}-${to_port}`,
    from_node,
    from_port,
    to_node,
    to_port,
    to_plug: null,
    enabled: true,
    collection_mode: "direct",
    projection: null,
    conversion_path: [],
    route_offset: null,
  };
}

/**
 * Graphs in every state a frame has to show: one that two steps call, one that
 * cannot be called because a loose step sets one of its settings, and an empty
 * one. A loose step and two notes stand around them.
 */
export const graphFramesDocument: AuthoredGraphDocument = {
  ...emptyCanvasDocument(),
  name: "Graph frames",
  graphs: [
    { id: "contact", name: "Read contacts", color: "#0369A1" },
    { id: "company", name: "Read companies", color: "#047857" },
    {
      id: "idle",
      name: "Report",
      color: "#475569",
      empty_position: at(0, 46),
    },
  ],
  nodes: [
    step("notes", "text.input", null, at(-22, 8)),
    step("contact-schema", "schema.builder", "contact", at(0, 0)),
    step("contact-extract", "extract.structured", "contact", at(18, 2)),
    step("company-schema", "schema.builder", "company", at(44, 0)),
    step("company-extract", "extract.structured", "company", at(62, 2)),
    call("again", "contact", null, at(22, 46)),
    call("inside", "contact", "company", at(62, 30)),
  ],
  edges: [
    wire("contact-schema", "json_schema", "contact-extract", "json_schema"),
    wire("company-schema", "json_schema", "company-extract", "json_schema"),
    wire("notes", "text", "contact-extract", "text"),
    wire("notes", "text", "company-extract", "config.instructions"),
  ],
  notes: [
    {
      id: "annotation-inside",
      graph_id: "contact",
      position: at(0, 27),
      layout: { width: 300, height: 100 },
      text: "Names as they stand in the notes, never corrected.",
      color: "#475569",
    },
    {
      id: "annotation-loose",
      graph_id: null,
      position: at(-22, 2),
      layout: { width: 300, height: 100 },
      text: "Shared input. Both Graphs read it.",
      color: "#B45309",
    },
  ],
};
