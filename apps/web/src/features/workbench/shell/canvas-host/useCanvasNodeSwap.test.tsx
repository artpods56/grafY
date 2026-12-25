// @vitest-environment jsdom

import * as React from "react";
import { describe, expect, it, vi } from "vitest";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";

import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import { catalogNodeKey } from "../../authoring/node-catalog";
import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { renderHook } from "../../test/renderHook";
import {
  useCanvasNodeSwap,
  type UseCanvasNodeSwapInput,
} from "./useCanvasNodeSwap";

const TEXT_TYPE = { id: "scalar.text", schema_version: 1 };

function text(name: string, direction: Port["direction"]): Port {
  return artifactPortFixture({
    name,
    direction,
    artifact_type: TEXT_TYPE,
  });
}

const sourceSpec = nodeSpecFixture({
  operator_id: "text.source",
  title: "Source",
  outputs: [text("out", "output")],
});

const joinSpec = nodeSpecFixture({
  operator_id: "text.join",
  title: "Join",
  inputs: [text("left", "input"), text("right", "input")],
});

const oneSpec = nodeSpecFixture({
  operator_id: "text.one",
  title: "One input",
  inputs: [text("text", "input")],
});

const twoSpec = nodeSpecFixture({
  operator_id: "text.two",
  title: "Two inputs",
  inputs: [text("a", "input"), text("b", "input")],
});

