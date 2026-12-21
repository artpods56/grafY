import { describe, expect, it } from "vitest";

import type { ArtifactRef, NodeRegistry, NodeSpec } from "@/lib/api";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  ARTIFACT_VIEWER_NODE_TYPE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import {
  COLLECTION_OPERATOR_ID,
  collectDisabledReason,
} from "../../authoring/collection";
import {
  authoredGraphDocument,
  createSavedGraphRequest,
  type AuthoredGraphDocument,
} from "../../authoring/graph-document";
import { copyNodeSettings } from "../../authoring/node-settings-clipboard";
import { PROJECT_GRAPHS_PLUGIN_SLUG } from "../../authoring/project-graphs";
import { createWorkflowNodeData } from "../../authoring/types";
import type { WorkflowNode } from "../../execution/execution-plan";
import { nodeSpecFixture } from "../../test-fixtures";
import {
  cleanupEligibility,
  collectionDisabledReasonOf,
  collectionSourcesOf,
  collectMenuEntry,
  collectSpecOf,
  countSelected,
  groupingDisabledReasonOf,
  heldSettingsNodeOf,
  selectedArtifactCardsOf,
  selectedCallOf,
  selectedCardIds,
  selectedNodesAreRunnable,
  settingsMenuOf,
} from "./selection-model";

const IMAGE_REF: ArtifactRef = {
  artifact_id: "photo-1",
  artifact_type: "file.png",
  schema_version: 1,
};

function node(
  id: string,
  spec: NodeSpec = nodeSpecFixture({ operator_id: "test.step" }),
  selected = false,
): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(spec),
    selected,
  };
}

function callSpec(graphId: string, title: string): NodeSpec {
  return nodeSpecFixture({
    operator_id: graphId,
    plugin_slug: PROJECT_GRAPHS_PLUGIN_SLUG,
    title,
  });
}

function card(
  id: string,
  patch: Partial<ArtifactViewerNode["data"]> = {},
  selected = true,
): ArtifactViewerNode {
  return {
    id,
    type: ARTIFACT_VIEWER_NODE_TYPE,
    position: { x: 10, y: 20 },
    selected,
    data: { layout: null, mode: null, artifactRef: null, ...patch },
  };
}

function feed(source: string, target: string): ArtifactViewerEdge {
  return {
    id: `${source}->${target}`,
    type: ARTIFACT_VIEWER_EDGE_TYPE,
    source,
    target,
    targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
    data: { sourcePortName: "result" },
  };
}

function layer(
  patch: Partial<ArtifactViewerCanvasState> = {},
): ArtifactViewerCanvasState {
  return {
    views: [],
    nodes: [],
    edges: [],
    bindings: [],
    annotations: [],
    ...patch,
  };
}

function documentOf(
  nodes: AuthoredGraphDocument["nodes"] = [],
): AuthoredGraphDocument {
  return authoredGraphDocument(
    createSavedGraphRequest({
      name: "Workflow",
      nodes,
      edges: [],
      origins: [],
      agents: [],
    }),
  );
}

function savedNode(id: string, operatorId: string, kind = "builtin" as const) {
  return {
    id,
    kind,
    operator_id: operatorId,
    operator_version: 1,
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
    position: { x: 0, y: 0 },
    layout: null,
  };
}

describe("selectedCardIds", () => {
  it("lists nodes, then agents, then cards, then notes", () => {
    const ids = selectedCardIds(
      [node("a", undefined, true), node("b")],
      new Set(["agent-1"]),
      {
        nodes: [card("card-1"), card("card-2", {}, false)],
        annotations: [
          {
            ...card("note-1"),
            selected: true,
          } as unknown as ArtifactViewerCanvasState["annotations"][number],
        ],
      },
    );
    expect(ids).toEqual(["a", "agent-1", "card-1", "note-1"]);
  });

  it("counts only what is held", () => {
    expect(countSelected([card("x"), card("y", {}, false)])).toBe(1);
    expect(countSelected([])).toBe(0);
  });
});

describe("selectedCallOf", () => {
  it("names the one held call node and its callee", () => {
    const call = node("call-1", callSpec("graph-2", "Clean pages"), true);
    expect(selectedCallOf([call, node("other")])).toEqual({
      nodeId: "call-1",
      calleeGraphId: "graph-2",
      calleeName: "Clean pages",
    });
  });

  it("is null for a builtin, for two held nodes, or for none", () => {
    expect(selectedCallOf([node("a", undefined, true)])).toBeNull();
    expect(
      selectedCallOf([
        node("c1", callSpec("g1", "One"), true),
        node("c2", callSpec("g2", "Two"), true),
      ]),
    ).toBeNull();
    expect(selectedCallOf([node("a")])).toBeNull();
  });
});

