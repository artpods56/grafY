import { describe, expect, it } from "vitest";

import { taskAssembly } from "../../../authoring/task-assembly";
import {
  artifactPortFixture,
  nodeSpecFixture,
  taskFixture,
} from "../../../test-fixtures";

import {
  CLUSTER_GUTTER,
  CLUSTER_PORT_INSET,
  clusterLayout,
} from "./task-cluster-layout";

const nodes = ["a", "b", "c"].map((id) =>
  nodeSpecFixture({
    operator_id: id,
    title: id,
    inputs: [artifactPortFixture({ name: "in", direction: "input" })],
    outputs: [artifactPortFixture({ name: "out", direction: "output" })],
  }),
);
const assembly = taskAssembly(
  taskFixture({
    operator_ids: ["a", "b", "c"],
    assembly: ["a", "b", "c"],
    links: [
      { source: "a", source_port: "out", target: "b", target_port: "in" },
      { source: "b", source_port: "out", target: "c", target_port: "in" },
    ],
  }),
  nodes,
)!;

describe("clusterLayout", () => {
  const layout = clusterLayout(assembly, 300);

  it("stacks the cards without overlap inside the gutters", () => {
    for (const card of layout.cards) {
      expect(card.x).toBe(CLUSTER_GUTTER);
      expect(card.x + card.width).toBe(300 - CLUSTER_GUTTER);
    }
    for (let i = 1; i < layout.cards.length; i++) {
      const above = layout.cards[i - 1]!;
      expect(layout.cards[i]!.y).toBeGreaterThan(above.y + above.height);
    }
    const last = layout.cards.at(-1)!;
    expect(layout.height).toBeGreaterThanOrEqual(last.y + last.height);
  });

  it("runs every pipe from its output's hole into its input's hole", () => {
    expect(layout.pipes).toHaveLength(assembly.wires.length);
    for (const pipe of layout.pipes) {
      const [start, end] = [pipe.points[0]!, pipe.points.at(-1)!];
      expect(start.x).toBe(300 - CLUSTER_GUTTER - CLUSTER_PORT_INSET);
      expect(end.x).toBe(CLUSTER_GUTTER + CLUSTER_PORT_INSET);
      expect(end.y).toBeGreaterThan(start.y);
    }
  });

  it("puts pipes that share the gutters on different lanes and depths", () => {
    const depths = layout.pipes.map((pipe) => pipe.depth);
    expect(new Set(depths).size).toBe(depths.length);
    const lanes = layout.pipes.map((pipe) => pipe.points[1]!.x);
    expect(new Set(lanes).size).toBe(lanes.length);
  });

  it("marks only the wired holes as connected", () => {
    const card = (key: string) =>
      layout.cards.find((entry) => entry.part.key === key)!;
    expect(card("a:in").outputs[0]!.connected).toBe(true);
    expect(card("a").inputs[0]!.connected).toBe(true);
    expect(card("c").outputs[0]!.connected).toBe(false);
  });
});