function workflowNode(
  id: string,
  spec: NodeSpec,
  position = { x: 0, y: 0 },
): WorkflowNode {
  return { id, position, data: createWorkflowNodeData(spec) };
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

function makeProps(overrides: Partial<UseCanvasNodeSwapInput> = {}) {
  const nodes = [
    workflowNode("src", sourceSpec),
    workflowNode("join", joinSpec, { x: 120, y: 240 }),
  ];
  const edges: WorkflowEdge[] = [
    {
      id: "e1",
      source: "src",
      sourcePort: "out",
      target: "join",
      targetPort: "left",
      data: { enabled: true, collectionMode: "direct" },
    },
  ];
  const authoredDocument: AuthoredGraphDocument = {
    name: "Graph",
    graphs: [],
    nodes: [],
    edges: [],
    cards: [],
    bindings: [],
    notes: [],
    views: [],
    origins: [
      {
        role: "constant",
        id: "origin-1",
        value: {
          artifact_id: "artifact-1",
          artifact_type: "scalar.text",
          schema_version: 1,
        },
        source_card_ids: ["card-1"],
        to_node: "join",
        to_port: "left",
        to_plug: null,
        conversion_path: [],
        collection_mode: "direct",
      },
    ],
  };
  const cellScene = {
    graph: {
      cards: [
        {
          id: "join",
          title: "Join",
          subtitle: "",
          col: 2,
          row: 3,
          widthCells: 4,
          heightCells: 2,
          ports: [],
        },
      ],
    },
  };
  const openContextualDiscovery = vi.fn();
  const closeContextualDiscovery = vi.fn();
  const clearRunError = vi.fn();
  const applyAuthoringCommands = vi.fn();
  const selectOnly = vi.fn();
  const props: UseCanvasNodeSwapInput = {
    registry: registryOf([joinSpec, oneSpec, twoSpec]),
    openGraphId: "graph-1",
    nodesRef: { current: nodes },
    edgesRef: { current: edges },
    authoredDocumentRef: { current: authoredDocument },
    cellScene,
    canEditProject: true,
    running: false,
    canvasSelection: { selectOnly },
    contextualDiscovery: null,
    openContextualDiscovery,
    closeContextualDiscovery,
    clearRunError,
    applyAuthoringCommands,
    newCatalogNodeData: (spec) => createWorkflowNodeData(spec),
    ...overrides,
  };
  return {
    props,
    nodes,
    edges,
    authoredDocument,
    openContextualDiscovery,
    closeContextualDiscovery,
    clearRunError,
    applyAuthoringCommands,
    selectOnly,
  };
}

function commandOf<K extends GraphCommand["kind"]>(
  commands: readonly GraphCommand[],
  kind: K,
  index: number,
): Extract<GraphCommand, { kind: K }> {
  const command = commands[index];
  if (command?.kind !== kind) {
    throw new Error(`command ${index} is not ${kind}`);
  }
  return command as Extract<GraphCommand, { kind: K }>;
}

function swapSession(): ContextualDiscoverySession {
  return {
    graphId: "graph-1",
    sourceNodeId: "join",
    sourceEndpoint: { kind: "node" },
    sourcePortTitle: "Join",
    direction: "downstream",
    slot: { col: 2, row: 3, widthCells: 4, heightCells: 2 },
    candidates: [{ spec: twoSpec, choices: [] }],
  };
}

describe("useCanvasNodeSwap", () => {
  it("keeps the swap handler while reading the latest card and edit permission", async () => {
    const { props, openContextualDiscovery } = makeProps();
    const { result, rerender } = await renderHook(useCanvasNodeSwap, props);
    const open = result.current.openNodeSwap;
    const cards = props.cellScene!.graph.cards.map((card) => ({
      ...card,
      row: 9,
    }));

    await rerender({ ...props, cellScene: { graph: { cards } } });
    open("join");

    expect(result.current.openNodeSwap).toBe(open);
    expect(openContextualDiscovery.mock.calls[0]?.[0].slot.row).toBe(9);

    await rerender({ ...props, canEditProject: false });
    open("join");

    expect(openContextualDiscovery).toHaveBeenCalledTimes(1);
  });

  it("openNodeSwap offers compatible replacements during a Run", async () => {
    const h = makeProps({ running: true });
    const hook = await renderHook(useCanvasNodeSwap, h.props);
    await React.act(async () => {
      hook.result.current.openNodeSwap("join");
    });
    expect(h.openContextualDiscovery).toHaveBeenCalledTimes(1);
    const session = h.openContextualDiscovery.mock
      .calls[0]?.[0] as ContextualDiscoverySession;
    expect(session).toMatchObject({
      graphId: "graph-1",
      sourceNodeId: "join",
      sourceEndpoint: { kind: "node" },
      sourcePortTitle: "Join",
      direction: "downstream",
      slot: { col: 2, row: 3, widthCells: 4, heightCells: 2 },
    });
    // The fed origin needs a second free input of the same type, so only the
    // two-input node can take this node's place.
    expect(
      session.candidates.map(({ spec, choices }) => ({
        key: catalogNodeKey(spec),
        choices,
      })),
    ).toEqual([{ key: catalogNodeKey(twoSpec), choices: [] }]);
  });

  it("openNodeSwap no-ops without edit permission", async () => {
    const readOnly = makeProps({ canEditProject: false });
    const readOnlyHook = await renderHook(useCanvasNodeSwap, readOnly.props);
    await React.act(async () => {
      readOnlyHook.result.current.openNodeSwap("join");
    });
    expect(readOnly.openContextualDiscovery).not.toHaveBeenCalled();
  });

  it("nodeSwapCandidates returns null for an unknown node or a missing registry", async () => {
    const h = makeProps();
    const hook = await renderHook(useCanvasNodeSwap, h.props);
    expect(hook.result.current.nodeSwapCandidates("missing")).toBeNull();
    const noRegistry = makeProps({ registry: undefined });
    const noRegistryHook = await renderHook(
      useCanvasNodeSwap,
      noRegistry.props,
    );
    expect(noRegistryHook.result.current.nodeSwapCandidates("join")).toBeNull();
  });

  it("swapNode replaces the node atomically during a Run", async () => {
    const h = makeProps({ running: true, contextualDiscovery: swapSession() });
    const hook = await renderHook(useCanvasNodeSwap, h.props);

    const found = hook.result.current.nodeSwapCandidates("join");
    const swap = found?.candidates.find(
      ({ spec }) => catalogNodeKey(spec) === catalogNodeKey(twoSpec),
    );
    expect(swap).toBeDefined();
    const rewiredPort = swap?.links[0]?.choice.candidatePort.name;
    const migratedPort = swap?.origins[0]?.port;

    await React.act(async () => {
      hook.result.current.swapNode({ spec: twoSpec, choices: [] });
    });

    expect(h.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = h.applyAuthoringCommands.mock
      .calls[0]?.[0] as readonly GraphCommand[];
    // add_node + remove_nodes + one rewired edge per link + one origin per migrated origin.
    expect(commands.map((command) => command.kind)).toEqual([
      "add_node",
      "remove_nodes",
      "add_edge",
      "add_origin",
    ]);
    const removed = commandOf(commands, "remove_nodes", 1);
    expect(removed).toEqual({ kind: "remove_nodes", node_ids: ["join"] });

    const added = commandOf(commands, "add_node", 0).node;
    expect(added.id).toMatch(/^node-/);
    expect(added.operator_id).toBe("text.two");
    expect(added.position).toEqual({ x: 120, y: 240 });

    const rewired = commandOf(commands, "add_edge", 2).edge;
    expect(rewired).toMatchObject({
      from_node: "src",
      from_port: "out",
      to_node: added.id,
      to_port: rewiredPort,
      to_plug: null,
      enabled: true,
    });

    const migrated = commandOf(commands, "add_origin", 3).origin;
    expect(migrated.id).toMatch(/^origin-/);
    expect(migrated).toMatchObject({
      to_node: added.id,
      to_port: migratedPort,
      to_plug: null,
      source_card_ids: ["card-1"],
    });

    expect(h.selectOnly).toHaveBeenCalledWith({ nodeIds: [added.id] });
    expect(h.closeContextualDiscovery).toHaveBeenCalledTimes(1);
    expect(h.clearRunError).toHaveBeenCalledTimes(1);
  });

  it("keeps the replacement in the Graph of the node it replaces", async () => {
    const h = makeProps({ contextualDiscovery: swapSession() });
    h.props.nodesRef.current = h.nodes.map((node) => ({
      ...node,
      graphId: "clean",
    }));
    const hook = await renderHook(useCanvasNodeSwap, h.props);

    await React.act(async () => {
      hook.result.current.swapNode({ spec: twoSpec, choices: [] });
    });

    const commands = h.applyAuthoringCommands.mock
      .calls[0]?.[0] as readonly GraphCommand[];
    expect(commandOf(commands, "add_node", 0).node.graph_id).toBe("clean");
  });

  it("swapNode no-ops without edit permission", async () => {
    const h = makeProps({
      contextualDiscovery: swapSession(),
      canEditProject: false,
    });
    const hook = await renderHook(useCanvasNodeSwap, h.props);
    await React.act(async () => {
      hook.result.current.swapNode({ spec: twoSpec, choices: [] });
    });
    expect(h.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(h.selectOnly).not.toHaveBeenCalled();
    expect(h.closeContextualDiscovery).not.toHaveBeenCalled();
  });
});
