// @vitest-environment jsdom

import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec } from "@/lib/api";

import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import {
  createWorkflowNodeData,
  type GraphConnection,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { renderHook } from "../../test/renderHook";
import type { CellResolvedConnection } from "../workbench-cell-canvas";
import {
  useCanvasConnections,
  type UseCanvasConnectionsInput,
} from "./useCanvasConnections";

const TEXT_TYPE = { id: "scalar.text", schema_version: 1 };

function textPort(name: string, direction: "input" | "output") {
  return artifactPortFixture({
    name,
    direction,
    artifact_type: TEXT_TYPE,
  });
}

const sourceSpec = nodeSpecFixture({
  operator_id: "text.source",
  title: "Source",
  outputs: [textPort("out", "output")],
});

const sinkSpec = nodeSpecFixture({
  operator_id: "text.sink",
  title: "Sink",
  inputs: [textPort("in", "input")],
});

const polySinkSpec = nodeSpecFixture({
  operator_id: "text.poly",
  title: "Poly sink",
  inputs: [
    artifactPortFixture({
      name: "in",
      direction: "input",
      artifact_type: null,
      artifact_type_variable: "T",
    }),
  ],
});

function workflowNode(id: string, spec: NodeSpec): WorkflowNode {
  return { id, position: { x: 0, y: 0 }, data: createWorkflowNodeData(spec) };
}

function registryOf(nodes: NodeSpec[]): NodeRegistry {
  return {
    areas: [],
    tasks: [],
    packs: [],
    plugins: [],
    artifact_types: [
      {
        key: TEXT_TYPE,
        title: "Text",
        preview_kind: "text",
        bundle: { format: "inline-json", version: 1 },
        payload_schema: {},
        field_projections: [],
      },
    ],
    artifact_conversions: [],
    nodes,
  };
}

function emptyViewers(): ArtifactViewerCanvasState {
  return { views: [], nodes: [], bindings: [], edges: [], annotations: [] };
}

function viewerCard(id: string): ArtifactViewerNode {
  return {
    id,
    position: { x: 10, y: 10 },
    selected: false,
    data: {
      layout: { width: 325, bodyHeight: 225 },
      mode: null,
      title: `Card ${id}`,
      artifactRef: {
        artifact_id: `artifact-${id}`,
        artifact_type: "scalar.text",
        schema_version: 1,
      },
    },
  };
}

function makeProps(overrides: Partial<UseCanvasConnectionsInput> = {}) {
  const nodes = [workflowNode("a", sourceSpec), workflowNode("b", sinkSpec)];
  const edges: WorkflowEdge[] = [];
  const authoredDocument: AuthoredGraphDocument = {
    name: "Graph",
    nodes: [],
    edges: [],
    origins: [],
    agents: [],
  };
  const initialViewers = overrides.artifactViewers ?? emptyViewers();
  let viewers = initialViewers;
  const applyAuthoringCommands = vi.fn();
  const clearRunError = vi.fn();
  const setPendingConnectionRoute = vi.fn();
  const commitArtifactViewers = vi.fn(
    (
      updater: (
        current: ArtifactViewerCanvasState,
      ) => ArtifactViewerCanvasState,
    ) => {
      viewers = updater(viewers);
      return true;
    },
  );
  const props: UseCanvasConnectionsInput = {
    nodes,
    edges,
    registry: registryOf([sourceSpec, sinkSpec]),
    authoredDocument,
    authoredDocumentRef: { current: authoredDocument },
    artifactViewers: initialViewers,
    applyAuthoringCommands,
    commitArtifactViewers,
    clearRunError,
    setPendingConnectionRoute,
    ...overrides,
  };
  return {
    props,
    applyAuthoringCommands,
    clearRunError,
    setPendingConnectionRoute,
    commitArtifactViewers,
    getViewers: () => viewers,
  };
}

describe("useCanvasConnections", () => {
  it("updateEdge commits one update_edge command that keeps the edge's saved route", async () => {
    const h = makeProps({
      edges: [
        {
          id: "edge-1",
          source: "a",
          sourcePort: "out",
          target: "b",
          targetPort: "in",
          data: {
            enabled: false,
            collectionMode: "map",
            projection: { path: ["text"] },
            conversionPath: [{ id: "conv", version: 2 }],
          },
        },
      ],
    });
    const hook = await renderHook(useCanvasConnections, h.props);
    await React.act(async () => {
      hook.result.current.updateEdge("edge-1", { enabled: true });
      hook.result.current.updateEdge("missing", { enabled: true });
    });
    expect(h.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    expect(h.applyAuthoringCommands).toHaveBeenCalledWith([
      {
        kind: "update_edge",
        edge_id: "edge-1",
        update: {
          enabled: true,
          collection_mode: "map",
          projection: { path: ["text"] },
          conversion_path: [{ id: "conv", version: 2 }],
        },
      },
    ]);
  });

  it("addWorkflowEdge commits one add_edge and clears the run error", async () => {
    const h = makeProps();
    const hook = await renderHook(useCanvasConnections, h.props);
    const connection: GraphConnection = {
      source: "a",
      sourcePort: "out",
      target: "b",
      targetPort: "in",
    };
    let edgeId: string | null = null;
    await React.act(async () => {
      edgeId = hook.result.current.addWorkflowEdge(connection, "direct", {
        kind: "exact",
        conversionPath: [],
      });
    });
    expect(edgeId).toMatch(/^edge-/);
    expect(h.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = h.applyAuthoringCommands.mock.calls[0]?.[0] as unknown[];
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      kind: "add_edge",
      edge: {
        id: edgeId,
        from_node: "a",
        from_port: "out",
        to_node: "b",
        to_port: "in",
        to_plug: null,
        enabled: true,
        collection_mode: "direct",
        projection: null,
        conversion_path: [],
      },
    });
    expect(h.clearRunError).toHaveBeenCalledTimes(1);
  });

  it("addWorkflowEdge binds a polymorphic artifact type in the same batch as the edge", async () => {
    const h = makeProps({
      nodes: [workflowNode("a", sourceSpec), workflowNode("b", polySinkSpec)],
      registry: registryOf([sourceSpec, polySinkSpec]),
    });
    const hook = await renderHook(useCanvasConnections, h.props);
    const connection: GraphConnection = {
      source: "a",
      sourcePort: "out",
      target: "b",
      targetPort: "in",
    };
    let edgeId: string | null = null;
    await React.act(async () => {
      edgeId = hook.result.current.addWorkflowEdge(connection, "direct", {
        kind: "exact",
        conversionPath: [],
        artifactTypeBinding: {
          endpoint: "target",
          variable: "T",
          artifactType: TEXT_TYPE,
        },
      });
    });
    expect(edgeId).toMatch(/^edge-/);
    expect(h.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = h.applyAuthoringCommands.mock.calls[0]?.[0] as unknown[];
    expect(commands).toHaveLength(2);
    expect(commands[0]).toEqual({
      kind: "bind_artifact_type",
      node_id: "b",
      variable: "T",
      artifact_type: TEXT_TYPE,
    });
    expect(commands[1]).toMatchObject({
      kind: "add_edge",
      edge: { id: edgeId, from_node: "a", to_node: "b", to_port: "in" },
    });
    expect(h.clearRunError).toHaveBeenCalledTimes(1);
  });

  it("addWorkflowEdge returns null when the node's existing binding is incompatible", async () => {
    const bound = workflowNode("b", polySinkSpec);
    bound.data.artifactTypeBindings = {
      T: { id: "file.png", schema_version: 1 },
    };
    const h = makeProps({
      nodes: [workflowNode("a", sourceSpec), bound],
      registry: registryOf([sourceSpec, polySinkSpec]),
    });
    const hook = await renderHook(useCanvasConnections, h.props);
    let edgeId: string | null = "unset";
    await React.act(async () => {
      edgeId = hook.result.current.addWorkflowEdge(
        { source: "a", sourcePort: "out", target: "b", targetPort: "in" },
        "direct",
        {
          kind: "exact",
          conversionPath: [],
          artifactTypeBinding: {
            endpoint: "target",
            variable: "T",
            artifactType: TEXT_TYPE,
          },
        },
      );
    });
    expect(edgeId).toBeNull();
    expect(h.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(h.clearRunError).not.toHaveBeenCalled();
  });

  it("isValidConnection checks the viewer card and the source port for artifact-viewer connections", async () => {
    const h = makeProps({
      artifactViewers: { ...emptyViewers(), nodes: [viewerCard("card-1")] },
    });
    const hook = await renderHook(useCanvasConnections, h.props);
    const valid: CellResolvedConnection = {
      kind: "artifact-viewer",
      sourceNodeId: "a",
      sourcePort: "out",
      targetViewerId: "card-1",
    };
    expect(hook.result.current.isValidConnection(valid)).toBe(true);
    expect(
      hook.result.current.isValidConnection({
        ...valid,
        targetViewerId: "missing",
      }),
    ).toBe(false);
    expect(
      hook.result.current.isValidConnection({ ...valid, sourcePort: "nope" }),
    ).toBe(false);
  });

  it("onConnect for an artifact-viewer replaces the card's edge and clears the pending route", async () => {
    const existingTarget: ArtifactViewerEdge = {
      id: "old-1",
      source: "x",
      target: "card-1",
      data: { sourcePortName: "old" },
    };
    const otherTarget: ArtifactViewerEdge = {
      id: "keep",
      source: "y",
      target: "card-2",
      data: { sourcePortName: "other" },
    };
    const viewers: ArtifactViewerCanvasState = {
      ...emptyViewers(),
      nodes: [viewerCard("card-1"), viewerCard("card-2")],
      edges: [existingTarget, otherTarget],
    };
    const h = makeProps({ artifactViewers: viewers });
    const hook = await renderHook(useCanvasConnections, h.props);
    await React.act(async () => {
      hook.result.current.onConnect({
        kind: "artifact-viewer",
        sourceNodeId: "a",
        sourcePort: "out",
        targetViewerId: "card-1",
      });
    });
    expect(h.commitArtifactViewers).toHaveBeenCalledTimes(1);
    const committed = h.getViewers();
    expect(committed.edges).toHaveLength(2);
    expect(committed.edges[0]).toEqual(otherTarget);
    const added = committed.edges[1];
    expect(added?.id).toMatch(/^artifact-viewer-edge-/);
    expect(added).toMatchObject({
      type: ARTIFACT_VIEWER_EDGE_TYPE,
      source: "a",
      target: "card-1",
      targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
      data: { sourcePortName: "out" },
    });
    expect(h.setPendingConnectionRoute).toHaveBeenCalledWith(null);
    expect(h.applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("onConnect for a workflow connection with a single route adds the edge without a pending route", async () => {
    const h = makeProps();
    const hook = await renderHook(useCanvasConnections, h.props);
    const connection: CellResolvedConnection = {
      kind: "workflow",
      source: "a",
      sourcePort: "out",
      target: "b",
      targetPort: "in",
      targetPlug: null,
    };
    expect(hook.result.current.isValidConnection(connection)).toBe(true);
    await React.act(async () => {
      hook.result.current.onConnect(connection);
    });
    expect(h.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = h.applyAuthoringCommands.mock.calls[0]?.[0] as unknown[];
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      kind: "add_edge",
      edge: { from_node: "a", from_port: "out", to_node: "b", to_port: "in" },
    });
    expect(h.clearRunError).toHaveBeenCalledTimes(1);
    expect(h.setPendingConnectionRoute).not.toHaveBeenCalled();
  });
});
