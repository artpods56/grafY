// @vitest-environment jsdom

import { act } from "react";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import type { NodeSpec, Port } from "@/lib/api";
import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import { useWorkbenchAuthoringReducer } from "../authoring/useWorkbenchAuthoringReducer";
import {
  ARTIFACT_CARD_EDGE_TYPE,
  ARTIFACT_CARD_NODE_TYPE,
  presentationFromCardLayer,
  type ArtifactCardCanvasState,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "../artifacts/card-presentation";
import { createWorkflowNodeData, type WorkflowEdge } from "../authoring/types";
import {
  authoredGraphDocument,
  createGraphDraft,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "../authoring/graph-document";
import {
  COLLECTION_OPERATOR_ID,
  COLLECTION_PORT,
} from "../authoring/collection";
import type { WorkflowNode } from "../execution/execution-plan";
import { useArtifactCardCommands } from "./workbench-artifact-cards";
import { useCanvasSelection } from "../authoring/workbench-canvas-selection";
import {
  useCardLayerCommands,
  useCardLayerState,
  type CardLayerRoomSync,
} from "./workbench-card-layer";
import type { WorkbenchRoomCommandSync } from "../authoring/workbench-authoring-commands";

const IMAGE = { id: "file.png", schema_version: 1 };

function spec(
  operator_id: string,
  inputs: Port[],
  outputs: Port[],
  title = operator_id,
): NodeSpec {
  return nodeSpecFixture({
    operator_id,
    title,
    description: title,
    inputs,
    outputs,
  });
}

const collectSpec = spec(
  COLLECTION_OPERATOR_ID,
  [
    artifactPortFixture({
      name: COLLECTION_PORT,
      title: "items",
      direction: "input",
      artifact_type: null,
      artifact_type_variable: "T",
      accepted_shapes: ["one", "many"],
      instance_plugs: true,
      variadic: true,
    }),
  ],
  [
    artifactPortFixture({
      name: COLLECTION_PORT,
      title: "items",
      direction: "output",
      artifact_type: null,
      artifact_type_variable: "T",
      shape: "many",
    }),
  ],
  "Collect",
);

const resizeSpec = spec(
  "image.resize",
  [],
  [
    artifactPortFixture({
      name: "image",
      title: "Resized",
      direction: "output",
      artifact_type: IMAGE,
    }),
  ],
  "Resize image",
);

function collectionNode(): WorkflowNode {
  const data = createWorkflowNodeData(collectSpec, [
    { id: "member-1", port: COLLECTION_PORT },
    { id: "member-2", port: COLLECTION_PORT },
  ]);
  data.artifactTypeBindings = { T: IMAGE };
  return {
    id: "collection",
    position: { x: 0, y: 0 },
    data,
  };
}

function producerNode(): WorkflowNode {
  return {
    id: "resize",
    position: { x: 0, y: 300 },
    data: createWorkflowNodeData(resizeSpec, []),
  };
}

/** A member of the collection, fed by `resize`'s output into one of its plugs. */
function memberEdge(plugId: string): WorkflowEdge {
  const itemsPort = collectSpec.inputs[0]!;
  const sourcePort = resizeSpec.outputs[0]!;
  return {
    id: `resize->${plugId}`,
    source: "resize",
    sourcePort: sourcePort.name,
    target: "collection",
    targetPort: itemsPort.name,
    targetPlug: plugId,
    data: { enabled: true, collectionMode: "direct", conversionPath: [] },
  };
}

function card(id: string): ArtifactCardNode {
  return {
    id,
    type: ARTIFACT_CARD_NODE_TYPE,
    position: { x: 600, y: 0 },
    data: { layout: null, mode: null, artifactRef: null },
  };
}

/** A card showing the collection's own output: its link is sourced from that node. */
function cards(): ArtifactCardCanvasState {
  const edge: ArtifactCardEdge = {
    id: "edge-collection-card",
    type: ARTIFACT_CARD_EDGE_TYPE,
    source: "collection",
    target: "card-fed-by-collection",
    targetHandle: "card-input",
    data: { sourcePortName: COLLECTION_PORT },
  };
  return {
    views: [],
    nodes: [{ ...card("card-fed-by-collection"), selected: true }],
    edges: [edge],
    bindings: [],
    annotations: [],
  };
}

function initialDocument(): AuthoredGraphDocument {
  return authoredGraphDocument(
    createGraphDraft({
      name: "Collection feeding a card",
      nodes: [
        {
          id: "collection",
          kind: "builtin",
          operator_id: COLLECTION_OPERATOR_ID,
          operator_version: 1,
          config: {},
          input_plugs: [
            { id: "member-1", port: COLLECTION_PORT },
            { id: "member-2", port: COLLECTION_PORT },
          ],
          artifact_type_bindings: [{ variable: "T", artifact_type: IMAGE }],
          position: { x: 0, y: 0 },
          layout: null,
        },
        {
          id: "resize",
          kind: "builtin",
          operator_id: "image.resize",
          operator_version: 1,
          config: {},
          input_plugs: [],
          artifact_type_bindings: [],
          position: { x: 0, y: 300 },
          layout: null,
        },
      ],
      edges: [],
      origins: [],
      agents: [],
    }),
  );
}

type Harness = {
  /** Links the room refused because their source node was gone from its head. */
  refused: string[];
  document: AuthoredGraphDocument;
  roomNodeIdsAtPublication: string[][];
  /** The nodes the canvas still holds, so a selection hand-off is visible. */
  selectedNodeIds: string[];
  ungroupCollection: (nodeId: string) => void;
  cards: ArtifactCardCanvasState;
};

/**
 * Ungrouping touches three hooks at once: the card command, the committed card layer,
 * and the command path that prunes it. Only their combination shows what the room is
 * asked to accept, so this mounts all three and stops at a fake room that applies the
 * server's rule — a card link must name a node the head still holds.
 */
async function mount() {
  const refused: string[] = [];
  const roomNodeIdsAtPublication: string[][] = [];
  const baseDocument = initialDocument();
  let latest: Harness | null = null;

  function HarnessComponent() {
    const [cardsState, setCardLayer, cardLayerRef] = useCardLayerState(cards);

    const roomNodeIds = React.useRef(
      new Set(baseDocument.nodes.map((node) => node.id)),
    );
    const localAuthoringEnabledRef = React.useRef(true);
    const localAuthoringBlockedMessageRef = React.useRef(
      "Wait for the running operation to finish.",
    );
    const artifactCardActivityRevisionRef = React.useRef(0);
    const [, setRunErrorState] = React.useState<string | null>(null);
    const [, setArtifactCardActivities] = React.useState({});

    const roomCommandSyncRef = React.useRef<WorkbenchRoomCommandSync>({
      submitLocal: (commands: readonly GraphCommand[]) => {
        // The room has accepted the removal by the time it reads the next
        // presentation, so its head no longer holds those nodes.
        for (const command of commands) {
          if (command.kind !== "remove_nodes") continue;
          for (const nodeId of command.node_ids)
            roomNodeIds.current.delete(nodeId);
        }
      },
    });
    const presentationRoomSyncRef = React.useRef<CardLayerRoomSync>({
      submitReplace: (state) => {
        roomNodeIdsAtPublication.push([...roomNodeIds.current]);
        const presentation = presentationFromCardLayer(state);
        for (const link of presentation.links) {
          if (!roomNodeIds.current.has(link.source_node_id)) {
            refused.push(link.source_node_id);
          }
        }
      },
    });

    const {
      applyAuthoringCommands,
      authoredDocument,
      authoredDocumentRef,
      replaceDocument,
      selectedNodeIdSet,
      setSelectedNodeIdSet,
      setSelectedEdgeIdSet,
    } = useWorkbenchAuthoringReducer({
      localAuthoringBlockedMessageRef,
      localAuthoringEnabledRef,
      roomCommandSyncRef,
      setCardLayer,
      setRunError: setRunErrorState,
    });
    React.useLayoutEffect(() => {
      replaceDocument(baseDocument);
      setSelectedNodeIdSet(new Set(["collection"]));
    }, [replaceDocument, setSelectedNodeIdSet]);

    const { commitCardLayer } = useCardLayerCommands({
      cardLayer: cardsState,
      cardLayerRef,
      artifactCardActivityRevisionRef,
      applyAuthoringCommands,
      authoredDocumentRef,
      localAuthoringBlockedMessageRef,
      localAuthoringEnabledRef,
      presentationRoomSyncRef,
      setArtifactCardActivities,
      setCardLayer,
      setRunError: setRunErrorState,
    });

    const { ungroupCollection } = useArtifactCardCommands({
      applyAuthoringCommands,
      cardLayer: cardsState,
      authoredDocumentRef,
      commitCardLayer,
      groupingDisabledReason: null,
      localAuthoringEnabled: true,
      selection: useCanvasSelection({
        setCardLayer,
        setSelectedEdgeIdSet,
        setSelectedNodeIdSet,
      }),
      collection: {
        spec: collectSpec,
        disabledReason: null,
        sources: [],
        nodes: [collectionNode(), producerNode()],
        edges: [memberEdge("member-1"), memberEdge("member-2")],
        onCollected: () => {},
      },
    });

    latest = {
      refused,
      document: authoredDocument,
      roomNodeIdsAtPublication,
      selectedNodeIds: [...selectedNodeIdSet],
      ungroupCollection,
      cards: cardsState,
    };
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(React.createElement(HarnessComponent));
  });

  return {
    read(): Harness {
      if (!latest) throw new Error("harness did not render");
      return latest;
    },
    ungroup: () =>
      act(async () => {
        latest?.ungroupCollection("collection");
      }),
    unmount: () => root.unmount(),
  };
}

describe("ungrouping a collection that feeds a card", () => {
  it("retires the card link before the room is asked to accept it", async () => {
    const view = await mount();

    await view.ungroup();

    const harness = view.read();
    expect(harness.document.nodes.map((node) => node.id)).toEqual(["resize"]);
    expect(harness.cards.edges.map((edge) => edge.source)).not.toContain(
      "collection",
    );
    // Every presentation the room was handed named only nodes its head still held.
    expect(harness.refused).toEqual([]);
    expect(harness.roomNodeIdsAtPublication).toEqual([["resize"]]);
    view.unmount();
  });

  it("wires the cards the collection ungroups into to the node that fed it", async () => {
    const view = await mount();

    await view.ungroup();

    const harness = view.read();
    expect(harness.cards.nodes).toHaveLength(3); // the card that was there, plus two members
    expect(harness.cards.edges.map((edge) => edge.source)).toEqual([
      "resize",
      "resize",
    ]);
    expect(harness.cards.edges.map((edge) => edge.target)).toEqual(
      harness.cards.nodes.slice(1).map((node) => node.id),
    );
    view.unmount();
  });

  it("hands the selection to the cards and lets go of the collection it removed", async () => {
    const view = await mount();
    expect(view.read().selectedNodeIds).toEqual(["collection"]);
    expect(view.read().cards.nodes[0]?.selected).toBe(true);

    await view.ungroup();

    const harness = view.read();
    // Only the cards are held: the node that was collected is gone, and a person
    // who drags one card does not drag the old selection along with it.
    expect(harness.selectedNodeIds).toEqual([]);
    expect(harness.cards.nodes.map((node) => node.selected)).toEqual([
      false,
      true,
      true,
    ]);
    view.unmount();
  });
});