describe("settings copy and paste", () => {
  const spec = nodeSpecFixture({ operator_id: "test.step" });

  it("only offers the menu for exactly one held node", () => {
    const held = node("a", spec, true);
    expect(heldSettingsNodeOf([held], 1)).toBe(held);
    expect(heldSettingsNodeOf([held], 2)).toBeNull();
  });

  it("explains why nothing can be pasted yet, then allows a fitting paste", () => {
    const held = node("a", spec, true);
    const authoredNodes = documentOf([savedNode("a", "test.step")]).nodes;
    expect(
      settingsMenuOf({
        held,
        authoredNodes,
        copiedSettings: null,
        localAuthoringEnabled: true,
      }),
    ).toEqual({
      canCopy: true,
      canPaste: false,
      pasteTitle: "Copy settings from a node first.",
    });
    const copied = copyNodeSettings(savedNode("b", "test.step"));
    const menu = settingsMenuOf({
      held,
      authoredNodes,
      copiedSettings: copied,
      localAuthoringEnabled: true,
    });
    expect(menu?.canCopy).toBe(true);
    // An empty schema takes nothing from the copy.
    expect(menu?.pasteTitle).toBe(
      "Nothing in the copied settings fits this node.",
    );
  });

  it("hides the menu for a node the document no longer holds", () => {
    expect(
      settingsMenuOf({
        held: node("gone", spec, true),
        authoredNodes: documentOf([]).nodes,
        copiedSettings: null,
        localAuthoringEnabled: true,
      }),
    ).toBeNull();
    expect(
      settingsMenuOf({
        held: null,
        authoredNodes: [],
        copiedSettings: null,
        localAuthoringEnabled: true,
      }),
    ).toBeNull();
  });
});

describe("selectedNodesAreRunnable", () => {
  it("ignores unselected nodes and rejects an unsupported held one", () => {
    const broken = node("broken", undefined, true);
    broken.data = {
      ...broken.data,
      compatibility: {
        status: "unsupported",
        issues: ["gone"],
        inputs: [],
        outputs: [],
        persistedNode: savedNode("broken", "test.step"),
      },
    };
    expect(selectedNodesAreRunnable([node("a", undefined, true)])).toBe(true);
    expect(selectedNodesAreRunnable([{ ...broken, selected: false }])).toBe(
      true,
    );
    expect(selectedNodesAreRunnable([broken])).toBe(false);
  });
});

describe("collecting held cards", () => {
  const collect = nodeSpecFixture({ operator_id: COLLECTION_OPERATOR_ID });
  const registry = { nodes: [collect] } as unknown as NodeRegistry;

  it("finds the collection operator in the registry", () => {
    expect(collectSpecOf(registry)).toBe(collect);
    expect(collectSpecOf(undefined)).toBeNull();
  });

  it("reads output-fed and Library cards as sources, and skips the rest", () => {
    const viewers = layer({
      nodes: [
        card("from-output", { mode: "artifact" }),
        card("from-library", { artifactRef: IMAGE_REF }),
        card("empty"),
        card("not-held", { artifactRef: IMAGE_REF }, false),
      ],
      edges: [feed("producer", "from-output")],
    });
    expect(collectionSourcesOf(viewers)).toEqual([
      {
        kind: "output",
        cardId: "from-output",
        position: { x: 10, y: 20 },
        sourceNodeId: "producer",
        sourcePortName: "result",
      },
      {
        kind: "library",
        cardId: "from-library",
        position: { x: 10, y: 20 },
        value: IMAGE_REF,
      },
    ]);
  });

  it("explains a mixed or wired selection before asking the operator", () => {
    const viewers = layer({
      nodes: [
        card("one", { artifactRef: IMAGE_REF }),
        card("two", { artifactRef: { ...IMAGE_REF, artifact_id: "photo-2" } }),
      ],
    });
    const sources = collectionSourcesOf(viewers);
    const base = {
      collectSpec: collect,
      sources,
      origins: [],
      bindings: [],
      nodes: [],
    };
    expect(
      collectionDisabledReasonOf({
        ...base,
        collectSpec: null,
        selectedCount: 2,
      }),
    ).toBeNull();
    expect(collectionDisabledReasonOf({ ...base, selectedCount: 3 })).toBe(
      "Select only artifacts to collect.",
    );
    expect(
      collectionDisabledReasonOf({
        ...base,
        selectedCount: 2,
        bindings: [
          {
            id: "link",
            sourceViewerId: "one",
            targetViewerId: "elsewhere",
          } as unknown as ArtifactViewerCanvasState["bindings"][number],
        ],
      }),
    ).toBe("Disconnect what these artifacts feed before collecting them.");
    expect(collectionDisabledReasonOf({ ...base, selectedCount: 2 })).toBe(
      collectDisabledReason(sources, []),
    );
  });

  it("asks for a run before a sequence of unknown values", () => {
    const viewers = layer({
      nodes: [card("from-output", { mode: "artifact" })],
    });
    const selectedViewerCards = viewers.nodes;
    expect(
      groupingDisabledReasonOf({
        selectedCount: 2,
        selectedViewerCards,
        selectedArtifactCards: [],
        artifactViewers: viewers,
        origins: [],
      }),
    ).toBe("Select only artifacts to collect.");
    expect(
      groupingDisabledReasonOf({
        selectedCount: 1,
        selectedViewerCards,
        selectedArtifactCards: selectedArtifactCardsOf(viewers, []),
        artifactViewers: viewers,
        origins: [],
      }),
    ).toBe("Run the producing node first, so its artifact is known.");
  });

  it("knows a held Library card's value", () => {
    const viewers = layer({ nodes: [card("lib", { artifactRef: IMAGE_REF })] });
    expect(selectedArtifactCardsOf(viewers, [])).toEqual([
      { node: viewers.nodes[0], value: IMAGE_REF },
    ]);
  });
});

