import { describe, expect, it } from "vitest";

import type { Port } from "@/lib/api";

import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
} from "../../authoring/project-graphs";
import {
  createWorkflowNodeData,
  type WorkflowNode,
} from "../../authoring/types";
import { nodeSpecFixture } from "../../test-fixtures";
import type { ReviewableOutput } from "../review/reviewable";
import {
  decisionQueueNodeIdOf,
  openFlowPaneIdOf,
  resolveDefaultStageEntry,
  resolveSelectionReviewTarget,
  stageFreshnessPanes,
} from "./stage-entry-model";
import type { PaneSourceOption } from "./pane-source-options";
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "./stage-sources";
import type { PaneSource, StageView } from "./stage-types";

const output = (nodeId: string, port: string): ReviewableOutput => ({
  nodeId,
  port,
  stepTitle: `Step ${nodeId}`,
  outputTitle: port,
});

function step(
  id: string,
  operatorId: string,
  role?: "operator" | "provider",
): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(
      nodeSpecFixture({ operator_id: operatorId, ...(role ? { role } : {}) }),
    ),
  };
}

/** A provider whose every output is a service port. */
function serviceProvider(id: string): WorkflowNode {
  const servicePort = {
    name: "chat",
    title: "Chat",
    direction: "output",
    kind: "service",
    artifact_type: null,
    service_contracts: [{ id: "llm.chat", version: 1 }],
    service_features: [],
    shape: "one",
    accepted_shapes: ["one"],
  } as unknown as Port;
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(
      nodeSpecFixture({
        operator_id: "llm.chat",
        role: "operator",
        outputs: [servicePort],
      }),
    ),
  };
}

function card(
  id: string,
  artifactRef: ArtifactViewerNode["data"]["artifactRef"] = null,
): ArtifactViewerNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: { layout: null, mode: null, artifactRef },
  };
}

const REF = {
  artifact_id: "a1",
  artifact_type: "scalar.text",
  schema_version: 1,
};

function feed(
  id: string,
  source: string,
  target: string,
  port?: string,
): ArtifactViewerEdge {
  return {
    id,
    source,
    target,
    data: port ? { sourcePortName: port } : undefined,
  };
}

function viewOf(
  panes: Record<string, PaneSource>,
  coordinator: StageView["coordinator"] = null,
): StageView {
  const paneIds = Object.keys(panes);
  return {
    id: "v",
    root: { kind: "leaf", paneId: paneIds[0] ?? "p0" },
    panes: Object.fromEntries(
      paneIds.map((id) => [id, { id, source: panes[id]! }]),
    ),
    activePaneId: paneIds[0] ?? "p0",
    maximizedPaneId: null,
    coordinator,
  };
}

const noStored = () => false;

