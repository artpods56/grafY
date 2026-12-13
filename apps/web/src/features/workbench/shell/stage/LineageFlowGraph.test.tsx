// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import { flowStepsToggleLabel, LineageFlowGraph } from "./LineageFlowGraph";
import { buildStageFlowLayout, type StageFlowInput } from "./stage-flow-model";
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "./stage-sources";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function step(
  id: string,
  operatorId: string,
  title: string,
  outputs: Readonly<Record<string, string>>,
): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(
      nodeSpecFixture({
        operator_id: operatorId,
        title,
        inputs: [],
        outputs: Object.entries(outputs).map(([name, typeId]) =>
          artifactPortFixture({
            name,
            direction: "output",
            artifact_type: { id: typeId, schema_version: 1 },
          }),
        ),
      }),
    ),
  };
}

function edge(source: string, target: string): WorkflowEdge {
  return {
    id: `${source}-${target}`,
    source,
    sourcePort: "out",
    target,
    targetPort: "in",
  };
}

const MATCH = step("match", "llm.match", "Match places", {
  places: "table.data",
});
const FEATURES = step("features", "gis.to_features", "Table to features", {
  features: "geo.feature_collection",
});
const LAYER = step("layer", "gis.map.vector_layer", "Vector layer", {
  layer: "geo.map_layer",
});
const COMPOSE = step("compose", "gis.map.compose", "Compose map", {
  map: "geo.map_document",
});
const DECIDE = step(
  "decide",
  TABLE_APPLY_DECISIONS_OPERATOR_ID,
  "Apply decisions",
  {
    resolved: "table.data",
    decisions: "table.data",
  },
);

function layoutOf(overrides: Partial<StageFlowInput> = {}) {
  return buildStageFlowLayout({
    nodes: [MATCH, FEATURES, LAYER, COMPOSE, DECIDE],
    edges: [
      edge("match", "features"),
      edge("features", "layer"),
      edge("layer", "compose"),
      edge("match", "decide"),
    ],
    origins: [],
    viewers: [],
    viewerEdges: [],
    instanceStates: {},
    artifactTypes: [],
    openPanes: [
      {
        paneId: "p1",
        paneNumber: 1,
        source: { kind: "output", nodeId: "match", port: "places" },
        artifactId: null,
      },
      {
        paneId: "p2",
        paneNumber: 2,
        source: { kind: "output", nodeId: "decide", port: "resolved" },
        artifactId: null,
      },
    ],
    activePaneId: "p1",
    mode: "drawer",
    showAllSteps: false,
    ...overrides,
  });
}

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return container;
}

