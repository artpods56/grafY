// @vitest-environment jsdom

import { expect, it, vi } from "vitest";

import { addNodeCommand } from "../../authoring/graph-document-adapter";
import {
  authoredGraphDocument,
  emptyCanvasDocument,
} from "../../authoring/graph-document";
import { createWorkflowNodeData } from "../../authoring/types";
import { renderHook } from "../../test/renderHook";
import { nodeSpecFixture } from "../../test-fixtures";
import { useSelectionModel } from "./useSelectionModel";

it.each([
  { selected: true, canRunSavedGraph: true, disabled: false },
  { selected: true, canRunSavedGraph: false, disabled: true },
  { selected: false, canRunSavedGraph: true, disabled: true },
])(
  "checks selection and saved graph eligibility during a Run (%o)",
  async ({ selected, canRunSavedGraph, disabled }) => {
    const spec = nodeSpecFixture({ operator_id: "test.step" });
    const node = {
      id: "step",
      data: createWorkflowNodeData(spec),
      position: { x: 0, y: 0 },
      selected,
    };
    const authoredDocument = {
      ...authoredGraphDocument({
        name: "Graph",
        document: emptyCanvasDocument(),
      }),
      nodes: [addNodeCommand(node.id, node.data, node.position).node],
    };

    const { result } = await renderHook(useSelectionModel, {
      registry: {
        nodes: [spec],
        areas: [],
        tasks: [],
        packs: [],
        plugins: [],
        artifact_types: [],
        artifact_conversions: [],
      },
      nodes: [node],
      cardLayer: {
        nodes: [],
        edges: [],
        bindings: [],
        notes: [],
        views: [],
      },
      selectedNodeIds: selected ? [node.id] : [],
      authoredDocument,
      authoredDocumentRef: { current: authoredDocument },
      localAuthoringEnabled: true,
      canvasReady: true,
      running: true,
      canRunSavedGraph,
      updateConfigPatch: vi.fn(),
    });

    expect(result.current.runSelectedDisabled).toBe(disabled);
  },
);