describe("resolveDefaultStageEntry", () => {
  it("opens a sequence review of the first reviewable output when nothing was reviewed", () => {
    expect(
      resolveDefaultStageEntry({
        reviewOutputs: [output("n1", "text"), output("n2", "table")],
        lastReviewed: null,
        hasStoredResult: noStored,
        viewers: [card("c1", REF)],
        nodes: [step("n1", "text.join")],
      }),
    ).toEqual({ kind: "sequence-review", nodeId: "n1", port: "text" });
  });

  it("returns to the last reviewed output while it is still there", () => {
    expect(
      resolveDefaultStageEntry({
        reviewOutputs: [output("n1", "text"), output("n2", "table")],
        lastReviewed: { nodeId: "n2", port: "table" },
        hasStoredResult: noStored,
        viewers: [],
        nodes: [],
      }),
    ).toEqual({ kind: "sequence-review", nodeId: "n2", port: "table" });
  });

  it("falls back to the first output with a stored result, else the first output", () => {
    const base = {
      reviewOutputs: [output("n1", "text"), output("n2", "table")],
      viewers: [],
      nodes: [],
    };
    expect(
      resolveDefaultStageEntry({
        ...base,
        lastReviewed: { nodeId: "gone", port: "text" },
        hasStoredResult: (id) => id === "n2",
      }),
    ).toEqual({ kind: "sequence-review", nodeId: "n2", port: "table" });
    expect(
      resolveDefaultStageEntry({
        ...base,
        lastReviewed: { nodeId: "gone", port: "text" },
        hasStoredResult: noStored,
      }),
    ).toEqual({ kind: "sequence-review", nodeId: "n1", port: "text" });
  });

  it("opens the first card that holds artifacts, else the first card", () => {
    const entry = (viewers: ArtifactViewerNode[]) =>
      resolveDefaultStageEntry({
        reviewOutputs: [],
        lastReviewed: null,
        hasStoredResult: noStored,
        viewers,
        nodes: [step("n1", "text.join")],
      });
    // The first card with artifacts wins, even when a later card also has one.
    expect(
      entry([card("empty"), card("full", REF), card("full2", REF)]),
    ).toEqual({ kind: "single", source: { kind: "card", cardId: "full" } });
    // No card holds artifacts: the first card still opens.
    expect(entry([card("empty"), card("empty2")])).toEqual({
      kind: "single",
      source: { kind: "card", cardId: "empty" },
    });
  });

  it("opens the first Stage-openable step, skipping providers and graph boundaries", () => {
    expect(
      resolveDefaultStageEntry({
        reviewOutputs: [],
        lastReviewed: null,
        hasStoredResult: noStored,
        viewers: [],
        nodes: [
          step("in", GRAPH_INPUT_OPERATOR_ID),
          step("out", GRAPH_OUTPUT_OPERATOR_ID),
          step("provider", "llm.chat", "provider"),
          serviceProvider("svc"),
          step("real", "text.join"),
        ],
      }),
    ).toEqual({ kind: "single", source: { kind: "node", nodeId: "real" } });
  });

  it("falls back to the empty review when the Graph has neither", () => {
    expect(
      resolveDefaultStageEntry({
        reviewOutputs: [],
        lastReviewed: null,
        hasStoredResult: noStored,
        viewers: [],
        nodes: [step("in", GRAPH_INPUT_OPERATOR_ID), serviceProvider("svc")],
      }),
    ).toEqual({ kind: "empty-review" });
  });
});

describe("resolveSelectionReviewTarget", () => {
  const isDecisionStep = (id: string) => id === "decide";
  const reviewOutputs = [output("step1", "text")];
  const isReviewable = (nodeId: string, port: string) =>
    reviewOutputs.some((o) => o.nodeId === nodeId && o.port === port);

  const base = {
    isDecisionStep,
    reviewOutputs,
    isReviewable,
    viewerEdges: [] as ArtifactViewerEdge[],
  };

  it("returns null when nothing or more than one card is selected", () => {
    expect(
      resolveSelectionReviewTarget({ ...base, selectedNodeIds: [] }),
    ).toBeNull();
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["a", "b"],
      }),
    ).toBeNull();
  });

  it("opens the decision queue of a selected decision step", () => {
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["decide"],
      }),
    ).toEqual({ kind: "decision-queue", nodeId: "decide" });
  });

  it("opens the sequence review of the selected step's own output", () => {
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["step1"],
        viewerEdges: [feed("e1", "other", "step1", "text")],
      }),
    ).toEqual({ kind: "sequence", nodeId: "step1", port: "text" });
  });

  it("follows the card's feed to the decision step that made it", () => {
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["card1"],
        viewerEdges: [feed("e1", "decide", "card1", "resolved")],
      }),
    ).toEqual({ kind: "decision-queue", nodeId: "decide" });
  });

  it("follows the card's feed to a reviewable output", () => {
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["card1"],
        viewerEdges: [feed("e1", "step1", "card1", "text")],
      }),
    ).toEqual({ kind: "sequence", nodeId: "step1", port: "text" });
  });

  it("returns null when the feed has no port, is not reviewable, or is absent", () => {
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["card1"],
        viewerEdges: [feed("e1", "step1", "card1")],
      }),
    ).toBeNull();
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["card1"],
        viewerEdges: [feed("e1", "step1", "card1", "other")],
      }),
    ).toBeNull();
    expect(
      resolveSelectionReviewTarget({
        ...base,
        selectedNodeIds: ["card1"],
        viewerEdges: [],
      }),
    ).toBeNull();
  });

  it("recognises a decision step through the same operator-id predicate Workbench uses", () => {
    const nodes = [step("decide", TABLE_APPLY_DECISIONS_OPERATOR_ID)];
    const isDecisionStep = (nodeId: string) =>
      nodes.some(
        (node) =>
          node.id === nodeId &&
          node.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID,
      );
    expect(
      resolveSelectionReviewTarget({
        ...base,
        isDecisionStep,
        selectedNodeIds: ["decide"],
      }),
    ).toEqual({ kind: "decision-queue", nodeId: "decide" });
    expect(
      resolveSelectionReviewTarget({
        ...base,
        isDecisionStep,
        selectedNodeIds: ["card1"],
        viewerEdges: [feed("e1", "decide", "card1", "resolved")],
      }),
    ).toEqual({ kind: "decision-queue", nodeId: "decide" });
  });
});

