// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createWorkflowNodeData,
  type WorkflowNode,
} from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import { FLOW_PANE_OPTION } from "./pane-source-options";
import { flowTileAction, StageFlowPane } from "./StageFlowPane";
import type { StageFlowGraphData, StageFlowOpenPane } from "./stage-flow-model";
import {
  MAX_STAGE_PANES,
  type PaneSource,
  type StageView,
} from "./stage-types";

const roots: Root[] = [];

function mount(element: React.ReactElement): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  React.act(() => root.render(element));
  return host;
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()!;
    React.act(() => root.unmount());
  }
  document.body.innerHTML = "";
});

function step(
  id: string,
  operatorId: string,
  outputs: Readonly<Record<string, string>>,
  ran: Readonly<Record<string, string>> = {},
): WorkflowNode {
  const spec = nodeSpecFixture({
    operator_id: operatorId,
    title: id,
    outputs: Object.entries(outputs).map(([name, typeId]) =>
      artifactPortFixture({
        name,
        direction: "output",
        artifact_type: { id: typeId, schema_version: 1 },
      }),
    ),
  });
  const data = createWorkflowNodeData(spec);
  return {
    id,
    position: { x: 0, y: 0 },
    data:
      Object.keys(ran).length > 0
        ? {
            ...data,
            run: {
              status: "succeeded",
              outputs: Object.entries(ran).map(([port, artifactId]) => ({
                port,
                artifacts: [
                  {
                    artifact_id: artifactId,
                    artifact_type: outputs[port] ?? "table.data",
                    schema_version: 1,
                  },
                ],
              })),
            } as unknown as typeof data.run,
          }
        : data,
  };
}

describe("flowTileAction", () => {
  const p1Source: PaneSource = { kind: "output", nodeId: "match", port: "out" };
  const p2Source: PaneSource = { kind: "output", nodeId: "map", port: "map" };
  const openPanes: readonly StageFlowOpenPane[] = [
    { paneId: "p1", paneNumber: 1, source: p1Source, artifactId: "a1" },
  ];

  it("focuses a pane already showing the clicked source", () => {
    expect(
      flowTileAction({
        source: p1Source,
        node: { openPaneIds: ["p1"] },
        target: "node",
        openPanes,
        paneCount: 2,
        activePaneId: "p-flow",
        flowPaneId: "p-flow",
      }),
    ).toEqual({ kind: "activate", paneId: "p1" });
  });

  it("splits beside a data pane instead of splitting the Data flow tile itself", () => {
    expect(
      flowTileAction({
        source: p2Source,
        node: { openPaneIds: [] },
        target: "node",
        openPanes,
        paneCount: 2,
        activePaneId: "p-flow",
        flowPaneId: "p-flow",
      }),
    ).toEqual({ kind: "split", paneId: "p1", source: p2Source });
  });

  it("splits the Data flow tile itself when it is the only pane", () => {
    expect(
      flowTileAction({
        source: p2Source,
        node: { openPaneIds: [] },
        target: "node",
        openPanes: [],
        paneCount: 1,
        activePaneId: "p-flow",
        flowPaneId: "p-flow",
      }),
    ).toEqual({ kind: "split", paneId: "p-flow", source: p2Source });
  });

  it("replaces a data pane rather than the Data flow tile once the Stage is full", () => {
    expect(
      flowTileAction({
        source: p2Source,
        node: { openPaneIds: [] },
        target: "node",
        openPanes,
        paneCount: MAX_STAGE_PANES,
        activePaneId: "p-flow",
        flowPaneId: "p-flow",
      }),
    ).toEqual({ kind: "set", paneId: "p1", source: p2Source });
  });
});

