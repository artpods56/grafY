// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it } from "vitest";

import type { NodeRegistry, NodeSpec, Port, SavedGraphAgent } from "@/lib/api";
import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_NODE_TYPE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
} from "../artifacts/artifact-viewer";
import {
  authoredGraphDocument,
  createSavedGraphRequest,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "./graph-document";
import type { NodeOverlays } from "./graph-document-adapter";
import { useWorkbenchAuthoringReducer } from "./useWorkbenchAuthoringReducer";
import {
  AuthoringCommitError,
  type AuthoringCommitResult,
  type WorkbenchRoomCommandSync,
} from "./workbench-authoring-commands";
import {
  initialWorkbenchAuthoringState,
  workbenchAuthoringReducer,
  type WorkbenchAuthoringAction,
  type WorkbenchAuthoringState,
} from "./workbench-authoring-reducer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type State = WorkbenchAuthoringState;
type Action = WorkbenchAuthoringAction;

const reducer = workbenchAuthoringReducer;
const BLOCKED = "Editing is paused.";

const idleOverlay: NodeOverlays[string] = {
  run: null,
  execution: { status: "idle" },
  progress: null,
};

function savedNode(id: string) {
  return {
    id,
    kind: "builtin" as const,
    operator_id: `test.${id}`,
    operator_version: 1,
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
    position: { x: 0, y: 0 },
    layout: null,
  };
}

function agent(id: string): SavedGraphAgent {
  return {
    id,
    name: id,
    instructions: "",
    context: [],
    tools: [],
    width: 360,
    height: 480,
  };
}

function savedConnection(
  id: string,
  fromNode: string,
  fromPort: string,
  toNode: string,
  toPort: string,
): AuthoredGraphDocument["edges"][number] {
  return {
    id,
    enabled: true,
    from_node: fromNode,
    from_port: fromPort,
    to_node: toNode,
    to_port: toPort,
    to_plug: null,
    collection_mode: "map",
    projection: null,
    route_offset: null,
    conversion_path: [],
  };
}

function documentWith(
  input: Partial<AuthoredGraphDocument> & { name?: string } = {},
): AuthoredGraphDocument {
  return authoredGraphDocument(
    createSavedGraphRequest({
      name: input.name ?? "Workflow",
      nodes: input.nodes ?? [savedNode("alpha"), savedNode("beta")],
      edges: input.edges ?? [],
      origins: input.origins ?? [],
      agents: input.agents ?? [],
    }),
  );
}

function portSpec(
  direction: "input" | "output",
  name: string,
  artifactId: string,
  shape: "one" | "many" = "one",
): Port {
  return {
    accepted_shapes: [shape],
    artifact_type: { id: artifactId, schema_version: 1 },
    direction,
    instance_plugs: false,
    kind: "artifact",
    name,
    required: true,
    shape,
    variadic: false,
  };
}

function stepSpec(
  operatorId: string,
  inputs: readonly Port[],
  outputs: readonly Port[],
): NodeSpec {
  return {
    pack_slugs: [],
    task_slugs: [],
    role: "operator",
    operator_id: operatorId,
    operator_version: 1,
    plugin_slug: "test",
    origin: "builtin",
    title: operatorId,
    description: operatorId,
    catalog_visible: true,
    runnable: true,
    config_schema: {},
    input_schema: {},
    output_schema: {},
    inputs: [...inputs],
    outputs: [...outputs],
  };
}

function mappedStepRegistry(): NodeRegistry {
  return {
    areas: [],
    tasks: [],
    packs: [],
    plugins: [],
    artifact_types: [],
    artifact_conversions: [],
    nodes: [
      stepSpec("test.pages", [], [portSpec("output", "items", "page", "many")]),
      stepSpec(
        "test.ocr",
        [portSpec("input", "document", "page")],
        [
          portSpec("output", "markdown", "markdown"),
          portSpec("output", "regions", "boxes"),
        ],
      ),
      stepSpec(
        "test.boxes",
        [
          portSpec("input", "image", "page"),
          portSpec("input", "regions", "boxes"),
        ],
        [portSpec("output", "image", "page")],
      ),
    ],
  };
}

function mappedStepDocument(): AuthoredGraphDocument {
  return documentWith({
    name: "Readings",
    nodes: [savedNode("pages"), savedNode("ocr"), savedNode("boxes")],
    edges: [
      savedConnection("feed", "pages", "items", "ocr", "document"),
      savedConnection("page", "pages", "items", "boxes", "image"),
      savedConnection("reading", "ocr", "regions", "boxes", "regions"),
    ],
  });
}

function freshState(patch: Partial<State> = {}): State {
  return { ...initialWorkbenchAuthoringState(), ...patch };
}

function applyAction(
  commands: readonly GraphCommand[],
  extras: Partial<Extract<Action, { kind: "applyCommands" }>> = {},
): Action {
  return {
    kind: "applyCommands",
    commands,
    localAuthoringEnabled: true,
    blockedMessage: BLOCKED,
    nodeRegistry: null,
    ...extras,
  };
}

function transition(state: State, action: Action) {
  return runEffectReducer(reducer, state, action);
}

describe("workbenchAuthoringReducer", () => {
  it("starts from an empty untitled document", () => {
    const state = initialWorkbenchAuthoringState();
    expect(state.document).toBe(initialWorkbenchAuthoringState().document);
    expect(state.document).toMatchObject({
      name: "Untitled project",
      nodes: [],
      edges: [],
      origins: [],
      agents: [],
    });
    expect(state.fitRevision).toBe(0);
    expect(state.error).toBeNull();
  });

  describe("applyCommands", () => {
    it("ignores an empty batch without reporting a block", () => {
      const state = freshState({ error: "kept" });
      const result = transition(
        state,
        applyAction([], { localAuthoringEnabled: false }),
      );
      expect(result.state).toBe(state);
      expect(result.effects).toEqual([]);
    });

    it("reports a blocked command and leaves the document", () => {
      const state = freshState({
        document: documentWith(),
        selectedNodeIds: new Set(["alpha"]),
      });
      const result = transition(
        state,
        applyAction([{ kind: "rename_graph", name: "Next" }], {
          localAuthoringEnabled: false,
        }),
      );
      expect(result.state).toBe(state);
      expect(result.effects).toEqual([
        { kind: "reportBlockedError", message: BLOCKED },
      ]);
    });

    it("applies a room replay while local authoring is paused", () => {
      const state = freshState({ document: documentWith({ name: "Before" }) });
      const result = transition(
        state,
        applyAction([{ kind: "rename_graph", name: "Remote" }], {
          localAuthoringEnabled: false,
          options: { syncRoom: false },
        }),
      );
      expect(result.state.document.name).toBe("Remote");
      expect(result.state.error).toBeNull();
      expect(result.effects).toEqual([
        { kind: "clearRunError" },
        { kind: "batchApplied" },
      ]);
    });

    it("syncs the batch against the document from before the command", () => {
      const before = documentWith({ name: "Before" });
      const state = freshState({
        document: before,
        error: "stale authoring error",
        positionOverrides: { alpha: { x: 9, y: 8 } },
        selectedNodeIds: new Set(["alpha", "gone"]),
        selectedEdgeIds: new Set(["missing-edge"]),
        selectedAgentIds: new Set(["missing-agent"]),
        fitRevision: 4,
      });
      const commands: GraphCommand[] = [
        { kind: "rename_graph", name: "After" },
      ];
      const result = transition(state, applyAction(commands));
      expect(result.state.document.name).toBe("After");
      expect(result.state.error).toBeNull();
      expect(result.state.positionOverrides).toEqual({});
      expect([...result.state.selectedNodeIds]).toEqual(["alpha"]);
      expect(result.state.selectedEdgeIds.size).toBe(0);
      expect(result.state.selectedAgentIds.size).toBe(0);
      expect(result.state.fitRevision).toBe(4);
      expect(result.effects).toEqual([
        { kind: "clearRunError" },
        { kind: "syncRoomCommands", commands: [...commands], before },
        { kind: "batchApplied" },
      ]);
    });

    it("keeps selection sets that still name surviving records", () => {
      const state = freshState({
        document: documentWith(),
        selectedNodeIds: new Set(["alpha", "beta"]),
      });
      const result = transition(
        state,
        applyAction([{ kind: "rename_graph", name: "Same nodes" }]),
      );
      expect(result.state.selectedNodeIds).toBe(state.selectedNodeIds);
    });

    it("keeps an authoring error and skips the room when a command fails", () => {
      const state = freshState({
        document: documentWith(),
        error: null,
        selectedNodeIds: new Set(["alpha"]),
      });
      const result = transition(
        state,
        applyAction([
          {
            kind: "update_node_configuration",
            node_id: "missing",
            field: "title",
            value: "nope",
          },
        ]),
      );
      expect(result.state.document).toBe(state.document);
      expect(result.state.selectedNodeIds).toBe(state.selectedNodeIds);
      expect(result.state.error).toBe(
        "Graph command targets missing node missing",
      );
      expect(result.effects).toEqual([]);
    });

    it("prunes selections and viewer links when nodes and edges leave", () => {
      const document = documentWith({
        nodes: [savedNode("alpha"), savedNode("beta"), savedNode("gamma")],
        edges: [savedConnection("link", "alpha", "out", "beta", "in")],
        agents: [agent("keeper"), agent("leaving")],
      });
      const state = freshState({
        document,
        nodeOverlays: { alpha: idleOverlay, beta: idleOverlay },
        selectedNodeIds: new Set(["alpha", "beta", "gamma"]),
        selectedEdgeIds: new Set(["link", "other"]),
        selectedAgentIds: new Set(["keeper", "leaving"]),
      });
      const commands: GraphCommand[] = [
        { kind: "remove_nodes", node_ids: ["beta"] },
        { kind: "remove_edges", edge_ids: ["link"] },
        { kind: "remove_agent", agent_id: "leaving" },
      ];
      const result = transition(state, applyAction(commands));
      expect(result.state.document.nodes.map((node) => node.id)).toEqual([
        "alpha",
        "gamma",
      ]);
      expect(result.state.document.edges).toEqual([]);
      expect(result.state.document.agents.map((item) => item.id)).toEqual([
        "keeper",
      ]);
      expect([...result.state.selectedNodeIds]).toEqual(["alpha", "gamma"]);
      expect(result.state.selectedEdgeIds.size).toBe(0);
      expect([...result.state.selectedAgentIds]).toEqual(["keeper"]);
      expect(result.state.nodeOverlays).toEqual({ alpha: idleOverlay });
      expect(result.effects).toEqual([
        { kind: "pruneArtifactViewerEdges", nodeIds: ["beta"] },
        { kind: "clearRunError" },
        {
          kind: "syncRoomCommands",
          commands: [...commands],
          before: document,
        },
        { kind: "batchApplied" },
      ]);
    });

    it("joins every removed node id and can skip the room broadcast", () => {
      const state = freshState({ document: documentWith() });
      const result = transition(
        state,
        applyAction(
          [
            { kind: "remove_nodes", node_ids: ["alpha"] },
            { kind: "remove_nodes", node_ids: ["beta", "beta"] },
          ],
          { options: { syncRoom: false } },
        ),
      );
      expect(result.state.document.nodes).toEqual([]);
      expect(result.effects).toEqual([
        {
          kind: "pruneArtifactViewerEdges",
          nodeIds: ["alpha", "beta", "beta"],
        },
        { kind: "clearRunError" },
        { kind: "batchApplied" },
      ]);
    });

    it("folds collection-mode repairs into the same room batch", () => {
      const before = mappedStepDocument();
      const state = freshState({ document: before });
      const commands: GraphCommand[] = [
        { kind: "remove_edges", edge_ids: ["feed"] },
      ];
      const result = transition(
        state,
        applyAction(commands, { nodeRegistry: mappedStepRegistry() }),
      );
      const reading = result.state.document.edges.find(
        (edge) => edge.id === "reading",
      );
      const page = result.state.document.edges.find(
        (edge) => edge.id === "page",
      );
      expect(reading?.collection_mode).toBe("direct");
      expect(page?.collection_mode).toBe("map");
      expect(result.effects).toEqual([
        { kind: "clearRunError" },
        {
          kind: "syncRoomCommands",
          commands: [
            ...commands,
            {
              kind: "update_edge",
              edge_id: "reading",
              update: { collection_mode: "direct" },
            },
          ],
          before,
        },
        { kind: "batchApplied" },
      ]);
    });

    it("propagates map across origins and downstream edges when an origin value becomes a sequence", () => {
      const singleScan = {
        artifact_id: "scan-1",
        artifact_type: "page" as const,
        schema_version: 1,
      };
      const twoScans = {
        artifact_type: "page" as const,
        schema_version: 1,
        item_refs: [
          singleScan,
          {
            artifact_id: "scan-2",
            artifact_type: "page" as const,
            schema_version: 1,
          },
        ],
        ordered: true,
        index_key: "order_index",
        sequence_id: "seq-scans",
      };
      const before = documentWith({
        nodes: [
          {
            id: "ocr",
            kind: "builtin",
            operator_id: "test.ocr",
            operator_version: 1,
            config: {},
            input_plugs: [],
            artifact_type_bindings: [],
            position: { x: 200, y: 0 },
          },
          {
            id: "boxes",
            kind: "builtin",
            operator_id: "test.boxes",
            operator_version: 1,
            config: {},
            input_plugs: [],
            artifact_type_bindings: [],
            position: { x: 400, y: 0 },
          },
        ],
        edges: [
          {
            ...savedConnection(
              "reading",
              "ocr",
              "markdown",
              "boxes",
              "regions",
            ),
            collection_mode: "direct",
          },
        ],
        origins: [
          {
            id: "ocr-scan",
            to_node: "ocr",
            to_port: "document",
            to_plug: null,
            value: singleScan,
            source_card_ids: ["card-a"],
            collection_mode: "direct",
            conversion_path: [],
          },
          {
            id: "boxes-scan",
            to_node: "boxes",
            to_port: "image",
            to_plug: null,
            value: singleScan,
            source_card_ids: ["card-a"],
            collection_mode: "direct",
            conversion_path: [],
          },
        ],
      });
      const state = freshState({ document: before });
      const commands: GraphCommand[] = [
        {
          kind: "update_origin",
          origin_id: "ocr-scan",
          update: {
            value: twoScans,
            source_card_ids: ["card-a", "card-a"],
          },
        },
        {
          kind: "update_origin",
          origin_id: "boxes-scan",
          update: {
            value: twoScans,
            source_card_ids: ["card-a", "card-a"],
          },
        },
      ];
      const result = transition(
        state,
        applyAction(commands, { nodeRegistry: mappedStepRegistry() }),
      );
      expect(
        result.state.document.origins.map((origin) => [
          origin.id,
          origin.collection_mode,
        ]),
      ).toEqual([
        ["ocr-scan", "map"],
        ["boxes-scan", "map"],
      ]);
      expect(
        result.state.document.edges.find((edge) => edge.id === "reading")
          ?.collection_mode,
      ).toBe("map");
      expect(result.effects).toEqual([
        { kind: "clearRunError" },
        {
          kind: "syncRoomCommands",
          commands: [
            {
              kind: "update_origin",
              origin_id: "ocr-scan",
              update: {
                value: twoScans,
                source_card_ids: ["card-a", "card-a"],
                collection_mode: "map",
              },
            },
            {
              kind: "update_origin",
              origin_id: "boxes-scan",
              update: {
                value: twoScans,
                source_card_ids: ["card-a", "card-a"],
                collection_mode: "map",
              },
            },
            {
              kind: "update_edge",
              edge_id: "reading",
              update: { collection_mode: "map" },
            },
          ],
          before,
        },
        { kind: "batchApplied" },
      ]);
    });

    it("leaves modes alone until the node registry is known", () => {
      const state = freshState({ document: mappedStepDocument() });
      const commands: GraphCommand[] = [
        { kind: "remove_edges", edge_ids: ["feed"] },
      ];
      const result = transition(state, applyAction(commands));
      expect(
        result.state.document.edges.find((edge) => edge.id === "reading")
          ?.collection_mode,
      ).toBe("map");
      expect(result.effects[1]).toMatchObject({
        kind: "syncRoomCommands",
        commands: [...commands],
      });
    });

    it("threads each batch through the document the previous batch produced", () => {
      const result = runEffectSequence(reducer, freshState(), [
        applyAction([{ kind: "rename_graph", name: "First" }]),
        applyAction([{ kind: "rename_graph", name: "Second" }]),
      ]);
      expect(result.state.document.name).toBe("Second");
      expect(result.effects).toEqual([
        { kind: "clearRunError" },
        {
          kind: "syncRoomCommands",
          commands: [{ kind: "rename_graph", name: "First" }],
          before: initialWorkbenchAuthoringState().document,
        },
        { kind: "batchApplied" },
        { kind: "clearRunError" },
        {
          kind: "syncRoomCommands",
          commands: [{ kind: "rename_graph", name: "Second" }],
          before: expect.objectContaining({ name: "First" }),
        },
        { kind: "batchApplied" },
      ]);
    });
  });

  describe("document, overlays, and selection", () => {
    it("normalizes a replacement and keeps overlays for surviving nodes", () => {
      const state = freshState({
        document: documentWith(),
        nodeOverlays: { alpha: idleOverlay, beta: idleOverlay },
        error: "previous",
        selectedNodeIds: new Set(["alpha"]),
        selectedEdgeIds: new Set(["edge"]),
        selectedAgentIds: new Set(["agent"]),
        positionOverrides: { alpha: { x: 3, y: 4 } },
      });
      const result = transition(state, {
        kind: "replaceDocument",
        document: documentWith({
          name: "  Renamed  ",
          nodes: [savedNode("alpha")],
        }),
      });
      expect(result.state.document.name).toBe("Renamed");
      expect(result.state.document.nodes.map((node) => node.id)).toEqual([
        "alpha",
      ]);
      expect(result.state.nodeOverlays).toEqual({ alpha: idleOverlay });
      expect(result.state.error).toBeNull();
      expect(result.state.selectedNodeIds.size).toBe(0);
      expect(result.state.selectedEdgeIds.size).toBe(0);
      expect(result.state.selectedAgentIds.size).toBe(0);
      expect(result.state.positionOverrides).toEqual({});
      expect(result.effects).toEqual([]);
    });

    it("uses caller overlays when a replacement supplies them", () => {
      const nodeOverlays: NodeOverlays = { beta: idleOverlay };
      const result = transition(
        freshState({ nodeOverlays: { alpha: idleOverlay } }),
        {
          kind: "replaceDocument",
          document: documentWith({ nodes: [savedNode("alpha")] }),
          nodeOverlays,
        },
      );
      expect(result.state.nodeOverlays).toBe(nodeOverlays);
    });

    it("replaces overlays and applies a node snapshot", () => {
      const update: NodeOverlays = { alpha: idleOverlay };
      const replaced = transition(freshState(), {
        kind: "updateOverlays",
        update,
      });
      expect(replaced.state.nodeOverlays).toBe(update);
      expect(replaced.effects).toEqual([]);

      const same = transition(replaced.state, {
        kind: "updateOverlays",
        update,
      });
      expect(same.state).toBe(replaced.state);

      const selectedNodeIds = new Set(["alpha"]);
      const positionOverrides = { alpha: { x: 5, y: 6 } };
      const snapshot = transition(replaced.state, {
        kind: "applyNodesSnapshot",
        selectedNodeIds,
        positionOverrides,
        nodeOverlays: update,
      });
      expect(snapshot.state.selectedNodeIds).toBe(selectedNodeIds);
      expect(snapshot.state.positionOverrides).toBe(positionOverrides);
      expect(snapshot.state.nodeOverlays).toBe(update);
      const repeat = transition(snapshot.state, {
        kind: "applyNodesSnapshot",
        selectedNodeIds,
        positionOverrides,
        nodeOverlays: update,
      });
      expect(repeat.state).toBe(snapshot.state);
    });

    it("sets selection and position overrides, including identical writes", () => {
      const nodes = new Set(["alpha"]);
      const edges = new Set(["link"]);
      const agents = new Set(["keeper"]);
      const overrides = { alpha: { x: 1, y: 2 } };
      const result = runEffectSequence(reducer, freshState(), [
        { kind: "setSelectedNodeIds", ids: nodes },
        { kind: "setSelectedEdgeIds", ids: edges },
        { kind: "setSelectedAgentIds", ids: agents },
        { kind: "setPositionOverrides", overrides },
        { kind: "setSelectedNodeIds", ids: nodes },
      ]);
      expect(result.state.selectedNodeIds).toBe(nodes);
      expect(result.state.selectedEdgeIds).toBe(edges);
      expect(result.state.selectedAgentIds).toBe(agents);
      expect(result.state.positionOverrides).toBe(overrides);
      expect(result.effects).toEqual([]);
    });

    it("bumps the fit revision", () => {
      const fitted = runEffectSequence(
        reducer,
        freshState({ fitRevision: 3 }),
        [{ kind: "requestCanvasRefit" }, { kind: "requestCanvasRefit" }],
      );
      expect(fitted.state.fitRevision).toBe(5);
    });
  });

  describe("errors", () => {
    it("clears an authoring error only when the dismissal names it", () => {
      const failed = transition(freshState({ document: documentWith() }), {
        kind: "applyCommands",
        commands: [
          {
            kind: "update_node_configuration",
            node_id: "missing",
            field: "title",
            value: "nope",
          },
        ],
        localAuthoringEnabled: true,
        blockedMessage: BLOCKED,
        nodeRegistry: null,
      });
      const message = failed.state.error;
      expect(message).toBe("Graph command targets missing node missing");
      const ignored = transition(failed.state, {
        kind: "dismissError",
        message: "something else",
      });
      expect(ignored.state).toBe(failed.state);
      const dismissed = transition(failed.state, {
        kind: "dismissError",
        message: message ?? "",
      });
      expect(dismissed.state.error).toBeNull();
      const already = transition(dismissed.state, { kind: "clearError" });
      expect(already.state).toBe(dismissed.state);
      const again = transition(failed.state, { kind: "clearError" });
      expect(again.state.error).toBeNull();
    });
  });
});

function card(id: string): ArtifactViewerNode {
  return {
    id,
    type: ARTIFACT_VIEWER_NODE_TYPE,
    position: { x: 0, y: 0 },
    data: { layout: null, mode: "table" },
  };
}

function cardLink(
  id: string,
  sourceNodeId: string,
  targetViewerId: string,
): ArtifactViewerEdge {
  return {
    id,
    type: ARTIFACT_VIEWER_EDGE_TYPE,
    source: sourceNodeId,
    target: targetViewerId,
    targetHandle: "artifact-viewer-input",
    data: { sourcePortName: "result" },
  };
}

describe("useWorkbenchAuthoringReducer", () => {
  const roots: Array<{ root: Root; container: HTMLElement }> = [];

  function mount(options?: {
    readonly submitLocalTracked?: WorkbenchRoomCommandSync["submitLocalTracked"];
    readonly onClearRunError?: (
      api: ReturnType<typeof useWorkbenchAuthoringReducer>,
    ) => void;
  }) {
    const submitted: Array<{
      commands: readonly GraphCommand[];
      beforeName: string;
    }> = [];
    const trackedSubmitted: Array<{
      commands: readonly GraphCommand[];
      beforeName: string;
    }> = [];
    const events: string[] = [];
    const closes = { applied: 0, cleared: 0 };
    const enabledRef: { current: boolean } = { current: true };
    const blockedRef: { current: string } = { current: BLOCKED };
    const registryRef: { current: NodeRegistry | null } = { current: null };
    const roomSyncRef: { current: WorkbenchRoomCommandSync } = {
      current: {
        submitLocal: (commands, before) => {
          events.push("submitLocal");
          submitted.push({
            commands: [...commands],
            beforeName: before.name,
          });
        },
        ...(options?.submitLocalTracked
          ? {
              submitLocalTracked: (commands, before) => {
                events.push("submitLocalTracked");
                trackedSubmitted.push({
                  commands: [...commands],
                  beforeName: before.name,
                });
                return options.submitLocalTracked!(commands, before);
              },
            }
          : {}),
      },
    };
    let latest: ReturnType<typeof useWorkbenchAuthoringReducer> | null = null;
    let viewers: ArtifactViewerCanvasState = {
      views: [],
      nodes: [card("viewer-1"), card("viewer-2")],
      edges: [
        cardLink("viewer-edge-1", "alpha", "viewer-1"),
        cardLink("viewer-edge-2", "beta", "viewer-2"),
      ],
      bindings: [],
      annotations: [],
    };
    let runError: string | null = "transient";

    function Harness() {
      const api = useWorkbenchAuthoringReducer({
        localAuthoringEnabledRef: enabledRef,
        localAuthoringBlockedMessageRef: blockedRef,
        nodeRegistryRef: registryRef,
        roomCommandSyncRef: roomSyncRef,
        setArtifactViewers: (update) => {
          events.push("pruneViewers");
          viewers = typeof update === "function" ? update(viewers) : update;
        },
        setRunError: (update) => {
          events.push("setRunError");
          runError = typeof update === "function" ? update(runError) : update;
        },
        onClearRunError: () => {
          events.push("clearRunError");
          closes.cleared += 1;
          if (latest) options?.onClearRunError?.(latest);
        },
        onBatchApplied: () => {
          events.push("batchApplied");
          closes.applied += 1;
        },
      });
      latest = api;
      return null;
    }

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push({ root, container });
    act(() => {
      root.render(React.createElement(Harness));
    });

    return {
      enabledRef,
      blockedRef,
      registryRef,
      roomSyncRef,
      api: () => {
        if (!latest) throw new Error("harness did not render");
        return latest;
      },
      submitted: () => submitted,
      trackedSubmitted: () => trackedSubmitted,
      events: () => events,
      closes: () => closes,
      viewers: () => viewers,
      runError: () => runError,
      rerender: () => {
        act(() => {
          root.render(React.createElement(Harness));
        });
      },
    };
  }

  it("applies sequential commands against the live document ref", () => {
    const view = mount();
    const api = view.api();
    act(() => {
      api.applyAuthoringCommands([{ kind: "rename_graph", name: "First" }]);
      expect(api.authoredDocumentRef.current.name).toBe("First");
      api.applyAuthoringCommands([{ kind: "rename_graph", name: "Second" }]);
      expect(api.authoredDocumentRef.current.name).toBe("Second");
      expect(api.nodeOverlaysRef.current).toEqual({});
    });
    expect(view.api().authoredDocument.name).toBe("Second");
    expect(view.submitted().map((batch) => batch.beforeName)).toEqual([
      "Untitled project",
      "First",
    ]);
    expect(view.runError()).toBeNull();
    expect(view.closes()).toEqual({ applied: 2, cleared: 2 });
  });

  it("reads the registry and the block message at call time", () => {
    const view = mount();
    const api = view.api();
    act(() => {
      api.replaceDocument(mappedStepDocument());
      expect(api.authoredDocumentRef.current.name).toBe("Readings");
    });
    view.registryRef.current = mappedStepRegistry();
    act(() => {
      api.applyAuthoringCommands([
        { kind: "remove_edges", edge_ids: ["feed"] },
      ]);
    });
    expect(view.submitted().at(-1)?.commands).toEqual([
      { kind: "remove_edges", edge_ids: ["feed"] },
      {
        kind: "update_edge",
        edge_id: "reading",
        update: { collection_mode: "direct" },
      },
    ]);

    view.enabledRef.current = false;
    view.blockedRef.current = "Wait for the run.";
    act(() => {
      api.applyAuthoringCommands([{ kind: "rename_graph", name: "Nope" }]);
    });
    expect(view.api().authoredDocument.name).toBe("Readings");
    expect(view.runError()).toBe("Wait for the run.");
  });

  it("updates selection like a state setter and prunes viewer links", () => {
    const view = mount();
    const api = view.api();
    act(() => {
      api.replaceDocument(
        documentWith({
          nodes: [savedNode("alpha"), savedNode("beta")],
          edges: [savedConnection("kept", "beta", "out", "beta", "in")],
          agents: [agent("keeper"), agent("leaving")],
        }),
        { alpha: idleOverlay },
      );
      expect(api.nodeOverlaysRef.current).toEqual({ alpha: idleOverlay });
      api.setSelectedNodeIdSet(new Set(["beta"]));
      api.setSelectedNodeIdSet((current) => new Set([...current, "alpha"]));
      api.setSelectedEdgeIdSet(new Set(["kept"]));
      api.setSelectedEdgeIdSet((current) => new Set([...current, "gone"]));
      api.setSelectedAgentIds(new Set(["keeper"]));
      api.setSelectedAgentIds((current) => new Set([...current, "leaving"]));
      api.setPositionOverrides({ alpha: { x: 1, y: 2 } });
      api.setPositionOverrides((current) => ({
        ...current,
        beta: { x: 3, y: 4 },
      }));
    });
    expect([...view.api().selectedNodeIdSet].sort()).toEqual(["alpha", "beta"]);
    expect([...view.api().selectedEdgeIdSet].sort()).toEqual(["gone", "kept"]);
    expect([...view.api().selectedAgentIds].sort()).toEqual([
      "keeper",
      "leaving",
    ]);
    expect(view.api().positionOverrides).toEqual({
      alpha: { x: 1, y: 2 },
      beta: { x: 3, y: 4 },
    });
    act(() => {
      view.api().applyAuthoringCommands([
        { kind: "remove_nodes", node_ids: ["alpha"] },
        { kind: "remove_agent", agent_id: "leaving" },
      ]);
    });
    expect([...view.api().selectedNodeIdSet]).toEqual(["beta"]);
    expect([...view.api().selectedEdgeIdSet]).toEqual(["kept"]);
    expect([...view.api().selectedAgentIds]).toEqual(["keeper"]);
    expect(view.api().positionOverrides).toEqual({});
    expect(view.viewers().edges.map((edge) => edge.id)).toEqual([
      "viewer-edge-2",
    ]);
    expect(view.api().authoringError).toBeNull();
  });

  it("drives the refit and the error surface", () => {
    const view = mount();
    const api = view.api();
    act(() => {
      api.requestCanvasRefit();
      api.applyAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: "missing",
          field: "title",
          value: "nope",
        },
      ]);
    });
    const shown = view.api();
    expect(shown.fitRevision).toBe(1);
    expect(shown.authoringError).toBe(
      "Graph command targets missing node missing",
    );
    // A refused batch never reports that it landed.
    expect(view.closes().applied).toBe(0);
    act(() => {
      shown.dismissAuthoringError("transient");
    });
    expect(view.api().authoringError).toBe(
      "Graph command targets missing node missing",
    );
    expect(view.runError()).toBeNull();
    act(() => {
      view
        .api()
        .dismissAuthoringError("Graph command targets missing node missing");
    });
    expect(view.api().authoringError).toBeNull();
    act(() => {
      view.api().clearAuthoringError();
    });
    expect(view.api().authoringError).toBeNull();
  });

  it("commitAuthoringCommands submits once through submitLocalTracked without calling submitLocal", async () => {
    let resolveCommit: ((result: AuthoringCommitResult) => void) | null = null;
    const view = mount({
      submitLocalTracked: () =>
        new Promise<AuthoringCommitResult>((resolve) => {
          resolveCommit = resolve;
        }),
    });

    act(() => {
      view.api().replaceDocument(
        documentWith({
          nodes: [savedNode("alpha"), savedNode("beta")],
        }),
      );
    });
    view.events().length = 0;

    let settled: AuthoringCommitResult | null = null;
    let commitPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      commitPromise = view
        .api()
        .commitAuthoringCommands([
          { kind: "remove_nodes", node_ids: ["alpha"] },
        ]);
      void commitPromise.then((result) => {
        settled = result;
      });
    });

    // Local effects and tracked submission happen synchronously in order,
    // without ever touching the fire-and-forget submitLocal path.
    expect(view.submitted()).toEqual([]);
    expect(view.trackedSubmitted()).toHaveLength(1);
    expect(view.trackedSubmitted()[0]?.commands).toEqual([
      { kind: "remove_nodes", node_ids: ["alpha"] },
    ]);
    expect(view.events()).toEqual([
      "pruneViewers",
      "setRunError",
      "clearRunError",
      "submitLocalTracked",
      "batchApplied",
    ]);
    expect(settled).toBeNull();

    const confirmed: AuthoringCommitResult = {
      kind: "confirmed",
      graphId: "graph-1",
      commandId: "cmd-1",
      roomEpoch: "epoch-1",
      sequence: 7,
      headSequence: 7,
    };
    resolveCommit!(confirmed);
    await expect(commitPromise).resolves.toEqual(confirmed);
  });

  it("commitAuthoringCommands returns noop for empty commands and local for syncRoom: false", async () => {
    const view = mount({
      submitLocalTracked: async () => {
        throw new Error("should not submit");
      },
    });

    await expect(view.api().commitAuthoringCommands([])).resolves.toEqual({
      kind: "noop",
    });

    let localResult!: Promise<AuthoringCommitResult>;
    act(() => {
      localResult = view
        .api()
        .commitAuthoringCommands([{ kind: "rename_graph", name: "Local" }], {
          syncRoom: false,
        });
    });
    await expect(localResult).resolves.toEqual({
      kind: "local",
      graphId: null,
    });
    expect(view.api().authoredDocument.name).toBe("Local");
    expect(view.submitted()).toEqual([]);
    expect(view.trackedSubmitted()).toEqual([]);
  });

  it("commitAuthoringCommands rejects when blocked, locally invalid, or missing tracked sync", async () => {
    const view = mount();

    // Missing submitLocalTracked must reject rather than silently falling back to submitLocal.
    let noTrackedPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      noTrackedPromise = view
        .api()
        .commitAuthoringCommands([{ kind: "rename_graph", name: "Untracked" }]);
    });
    await expect(noTrackedPromise).rejects.toMatchObject({
      name: "AuthoringCommitError",
      code: "not_connected",
    });
    expect(view.submitted()).toEqual([]);

    // Blocked authoring rejects before mutating the document.
    view.enabledRef.current = false;
    view.blockedRef.current = "Wait for the run.";
    let blockedPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      blockedPromise = view
        .api()
        .commitAuthoringCommands([{ kind: "rename_graph", name: "Blocked" }]);
    });
    await expect(blockedPromise).rejects.toMatchObject({
      name: "AuthoringCommitError",
      code: "blocked",
      message: "Wait for the run.",
    });
    expect(view.api().authoredDocument.name).toBe("Untracked");
    expect(view.runError()).toBe("Wait for the run.");

    // Locally refused command rejects with invalid_command.
    view.enabledRef.current = true;
    let invalidPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      invalidPromise = view.api().commitAuthoringCommands([
        {
          kind: "update_node_configuration",
          node_id: "missing",
          field: "title",
          value: "nope",
        },
      ]);
    });
    await expect(invalidPromise).rejects.toBeInstanceOf(AuthoringCommitError);
    await expect(invalidPromise).rejects.toMatchObject({
      code: "invalid_command",
      message: "Graph command targets missing node missing",
    });
  });

  it("commitAuthoringCommands forwards folded repairs and isolates concurrent commits", async () => {
    const pending: Array<{
      commands: readonly GraphCommand[];
      resolve: (result: AuthoringCommitResult) => void;
      reject: (error: Error) => void;
    }> = [];
    const view = mount({
      submitLocalTracked: (commands) =>
        new Promise<AuthoringCommitResult>((resolve, reject) => {
          pending.push({ commands, resolve, reject });
        }),
    });

    act(() => {
      view.api().replaceDocument(mappedStepDocument());
    });
    view.registryRef.current = mappedStepRegistry();

    let first!: Promise<AuthoringCommitResult>;
    let second!: Promise<AuthoringCommitResult>;
    act(() => {
      first = view
        .api()
        .commitAuthoringCommands([
          { kind: "remove_edges", edge_ids: ["feed"] },
        ]);
      second = view
        .api()
        .commitAuthoringCommands([{ kind: "rename_graph", name: "After" }]);
    });

    expect(pending).toHaveLength(2);
    expect(pending[0]?.commands).toEqual([
      { kind: "remove_edges", edge_ids: ["feed"] },
      {
        kind: "update_edge",
        edge_id: "reading",
        update: { collection_mode: "direct" },
      },
    ]);
    expect(view.trackedSubmitted()[1]?.beforeName).toBe("Readings");

    const firstError = new Error("conflict");
    pending[0]!.reject(firstError);
    pending[1]!.resolve({
      kind: "confirmed",
      graphId: "graph-1",
      commandId: "cmd-2",
      roomEpoch: "epoch-1",
      sequence: 9,
      headSequence: 9,
    });

    await expect(first).rejects.toBe(firstError);
    await expect(second).resolves.toMatchObject({
      kind: "confirmed",
      commandId: "cmd-2",
      sequence: 9,
    });
  });

  it("serializes reentrant pre-submit callbacks in FIFO order so outer commits submit first", async () => {
    let reentered = false;
    let innerPromise: Promise<AuthoringCommitResult> | null = null;
    const submittedOrder: Array<{
      commands: readonly GraphCommand[];
      beforeName: string;
    }> = [];
    const view = mount({
      submitLocalTracked: async (commands, before) => {
        submittedOrder.push({
          commands: [...commands],
          beforeName: before.name,
        });
        return {
          kind: "confirmed",
          graphId: "graph-1",
          commandId: `cmd-${submittedOrder.length}`,
          roomEpoch: "epoch-1",
          sequence: submittedOrder.length,
          headSequence: submittedOrder.length,
        };
      },
      onClearRunError: (api) => {
        if (reentered) return;
        reentered = true;
        innerPromise = api.commitAuthoringCommands([
          { kind: "rename_graph", name: "Inner B" },
        ]);
      },
    });

    let outerPromise!: Promise<AuthoringCommitResult>;
    act(() => {
      outerPromise = view
        .api()
        .commitAuthoringCommands([{ kind: "rename_graph", name: "Outer A" }]);
    });

    expect(innerPromise).not.toBeNull();
    expect(submittedOrder).toEqual([
      {
        commands: [{ kind: "rename_graph", name: "Outer A" }],
        beforeName: "Untitled project",
      },
      {
        commands: [{ kind: "rename_graph", name: "Inner B" }],
        beforeName: "Outer A",
      },
    ]);
    await expect(outerPromise).resolves.toMatchObject({
      kind: "confirmed",
      commandId: "cmd-1",
      sequence: 1,
    });
    await expect(innerPromise!).resolves.toMatchObject({
      kind: "confirmed",
      commandId: "cmd-2",
      sequence: 2,
    });
  });
});
