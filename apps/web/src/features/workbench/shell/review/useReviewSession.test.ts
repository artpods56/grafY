import { describe, expect, it } from "vitest";

import type { ArtifactTypeSpec } from "@/lib/api";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import { graphReviewableOutputs, reviewableSteps } from "./useReviewSession";

const TYPES = [
  { key: { id: "table.data", schema_version: 1 }, preview_kind: "table" },
] as unknown as ArtifactTypeSpec[];

function port(
  name: string,
  direction: "input" | "output",
): ReturnType<typeof artifactPortFixture> {
  return artifactPortFixture({
    name,
    direction,
    artifact_type: { id: "table.data", schema_version: 1 },
  });
}

function step(
  id: string,
  operatorId: string,
  outputs: readonly string[],
): WorkflowNode {
  const spec = nodeSpecFixture({
    operator_id: operatorId,
    title: `“${id}”`,
    inputs: [port("items", "input")],
    outputs: outputs.map((name) => port(name, "output")),
  });
  return { id, position: { x: 0, y: 0 }, data: createWorkflowNodeData(spec) };
}

function edge(
  source: string,
  sourcePort: string,
  target: string,
): WorkflowEdge {
  return {
    id: `e-${source}`,
    source,
    sourcePort,
    target,
    targetPort: "items",
    data: { enabled: true, collectionMode: "direct", conversionPath: [] },
  };
}

const TABLE = step("table", "table.import", ["table"]);
const QUEUE = step("decide", "table.apply_decisions", [
  "resolved",
  "decisions",
]);
const EDGES = [edge("table", "table", "decide")];

describe("graphReviewableOutputs", () => {
  it("keeps an ordinary step's table reviewable", () => {
    expect(graphReviewableOutputs([TABLE], [], TYPES)).toEqual([
      {
        nodeId: "table",
        port: "table",
        stepTitle: "“table”",
        outputTitle: "table",
      },
    ]);
  });

  it("never offers a decision queue's own outputs to Review", () => {
    const outputs = graphReviewableOutputs([QUEUE, TABLE], EDGES, TYPES);
    expect(outputs.map((output) => `${output.nodeId}@${output.port}`)).toEqual([
      "table@table",
    ]);
  });

  it("still lists the queue as a step, so the Runs panel reports it ran", () => {
    expect(
      reviewableSteps([QUEUE, TABLE], EDGES).map((stepRow) => stepRow.id),
    ).toEqual(["table", "decide"]);
  });
});