describe("StageFlowPane", () => {
  const match = step(
    "match",
    "table.match",
    { out: "table.data" },
    { out: "a1" },
  );
  const toFeat = step(
    "to-feat",
    "gis.table.to_features",
    { features: "geo.feature_collection" },
    { features: "a2" },
  );
  const compose = step(
    "compose",
    "gis.map.compose",
    { map: "geo.map_document" },
    { map: "a3" },
  );
  const graph: StageFlowGraphData = {
    nodes: [match, toFeat, compose],
    edges: [
      {
        id: "e1",
        source: "match",
        target: "to-feat",
        sourcePort: "out",
        targetPort: "table",
      },
      {
        id: "e2",
        source: "to-feat",
        target: "compose",
        sourcePort: "features",
        targetPort: "layers",
      },
    ],
    origins: [],
    viewers: [],
    viewerEdges: [],
    instanceStates: {},
    artifactTypes: [],
  };
  const view: StageView = {
    id: "stage",
    root: {
      kind: "split",
      id: "s0",
      axis: "col",
      ratio: 0.65,
      first: { kind: "leaf", paneId: "p1" },
      second: { kind: "leaf", paneId: "p-flow" },
    },
    panes: {
      p1: {
        id: "p1",
        source: { kind: "output", nodeId: "match", port: "out" },
      },
      "p-flow": { id: "p-flow", source: { kind: "flow" } },
    },
    activePaneId: "p1",
    maximizedPaneId: null,
    coordinator: null,
  };

  it("renders live path status, collapses plumbing, opens beside on click, and clears hover on unmount", () => {
    const onSplitBeside = vi.fn();
    const onSetSource = vi.fn();
    const onActivatePane = vi.fn();
    const onClearSelection = vi.fn();
    const onOpenCanvas = vi.fn();
    const onHoverPane = vi.fn();

    const host = mount(
      <StageFlowPane
        pane={view.panes["p-flow"]!}
        meta={{
          isActive: false,
          isMaximized: false,
          paneCount: 2,
          canSplit: true,
          canClose: true,
        }}
        options={[FLOW_PANE_OPTION]}
        graph={graph}
        flow={{
          view,
          activeSourcePaneId: "p1",
          activeSelection: {
            artifactId: "a1",
            items: [{ kind: "row", index: 0 }],
          },
          resolvedByArtifactId: {
            a3: {
              syncMode: "follow",
              sourcePaneId: "p1",
              status: "resolved",
              relationship: "downstream",
              hops: 2,
              rowIndices: [],
              featureMatches: [
                { artifactId: "a2", layerId: null, featureIndex: 0, roles: [] },
              ],
              regionIndices: [],
            },
          },
          paneTitle: (id) => (id === "p1" ? "Match" : id),
          onActivatePane,
          onClearSelection,
          onOpenCanvas,
          onHoverPane,
        }}
        windowControls={{
          onSplitRight: vi.fn(),
          onSplitDown: vi.fn(),
          onToggleMaximize: vi.fn(),
          onClose: vi.fn(),
        }}
        onSplitBeside={onSplitBeside}
        onSetSource={onSetSource}
      />,
    );

    expect(
      host.querySelector("[data-stage-flow-status='brushing']")?.textContent,
    ).toContain("Path: Match (1 row)");
    expect(host.querySelector("[data-flow-node='step:to-feat']")).toBeNull();

    // Toggle all steps to reveal collapsed plumbing
    const toggle = host.querySelector<HTMLButtonElement>(
      "[data-flow-steps-toggle]",
    );
    expect(toggle?.textContent).toBe("Show 1 helper step");
    React.act(() => toggle?.click());
    expect(
      host.querySelector("[data-flow-node='step:to-feat']"),
    ).not.toBeNull();

    // Clicking an unopened node opens it beside the active data pane
    const composeBtn = host.querySelector<HTMLButtonElement>(
      "[data-flow-node='step:compose'] [data-flow-node-main]",
    );
    React.act(() => composeBtn?.click());
    expect(onSplitBeside).toHaveBeenCalledWith("p1", {
      kind: "output",
      nodeId: "compose",
      port: "map",
    });

    // Clear and Canvas buttons fire callbacks
    React.act(() =>
      host.querySelector<HTMLButtonElement>("[data-stage-flow-clear]")?.click(),
    );
    expect(onClearSelection).toHaveBeenCalledTimes(1);
    React.act(() =>
      host
        .querySelector<HTMLButtonElement>("[data-stage-flow-canvas]")
        ?.click(),
    );
    expect(onOpenCanvas).toHaveBeenCalledTimes(1);

    // Unmounting clears any lingering hover highlight
    onHoverPane.mockClear();
    const root = roots.pop()!;
    React.act(() => root.unmount());
    expect(onHoverPane).toHaveBeenCalledWith(null);
  });
});
