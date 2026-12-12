// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkflowNode } from "../../authoring/types";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import type { StageFlowGraphData } from "./stage-flow-model";
import {
  flowDrawerAction,
  StageFlowDrawer,
  type StageFlowDrawerProps,
} from "./StageFlowDrawer";
import type { PaneSource, StageView } from "./stage-types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function ranStep(id: string, title: string, artifactId: string): WorkflowNode {
  const data = createWorkflowNodeData(
    nodeSpecFixture({
      operator_id: `op.${id}`,
      title,
      inputs: [],
      outputs: [
        artifactPortFixture({
          name: "out",
          direction: "output",
          artifact_type: { id: "table.data", schema_version: 1 },
        }),
      ],
    }),
  );
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      ...data,
      run: {
        status: "succeeded",
        outputs: [
          {
            port: "out",
            artifacts: [
              {
                artifact_id: artifactId,
                artifact_type: "table.data",
                schema_version: 1,
              },
            ],
          },
        ],
      } as unknown as typeof data.run,
    },
  };
}

const GRAPH: StageFlowGraphData = {
  nodes: [
    ranStep("ocr", "OCR", "art-ocr"),
    ranStep("match", "Match places", "art-match"),
    ranStep("table", "Register", "art-table"),
  ],
  edges: [
    {
      id: "e1",
      source: "ocr",
      sourcePort: "out",
      target: "match",
      targetPort: "in",
    },
    {
      id: "e2",
      source: "match",
      sourcePort: "out",
      target: "table",
      targetPort: "in",
    },
  ],
  origins: [],
  viewers: [],
  viewerEdges: [],
  instanceStates: {},
  artifactTypes: [],
};

const OCR_OUT: PaneSource = { kind: "output", nodeId: "ocr", port: "out" };
const MATCH_OUT: PaneSource = { kind: "output", nodeId: "match", port: "out" };
const TABLE_OUT: PaneSource = { kind: "output", nodeId: "table", port: "out" };

const VIEW: StageView = {
  id: "view",
  root: {
    kind: "split",
    id: "s1",
    axis: "row",
    ratio: 0.5,
    first: { kind: "leaf", paneId: "p1" },
    second: { kind: "leaf", paneId: "p2" },
  },
  panes: {
    p1: { id: "p1", source: MATCH_OUT },
    p2: { id: "p2", source: TABLE_OUT },
  },
  activePaneId: "p1",
  maximizedPaneId: null,
  coordinator: null,
};

const TITLES: Readonly<Record<string, string>> = {
  p1: "Match places · out",
  p2: "Register · out",
};

function props(
  overrides: Partial<StageFlowDrawerProps> = {},
): StageFlowDrawerProps {
  return {
    graph: GRAPH,
    view: VIEW,
    activeSourcePaneId: null,
    activeSelection: null,
    resolvedByArtifactId: {},
    paneTitle: (paneId) => TITLES[paneId] ?? paneId,
    onActivatePane: vi.fn(),
    onSplitBeside: vi.fn(),
    onSetSource: vi.fn(),
    onClearSelection: vi.fn(),
    onOpenCanvas: vi.fn(),
    onClose: vi.fn(),
    onHoverPane: vi.fn(),
    ...overrides,
  };
}

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return container;
}

function nodeMain(container: HTMLElement, id: string): HTMLElement {
  const main = container.querySelector<HTMLElement>(
    `[data-flow-node='${id}'] [data-flow-node-main]`,
  );
  if (!main) throw new Error(`no node ${id}`);
  return main;
}

describe("flowDrawerAction", () => {
  const openPanes = [
    { paneId: "p1", paneNumber: 1, source: MATCH_OUT, artifactId: null },
  ];
  const base = {
    node: { openPaneIds: [] as string[] },
    target: "port" as const,
    openPanes,
    paneCount: 1,
    activePaneId: "p1",
  };

  it("focuses the pane showing that exact source", () => {
    expect(flowDrawerAction({ ...base, source: MATCH_OUT })).toEqual({
      kind: "activate",
      paneId: "p1",
    });
  });

  it("focuses a node's pane from its body, but not from another port", () => {
    const decisions: PaneSource = {
      kind: "output",
      nodeId: "match",
      port: "decisions",
    };
    const node = { openPaneIds: ["p1"] };
    expect(
      flowDrawerAction({ ...base, node, target: "node", source: decisions }),
    ).toEqual({ kind: "activate", paneId: "p1" });
    expect(
      flowDrawerAction({ ...base, node, target: "port", source: decisions }),
    ).toEqual({ kind: "split", paneId: "p1", source: decisions });
  });

  it("opens beside the active pane, or in it once the Stage is full", () => {
    expect(flowDrawerAction({ ...base, source: OCR_OUT })).toEqual({
      kind: "split",
      paneId: "p1",
      source: OCR_OUT,
    });
    expect(
      flowDrawerAction({ ...base, paneCount: 4, source: OCR_OUT }),
    ).toEqual({ kind: "set", paneId: "p1", source: OCR_OUT });
  });
});

