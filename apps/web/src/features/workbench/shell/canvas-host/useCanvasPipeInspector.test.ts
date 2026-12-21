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
      openGraphId: "graph",
      localAuthoringEnabled,
      running: true,
      inspectedPipe: {
        graphId: "graph",
        pipeId: edge.id,
        anchor: { x: 0, y: 0 },
      },
      closeInspectedPipe: vi.fn(),
      authoredDocument: {
        name: "Graph",
        nodes: [],
        edges: [],
        agents: [],
        origins: [],
      },
      artifactViewers: {
        nodes: [],
        edges: [],
        bindings: [],
        annotations: [],
        views: [],
      },
      nodes: [],
      canvasEdges: [edge],
      artifactOriginCanvasEdges: [],
      artifactViewerCanvasEdges: [],
      updateEdge: vi.fn(),
      applyAuthoringCommands: vi.fn(),
      updateArtifactViewerEdge: vi.fn(),
      removeWithUndo: vi.fn(),
    });

    expect(result.current.pipeInspector?.editable).toBe(localAuthoringEnabled);
  },
);