describe("decisionQueueNodeIdOf", () => {
  it("is null without a view or without a queue pane", () => {
    expect(decisionQueueNodeIdOf(null)).toBeNull();
    expect(
      decisionQueueNodeIdOf(viewOf({ p0: { kind: "card", cardId: "c" } })),
    ).toBeNull();
  });

  it("names the queue pane's node when there is no coordinator", () => {
    expect(
      decisionQueueNodeIdOf(
        viewOf({ p0: { kind: "decision-queue", nodeId: "decide" } }),
      ),
    ).toBe("decide");
  });

  it("prefers the coordinator's node when it is a decision queue", () => {
    expect(
      decisionQueueNodeIdOf(
        viewOf(
          { p0: { kind: "decision-queue", nodeId: "pane-queue" } },
          { kind: "decision-queue", nodeId: "coordinator-queue" },
        ),
      ),
    ).toBe("coordinator-queue");
  });

  it("falls back to the pane's node under another coordinator kind", () => {
    expect(
      decisionQueueNodeIdOf(
        viewOf(
          { p0: { kind: "decision-queue", nodeId: "pane-queue" } },
          {
            kind: "sequence-review",
            nodeId: "n",
            port: "text",
            itemIndex: 0,
            compare: null,
            history: null,
          },
        ),
      ),
    ).toBe("pane-queue");
  });
});

describe("openFlowPaneIdOf", () => {
  it("is null without a view or a flow pane", () => {
    expect(openFlowPaneIdOf(null)).toBeNull();
    expect(openFlowPaneIdOf(viewOf({ p0: { kind: "flow" } }))).toBe("p0");
    expect(
      openFlowPaneIdOf(
        viewOf({ p0: { kind: "card", cardId: "c" }, p1: { kind: "flow" } }),
      ),
    ).toBe("p1");
    expect(
      openFlowPaneIdOf(viewOf({ p0: { kind: "node", nodeId: "n" } })),
    ).toBeNull();
  });
});

describe("stageFreshnessPanes", () => {
  const options: PaneSourceOption[] = [
    {
      id: "output:n1:text",
      group: "outputs",
      mark: { kind: "artifact", artifactTypeId: null },
      label: "Writer · text",
      source: { kind: "output", nodeId: "n1", port: "text" },
    },
    {
      id: "card:c1",
      group: "cards",
      mark: { kind: "artifact", artifactTypeId: null },
      label: "Odczyty",
      source: { kind: "card", cardId: "c1" },
    },
  ];

  it("is empty without a view", () => {
    expect(stageFreshnessPanes(null, [], options)).toEqual([]);
  });

  it("names an output pane by its node and picker label", () => {
    const view = viewOf({ p0: { kind: "output", nodeId: "n1", port: "text" } });
    expect(stageFreshnessPanes(view, [], options)).toEqual([
      { nodeId: "n1", title: "Writer · text" },
    ]);
  });

  it("reads a card pane's node from the edge that feeds the card", () => {
    const view = viewOf({ p0: { kind: "card", cardId: "c1" } });
    expect(
      stageFreshnessPanes(view, [feed("e1", "n1", "c1", "text")], options),
    ).toEqual([{ nodeId: "n1", title: "Odczyty" }]);
  });

  it("skips panes with no feeding node, no picker label, or a non-result source", () => {
    const view = viewOf({
      p0: { kind: "card", cardId: "unfed" },
      p1: { kind: "output", nodeId: "n9", port: "text" },
      p2: { kind: "flow" },
      p3: { kind: "node", nodeId: "n1" },
    });
    expect(stageFreshnessPanes(view, [], options)).toEqual([]);
  });

  it("keeps pane order", () => {
    const view = viewOf({
      p0: { kind: "card", cardId: "c1" },
      p1: { kind: "output", nodeId: "n1", port: "text" },
    });
    expect(
      stageFreshnessPanes(view, [feed("e1", "n1", "c1", "text")], options),
    ).toEqual([
      { nodeId: "n1", title: "Odczyty" },
      { nodeId: "n1", title: "Writer · text" },
    ]);
  });
});