describe("StageFlowDrawer", () => {
  it("names the active pane while nothing is selected", () => {
    const container = mount(<StageFlowDrawer {...props()} />);
    const status = container.querySelector("[data-stage-flow-status]");
    expect(status?.getAttribute("data-stage-flow-status")).toBe("idle");
    expect(status?.textContent).toBe(
      "Active: Match places · out · Click a step to open beside or focus",
    );
    expect(container.querySelector("[data-stage-flow-clear]")).toBeNull();
    expect(
      container.querySelector("[data-flow-node='step:match']")?.textContent,
    ).toContain("P1");
  });

  it("states the path a selection takes and clears it", () => {
    const onClearSelection = vi.fn();
    const container = mount(
      <StageFlowDrawer
        {...props({
          activeSourcePaneId: "p1",
          activeSelection: {
            artifactId: "art-match",
            items: [{ kind: "row", index: 2 }],
          },
          resolvedByArtifactId: {
            "art-table": {
              syncMode: "follow",
              sourcePaneId: "p1",
              status: "resolved",
              relationship: "downstream",
              rowIndices: [4],
              featureMatches: [],
              regionIndices: [],
            },
          },
          onClearSelection,
        })}
      />,
    );
    expect(
      container.querySelector("[data-stage-flow-status]")?.textContent,
    ).toBe("Path: Match places · out (1 row) → 1 linked pane");
    expect(
      container
        .querySelector("[data-flow-edge='step:match->step:table']")
        ?.getAttribute("data-flow-edge-state"),
    ).toBe("active");
    expect(
      container
        .querySelector("[data-flow-node='step:table']")
        ?.getAttribute("data-flow-status"),
    ).toBe("linked");
    React.act(() =>
      container.querySelector<HTMLElement>("[data-stage-flow-clear]")!.click(),
    );
    expect(onClearSelection).toHaveBeenCalledTimes(1);
  });

  it("focuses an open step and opens a closed one beside the active pane", () => {
    const onActivatePane = vi.fn();
    const onSplitBeside = vi.fn();
    const container = mount(
      <StageFlowDrawer {...props({ onActivatePane, onSplitBeside })} />,
    );
    React.act(() => nodeMain(container, "step:table").click());
    expect(onActivatePane).toHaveBeenCalledExactlyOnceWith("p2");
    React.act(() => nodeMain(container, "step:ocr").click());
    expect(onSplitBeside).toHaveBeenCalledExactlyOnceWith("p1", OCR_OUT);
  });

  it("reports the hovered node's pane, and closes or leaves for the canvas", () => {
    const onHoverPane = vi.fn();
    const onClose = vi.fn();
    const onOpenCanvas = vi.fn();
    const container = mount(
      <StageFlowDrawer {...props({ onHoverPane, onClose, onOpenCanvas })} />,
    );
    const table = container.querySelector("[data-flow-node='step:table']")!;
    React.act(() => {
      table.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(onHoverPane).toHaveBeenLastCalledWith("p2");
    const ocr = container.querySelector("[data-flow-node='step:ocr']")!;
    React.act(() => {
      // React reads a move between its own nodes from the `mouseout`.
      table.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: ocr }),
      );
    });
    expect(onHoverPane).toHaveBeenLastCalledWith(null);

    React.act(() =>
      container.querySelector<HTMLElement>("[data-stage-flow-canvas]")!.click(),
    );
    expect(onOpenCanvas).toHaveBeenCalledTimes(1);
    const close = container.querySelector<HTMLElement>(
      "[data-stage-flow-close]",
    );
    expect(close?.getAttribute("aria-label")).toBe("Hide flow");
    React.act(() => close!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
