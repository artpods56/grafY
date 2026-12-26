import { describe, expect, it } from "vitest";

import type { CanvasEdge, NodeRegistry } from "@/lib/api";

import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphNode,
} from "../authoring/graph-document";
import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import type { GraphFrameSurfaceData } from "./cell-contracts";
import { buildGraphFrameCards } from "./cell-graph-adapter";

const text = { id: "scalar.text", schema_version: 1 };
const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  artifact_types: [],
  artifact_conversions: [],
  service_contracts: [],
  nodes: [
    nodeSpecFixture({
      operator_id: "test.step",
      operator_version: 1,
      inputs: [
        artifactPortFixture({
          name: "text",
          title: "Page text",
          direction: "input",
          artifact_type: text,
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "out",
          title: "Summary",
          direction: "output",
          artifact_type: text,
        }),
      ],
    }),
  ],
};

function step(
  id: string,
  graph_id: string | null,
  calls?: string,
): AuthoredGraphNode {
  return {
    id,
    kind: calls ? "call" : "builtin",
    operator_id: calls ?? "test.step",
    operator_version: 1,
    graph_id,
    position: { x: 0, y: 0 },
    layout: null,
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
    refresh_generation: 0,
  };
}

function wire(from_node: string, to_node: string, to_port: string): CanvasEdge {
  return {
    id: `${from_node}-${to_node}`,
    from_node,
    from_port: "out",
    to_node,
    to_port,
    enabled: true,
    collection_mode: "direct",
    conversion_path: [],
  };
}

function framesOf(
  document: Partial<AuthoredGraphDocument>,
): Record<string, GraphFrameSurfaceData> {
  const { surfaces } = buildGraphFrameCards(
    { ...emptyCanvasDocument(), name: "Scans", ...document },
    registry,
    (nodeId) => `Step ${nodeId}`,
  );
  return Object.fromEntries(
    [...surfaces.values()].map((surface) => [surface.graphId, surface]),
  );
}

const graph = (id: string) => ({ id, name: id, color: "#475569" });

describe("the frame of a Graph", () => {
  it("offers what its steps leave open, whatever is wired in from outside", () => {
    const { read } = framesOf({
      graphs: [graph("read")],
      nodes: [step("first", "read"), step("last", "read"), step("out", null)],
      edges: [
        wire("first", "last", "text"),
        wire("out", "first", "text"),
        wire("last", "out", "text"),
      ],
    });

    expect(
      read?.ports.map(({ memberId, memberPort, port }) => [
        port.direction,
        memberId,
        memberPort,
        port.name,
      ]),
    ).toEqual([
      ["input", "first", "text", "Page text"],
      ["output", "last", "out", "Summary"],
    ]);
  });

  it("counts the steps that call it, wherever they stand", () => {
    const { read, report } = framesOf({
      graphs: [graph("read"), graph("report")],
      nodes: [
        step("first", "read"),
        step("inside", "report", "read"),
        step("loose", null, "read"),
      ],
    });

    expect(read?.callerCount).toBe(2);
    expect(report?.callerCount).toBe(0);
  });

  it("names a call's own port behind a port it passes on", () => {
    const { report } = framesOf({
      graphs: [graph("read"), graph("report")],
      nodes: [
        step("one", "read"),
        step("two", "read"),
        step("call", "report", "read"),
      ],
    });

    // Two steps leave `text` open, so the call has `text@one` and `text@two`.
    const inputs = report?.ports.filter(
      ({ port }) => port.direction === "input",
    );
    expect(inputs?.map(({ memberId }) => memberId)).toEqual(["call", "call"]);
    expect(inputs?.map(({ memberPort }) => memberPort)).toEqual([
      "text@one",
      "text@two",
    ]);
  });

  it("says which step keeps it from being called, and why", () => {
    const { read } = framesOf({
      graphs: [graph("read")],
      nodes: [step("first", "read"), step("out", null)],
      edges: [wire("out", "first", "config.language")],
    });

    expect(read?.callability).toEqual([
      {
        kind: "external_config_input",
        nodeId: "first",
        stepTitle: "Step first",
        reason:
          "a setting is fed from outside the Graph or by an example value",
      },
    ]);
  });
});
