// @vitest-environment jsdom

import { expect, it, vi } from "vitest";

import { renderHook } from "../../test/renderHook";
import { useCanvasPipeInspector } from "./useCanvasPipeInspector";

it.each([true, false])(
  "uses local authoring rights for an inspected pipe during a Run (%s)",
  async (localAuthoringEnabled) => {
    const edge = {
      id: "wire",
      source: "a",
      sourcePort: "out",
      target: "b",
      targetPort: "in",
    };

    const { result } = await renderHook(useCanvasPipeInspector, {
      projectId: "project",
      localAuthoringEnabled,
      running: true,
      inspectedPipe: {
        graphId: "project",
        pipeId: edge.id,
        anchor: { x: 0, y: 0 },
      },
      closeInspectedPipe: vi.fn(),
      authoredDocument: {
        name: "Graph",
        graphs: [],
        nodes: [],
        edges: [],
        origins: [],
        cards: [],
        bindings: [],
        notes: [],
        views: [],
      },
      cardLayer: {
        nodes: [],
        edges: [],
        bindings: [],
        notes: [],
        views: [],
      },
      nodes: [],
      canvasEdges: [edge],
      artifactOriginCanvasEdges: [],
      artifactCardCanvasEdges: [],
      updateEdge: vi.fn(),
      applyAuthoringCommands: vi.fn(),
      updateArtifactCardEdge: vi.fn(),
      removeWithUndo: vi.fn(),
    });

    expect(result.current.pipeInspector?.editable).toBe(localAuthoringEnabled);
  },
);