describe("LineageFlowGraph", () => {
  it("draws nodes over an aria-hidden edge layer, plumbing as a dotted edge", () => {
    const layout = layoutOf();
    const markup = renderToStaticMarkup(
      <LineageFlowGraph
        layout={layout}
        mode="drawer"
        showAllSteps={false}
        onSelectSource={() => {}}
      />,
    );
    expect(markup).toContain('<svg aria-hidden="true"');
    expect(markup).toContain('data-flow-node="step:match"');
    expect(markup).not.toContain('data-flow-node="step:layer"');
    expect(markup).toContain('data-flow-edge="step:match-&gt;step:compose"');
    expect(markup).toContain('data-flow-bridge="2"');
    expect(markup).toContain(
      "<title>2 helper steps: Table to features → Vector layer</title>",
    );
    // No count is drawn on the edge itself.
    expect(markup).not.toContain("+2");
    // The active pane's step, marked shown without a pane number.
    expect(markup).toMatch(
      /data-flow-node="step:match"[^>]*data-flow-active-pane=""/,
    );
    expect(markup).toContain('title="Shown in a pane"');
    expect(markup).not.toContain(">P1<");
  });

  it("gives a step with several outputs port chips, less the review its body opens", () => {
    const container = mount(
      <LineageFlowGraph
        layout={layoutOf()}
        mode="drawer"
        showAllSteps={false}
        onSelectSource={() => {}}
      />,
    );
    const ports = [
      ...container.querySelectorAll(
        "[data-flow-node='step:decide'] [data-flow-port]",
      ),
    ];
    expect(ports.map((port) => port.textContent)).toEqual([
      "resolved",
      "decisions",
    ]);
    expect(
      ports.map((port) => port.hasAttribute("data-flow-port-open")),
    ).toEqual([true, false]);
    expect(
      container.querySelector("[data-flow-node='step:match'] [data-flow-port]"),
    ).toBeNull();
  });

  it("reports a node's primary source, a port's own source, and hovers", () => {
    const onSelectSource = vi.fn();
    const onHoverNode = vi.fn();
    const container = mount(
      <LineageFlowGraph
        layout={layoutOf()}
        mode="drawer"
        showAllSteps={false}
        onSelectSource={onSelectSource}
        onHoverNode={onHoverNode}
      />,
    );
    const decide = container.querySelector<HTMLElement>(
      "[data-flow-node='step:decide']",
    )!;
    React.act(() =>
      decide.querySelector<HTMLElement>("[data-flow-node-main]")!.click(),
    );
    expect(onSelectSource).toHaveBeenLastCalledWith(
      { kind: "decision-queue", nodeId: "decide" },
      expect.objectContaining({ id: "step:decide" }),
      "node",
    );
    React.act(() =>
      decide
        .querySelector<HTMLElement>("[data-flow-port='decisions']")!
        .click(),
    );
    expect(onSelectSource).toHaveBeenLastCalledWith(
      { kind: "output", nodeId: "decide", port: "decisions" },
      expect.objectContaining({ id: "step:decide" }),
      "port",
    );
    expect(onSelectSource).toHaveBeenCalledTimes(2);

    React.act(() => {
      decide.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(onHoverNode).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "step:decide" }),
    );
    React.act(() => {
      decide.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    expect(onHoverNode).toHaveBeenLastCalledWith(null);
  });

  it("dims nodes a query misses and marks the chooser's origin", () => {
    const layout = layoutOf({
      mode: "chooser",
      query: "match",
      originSource: { kind: "output", nodeId: "match", port: "places" },
    });
    const container = mount(
      <LineageFlowGraph
        layout={layout}
        mode="chooser"
        query="match"
        showAllSteps={false}
        onSelectSource={() => {}}
      />,
    );
    const match = container.querySelector("[data-flow-node='step:match']")!;
    expect(match.hasAttribute("data-flow-dimmed")).toBe(false);
    expect(match.querySelector("[data-flow-chip='origin']")?.textContent).toBe(
      "Origin",
    );
    expect(
      container
        .querySelector("[data-flow-node='step:compose']")
        ?.hasAttribute("data-flow-dimmed"),
    ).toBe(true);
  });

  it("words only the exception in the chooser: Related, not Linked", () => {
    const base = layoutOf({ mode: "chooser" });
    const layout = {
      ...base,
      nodes: base.nodes.map((node) =>
        node.id === "step:match"
          ? {
              ...node,
              lineageStatus: "linked" as const,
              relationLabel: "Linked, downstream",
            }
          : node.id === "step:decide"
            ? {
                ...node,
                lineageStatus: "related" as const,
                relationLabel: "Related",
              }
            : node,
      ),
    };
    const container = mount(
      <LineageFlowGraph
        layout={layout}
        mode="chooser"
        showAllSteps={false}
        onSelectSource={() => {}}
      />,
    );
    const match = container.querySelector("[data-flow-node='step:match']")!;
    expect(match.querySelector("[data-flow-chip='lineage']")).toBeNull();
    // The relation still reaches a screen reader.
    expect(
      match.querySelector("[data-flow-node-main]")?.getAttribute("aria-label"),
    ).toContain("Linked, downstream");
    expect(
      container.querySelector(
        "[data-flow-node='step:decide'] [data-flow-chip='lineage']",
      )?.textContent,
    ).toBe("Related");
  });

  it("toggles helper steps with a count, and shows the toggle only when it does something", () => {
    expect(flowStepsToggleLabel({ collapsedPlumbingCount: 2 }, false)).toBe(
      "Show 2 helper steps",
    );
    expect(flowStepsToggleLabel({ collapsedPlumbingCount: 1 }, false)).toBe(
      "Show 1 helper step",
    );
    expect(flowStepsToggleLabel({ collapsedPlumbingCount: 0 }, true)).toBe(
      "Hide helper steps",
    );
    expect(
      flowStepsToggleLabel({ collapsedPlumbingCount: 0 }, false),
    ).toBeNull();

    const onToggle = vi.fn();
    const container = mount(
      <LineageFlowGraph
        layout={layoutOf()}
        mode="drawer"
        showAllSteps={false}
        onToggleShowAllSteps={onToggle}
        onSelectSource={() => {}}
      />,
    );
    const toggle = container.querySelector<HTMLElement>(
      "[data-flow-steps-toggle]",
    );
    expect(toggle?.textContent).toBe("Show 2 helper steps");
    React.act(() => toggle!.click());
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("says so when there is nothing to draw", () => {
    const markup = renderToStaticMarkup(
      <LineageFlowGraph
        layout={layoutOf({ nodes: [], edges: [], openPanes: [] })}
        mode="drawer"
        showAllSteps={false}
        onSelectSource={() => {}}
      />,
    );
    expect(markup).toContain("data-lineage-flow-empty");
  });
});