describe("collectMenuEntry", () => {
  const collect = nodeSpecFixture({ operator_id: COLLECTION_OPERATOR_ID });
  const base = {
    collectSpec: null,
    collectionSourceCount: 0,
    collectionDisabledReason: null,
    collectsIntoSequence: false,
    sequenceValuesKnown: false,
    sequenceArtifactCount: 0,
    groupingDisabledReason: null,
    localAuthoringEnabled: true,
  };

  it("offers a collection for two or more sources", () => {
    expect(
      collectMenuEntry({
        ...base,
        collectSpec: collect,
        collectionSourceCount: 1,
      }),
    ).toBeNull();
    expect(
      collectMenuEntry({
        ...base,
        collectSpec: collect,
        collectionSourceCount: 2,
        collectionDisabledReason: "Not yet.",
      }),
    ).toEqual({ disabled: true, title: "Not yet." });
    expect(
      collectMenuEntry({
        ...base,
        collectSpec: collect,
        collectionSourceCount: 2,
      }),
    ).toEqual({ disabled: false, title: undefined });
  });

  it("falls back to a sequence without the operator", () => {
    expect(collectMenuEntry(base)).toBeNull();
    expect(
      collectMenuEntry({
        ...base,
        collectsIntoSequence: true,
        sequenceValuesKnown: true,
        sequenceArtifactCount: 1,
      }),
    ).toEqual({ disabled: false, title: "Put this artifact in a sequence" });
    expect(
      collectMenuEntry({
        ...base,
        collectsIntoSequence: true,
        sequenceValuesKnown: true,
        sequenceArtifactCount: 3,
      })?.title,
    ).toBe("Collect 3 selected artifacts into an ordered sequence");
    expect(collectMenuEntry({ ...base, collectsIntoSequence: true })).toEqual({
      disabled: true,
      title: "Select artifacts of the same type to collect",
    });
  });
});

describe("cleanupEligibility", () => {
  const ready = {
    registryReady: true,
    canvasReady: true,
    localAuthoringEnabled: true,
    running: false,
    foregroundCardCount: 2,
    selectedForegroundCount: 2,
  };

  it.each([false, true])(
    "allows cleanup on an editable canvas (running=%s)",
    (running) => {
      const eligibility = cleanupEligibility({ ...ready, running });

      expect(eligibility).toEqual({
        canCleanUpCanvas: true,
        canTidySelection: true,
      });
    },
  );

  it.each([
    { localAuthoringEnabled: false },
    { registryReady: false },
    { canvasReady: false },
  ])("requires an editable, ready canvas during a Run (%o)", (guard) => {
    const eligibility = cleanupEligibility({
      ...ready,
      running: true,
      ...guard,
    });

    expect(eligibility).toEqual({
      canCleanUpCanvas: false,
      canTidySelection: false,
    });
  });

  it("checks canvas and selection sizes independently", () => {
    expect(
      cleanupEligibility({ ...ready, selectedForegroundCount: 1 }),
    ).toEqual({ canCleanUpCanvas: true, canTidySelection: false });
    expect(cleanupEligibility({ ...ready, foregroundCardCount: 0 })).toEqual({
      canCleanUpCanvas: false,
      canTidySelection: true,
    });
  });
});
