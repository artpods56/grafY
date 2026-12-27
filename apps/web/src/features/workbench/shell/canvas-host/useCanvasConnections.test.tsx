// @vitest-environment jsdom

import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec } from "@/lib/api";

import {
  ARTIFACT_CARD_EDGE_TYPE,
  CARD_INPUT_HANDLE_ID,
  type ArtifactCardCanvasState,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "../../artifacts/card-presentation";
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

function emptyCards(): ArtifactCardCanvasState {
  return { views: [], nodes: [], bindings: [], edges: [], notes: [] };
}

function artifactCard(id: string): ArtifactCardNode {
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
    graphs: [],
    cards: [],
    bindings: [],
    notes: [],
    views: [],
  };
  const initialCards = overrides.cardLayer ?? emptyCards();
  let cards = initialCards;
  const applyAuthoringCommands = vi.fn();
  const clearRunError = vi.fn();
  const setPendingConnectionRoute = vi.fn();
  const commitCardLayer = vi.fn(
    (
      updater: (current: ArtifactCardCanvasState) => ArtifactCardCanvasState,
    ) => {
      cards = updater(cards);
      return true;
    },
  );
  const props: UseCanvasConnectionsInput = {
    nodes,
    edges,
    registry: registryOf([sourceSpec, sinkSpec]),
    authoredDocument,
    authoredDocumentRef: { current: authoredDocument },
    cardLayer: initialCards,
    applyAuthoringCommands,
    commitCardLayer,
    clearRunError,
    setPendingConnectionRoute,
    ...overrides,
  };
  return {
    props,
    applyAuthoringCommands,
    clearRunError,
    setPendingConnectionRoute,
    commitCardLayer,
    getCards: () => cards,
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

  it("isValidConnection checks the target card and the source port for card connections", async () => {
    const h = makeProps({
      cardLayer: { ...emptyCards(), nodes: [artifactCard("card-1")] },
    });
    const hook = await renderHook(useCanvasConnections, h.props);
    const valid: CellResolvedConnection = {
      kind: "card-feed",
      sourceNodeId: "a",
      sourcePort: "out",
      targetCardId: "card-1",
    };
    expect(hook.result.current.isValidConnection(valid)).toBe(true);
    expect(
      hook.result.current.isValidConnection({
        ...valid,
        targetCardId: "missing",
      }),
    ).toBe(false);
    expect(
      hook.result.current.isValidConnection({ ...valid, sourcePort: "nope" }),
    ).toBe(false);
  });

  it("onConnect for a card replaces the card's edge and clears the pending route", async () => {
    const existingTarget: ArtifactCardEdge = {
      id: "old-1",
      source: "x",
      target: "card-1",
      data: { sourcePortName: "old" },
    };
    const otherTarget: ArtifactCardEdge = {
      id: "keep",
      source: "y",
      target: "card-2",
      data: { sourcePortName: "other" },
    };
    const cards: ArtifactCardCanvasState = {
      ...emptyCards(),
      nodes: [artifactCard("card-1"), artifactCard("card-2")],
      edges: [existingTarget, otherTarget],
    };
    const h = makeProps({ cardLayer: cards });
    const hook = await renderHook(useCanvasConnections, h.props);
    await React.act(async () => {
      hook.result.current.onConnect({
        kind: "card-feed",
        sourceNodeId: "a",
        sourcePort: "out",
        targetCardId: "card-1",
      });
    });
    expect(h.commitCardLayer).toHaveBeenCalledTimes(1);
    const committed = h.getCards();
    expect(committed.edges).toHaveLength(2);
    expect(committed.edges[0]).toEqual(otherTarget);
    const added = committed.edges[1];
    expect(added?.id).toMatch(/^card-link-/);
    expect(added).toMatchObject({
      type: ARTIFACT_CARD_EDGE_TYPE,
      source: "a",
      target: "card-1",
      targetHandle: CARD_INPUT_HANDLE_ID,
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

describe("Python + Add input", () => {
  const python = workflowNode(
    "python",
    nodeSpecFixture({ operator_id: "python.execute" }),
  );
  const candidate = {
    kind: "python-input",
    source: "a",
    sourcePort: "out",
    target: "python",
  } as const;
  it("uses the effective sequence shape and the bound type of a mapped output", async () => {
    const addPythonInput = vi.fn();
    const source = workflowNode("a", {
      ...sourceSpec,
      inputs: [textPort("in", "input")],
      outputs: [
        artifactPortFixture({
          name: "out",
          direction: "output",
          artifact_type: null,
          artifact_type_variable: "T",
        }),
      ],
    });
    source.data.artifactTypeBindings = { T: TEXT_TYPE };
    const h = makeProps({
      nodes: [source, python],
      addPythonInput,
      edges: [
        {
          id: "map",
          source: "previous",
          sourcePort: "items",
          target: "a",
          targetPort: "in",
          data: { enabled: true, collectionMode: "map" },
        },
      ],
    });
    const hook = await renderHook(useCanvasConnections, h.props);

    hook.result.current.onConnect(candidate);

    expect(addPythonInput).toHaveBeenCalledExactlyOnceWith(
      "python",
      expect.objectContaining({ shape: "many", artifact_type: TEXT_TYPE }),
    );
  });

  it.each(["table.data", "file.csv", "file.blob"])(
    "attaches %s in the same request as the new parameter",
    async (id) => {
      const addPythonInput = vi.fn();
      const port = artifactPortFixture({
        name: "out",
        direction: "output",
        shape: "many",
        artifact_type: { id, schema_version: 1 },
      });
      const source = workflowNode("a", { ...sourceSpec, outputs: [port] });
      const h = makeProps({ nodes: [source, python], addPythonInput });
      const hook = await renderHook(useCanvasConnections, h.props);

      const valid = hook.result.current.isValidConnection(candidate);
      hook.result.current.onConnect(candidate);

      expect(valid).toBe(true);
      expect(addPythonInput).toHaveBeenCalledExactlyOnceWith("python", {
        name_hint: "out",
        shape: "many",
        required: true,
        artifact_type: port.artifact_type,
        connect_from: {
          from_node: "a",
          from_port: "out",
          collection_mode: "direct",
          conversion_path: [],
        },
      });
      expect(h.applyAuthoringCommands).not.toHaveBeenCalled();
    },
  );

  it.each(["service", "file.unknown", "unbound", "cycle", "wrong-version"])(
    "refuses a %s source",
    async (reason) => {
      const addPythonInput = vi.fn();
      const port = artifactPortFixture({
        name: "out",
        direction: "output",
        artifact_type:
          reason === "unbound"
            ? null
            : {
                id: reason.startsWith("file.") ? reason : "scalar.text",
                schema_version: reason === "wrong-version" ? 2 : 1,
              },
        artifact_type_variable: reason === "unbound" ? "T" : null,
      });
      const source = workflowNode("a", {
        ...sourceSpec,
        outputs: [reason === "service" ? { ...port, kind: "service" } : port],
      });
      const h = makeProps({
        nodes: [source, python],
        addPythonInput,
        edges:
          reason === "cycle"
            ? [
                {
                  id: "return",
                  source: "python",
                  sourcePort: "result",
                  target: "a",
                  targetPort: "in",
                },
              ]
            : [],
      });
      const hook = await renderHook(useCanvasConnections, h.props);

      const valid = hook.result.current.isValidConnection(candidate);
      hook.result.current.onConnect(candidate);

      expect(valid).toBe(false);
      expect(addPythonInput).not.toHaveBeenCalled();
    },
  );

  const cardCandidate = {
    ...candidate,
    source: "card-1",
    sourcePort: null,
  };

  function materializedOutput(producerId: string, spec: NodeSpec) {
    const producer = workflowNode(producerId, {
      ...spec,
      outputs: [textPort("out", "output")],
    });
    const value = {
      artifact_id: "produced",
      artifact_type: "scalar.text",
      schema_version: 1,
    };
    producer.data.run = {
      node_id: producer.id,
      status: "succeeded",
      error: null,
      created_at: null,
      result_fingerprint: "result",
      outputs: [
        {
          port: "out",
          kind: "single",
          value,
          artifacts: [{ ...value, content_hash: null }],
        },
      ],
    };
    const card = artifactCard(cardCandidate.source);
    card.data.artifactRef = null;
    const cardLayer = {
      ...emptyCards(),
      nodes: [card],
      edges: [
        {
          id: "card-link-1",
          source: producer.id,
          target: card.id,
          data: { sourcePortName: "out" },
        },
      ],
    };
    return { producer, cardLayer };
  }

  it("connects an output card through its producer instead of saving the displayed value", async () => {
    const addPythonInput = vi.fn();
    const { producer, cardLayer } = materializedOutput("a", sourceSpec);
    const h = makeProps({
      nodes: [producer, python],
      cardLayer,
      addPythonInput,
    });
    const hook = await renderHook(useCanvasConnections, h.props);

    const valid = hook.result.current.isValidConnection(cardCandidate);
    hook.result.current.onConnect(cardCandidate);

    expect(valid).toBe(true);
    expect(addPythonInput).toHaveBeenCalledExactlyOnceWith("python", {
      name_hint: "out",
      shape: "one",
      artifact_type: TEXT_TYPE,
      required: true,
      connect_from: {
        from_node: "a",
        from_port: "out",
        collection_mode: "direct",
        conversion_path: [],
      },
    });
  });

  it("rejects a Python node's own output card as an input", async () => {
    const addPythonInput = vi.fn();
    const { producer, cardLayer } = materializedOutput(
      "python",
      python.data.spec,
    );
    const h = makeProps({ nodes: [producer], cardLayer, addPythonInput });
    const hook = await renderHook(useCanvasConnections, h.props);

    const valid = hook.result.current.isValidConnection(cardCandidate);
    hook.result.current.onConnect(cardCandidate);

    expect(valid).toBe(false);
    expect(addPythonInput).not.toHaveBeenCalled();
  });

  it("uses a standalone artifact card as an origin with its card ID", async () => {
    const addPythonInput = vi.fn();
    const card = artifactCard("card-1");
    const h = makeProps({
      nodes: [python],
      addPythonInput,
      cardLayer: { ...emptyCards(), nodes: [card] },
    });
    const hook = await renderHook(useCanvasConnections, h.props);

    const valid = hook.result.current.isValidConnection(cardCandidate);
    hook.result.current.onConnect(cardCandidate);

    expect(valid).toBe(true);
    expect(addPythonInput).toHaveBeenCalledExactlyOnceWith(
      "python",
      expect.objectContaining({
        origin: expect.objectContaining({
          value: card.data.artifactRef,
          source_card_ids: ["card-1"],
        }),
      }),
    );
    expect(h.applyAuthoringCommands).not.toHaveBeenCalled();
  });
});
