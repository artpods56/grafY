// @vitest-environment jsdom

import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../artifacts/use-graph-outputs", () => ({
  useInstanceOutputs: ({ nodeId }: { nodeId: string }) => ({
    outputs:
      nodeId === "read"
        ? [
            {
              port: "text",
              value: {},
              artifactType: "scalar.text",
              schemaVersion: 1,
              count: 200,
              isList: true,
              single: null,
            },
          ]
        : [],
    createdAt: null,
    loading: false,
    error: null,
  }),
}));

import type { NodeRegistry } from "@/lib/api";

import {
  button,
  cleanup,
  click,
  render,
  typeInto,
} from "../../dialogs/test-render";
import type { PanelContext, StepsPanelContext } from "../panel-module";

import { canvasGraphs, type CanvasGraphsControls } from "./canvas-graphs";
import { StatusChip } from "./StatusChip";
import { StepsPanel } from "./StepsPanel";
import { stepsModel } from "./steps-model";

const noop = () => undefined;

function context(steps: StepsPanelContext | undefined): PanelContext {
  return {
    workspaceId: "w",
    projectId: "p",
    graphId: "g",
    nodeTitles: {},
    registry: {
      artifact_types: [
        { key: { id: "scalar.text", schema_version: 1 }, title: "Text" },
      ],
    } as unknown as NodeRegistry,
    canSave: true,
    refreshToken: 0,
    steps,
  };
}

function stepsContext(model: StepsPanelContext["model"]): StepsPanelContext {
  return {
    model,
    canEdit: true,
    canStart: true,
    outputTitleOf: (_, port) => (port === "text" ? "Transcription" : port),
    onShowStep: noop,
    onAttention: noop,
    onRunStep: noop,
    onOpenLarge: noop,
    onPickEngine: noop,
    onAddKey: noop,
    onRetryFailed: noop,
    onShowRuns: noop,
    onOpenCall: noop,
    removeConfirm: () => null,
    onRemoveFromList: noop,
    onPlaceOutput: noop,
    onSaveOutput: noop,
    onAddStep: noop,
    onAddFiles: noop,
  };
}

describe("StepsPanel", () => {
  it("says outputs appear later on a draft", () => {
    const html = renderToStaticMarkup(
      <StepsPanel {...context(undefined)} projectId={null} />,
    );
    expect(html).toContain("Outputs appear once a step has run.");
  });

  it("offers Add a step and Add files on an empty Graph", () => {
    const model = stepsModel({
      nodes: [],
      edges: [],
      states: {},
      keys: {},
      blocked: [],
    });
    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );
    expect(html).toContain("No steps yet.");
    expect(html).toContain("Add step");
    expect(html).toContain("Add files");
  });

  it("puts Needs attention first, then the steps and their outputs", () => {
    const model = stepsModel({
      nodes: [
        {
          id: "read",
          title: "Read document",
          operatorId: "mistral.ocr",
          kind: "step",
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
      states: {
        read: {
          state: "failed",
          lastResultFingerprint: "f",
          errorCode: "items_failed",
          errorDetail: { count: 2, total: 200, attempted: 200, first: 56 },
        },
      },
      keys: {},
      blocked: [],
      canRemoveItem: () => true,
    });
    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );
    expect(html.indexOf("Needs attention")).toBeLessThan(
      html.indexOf('data-step-row="read"'),
    );
    expect(html).toContain("Retry failed pages");
    expect(html).toContain("Remove from the list");
    expect(html).toContain("1 step");
    expect(html).toContain("1 failed");
    expect(html).toContain("Transcription");
    expect(html).toContain("Text");
    expect(html).toContain("200 pages");
    expect(html).toContain("From an earlier version of this step");
    expect(html).toContain("Place on canvas");
    expect(html).toContain('data-flow-mark="step:failed"');
    expect(html).toContain("data-steps-footer");
    // A type label, never the raw type key.
    expect(html).not.toContain("scalar.text@1");
  });

  it("draws the DAG spine between connected steps and hides filter tabs when healthy", () => {
    const model = stepsModel({
      nodes: [
        {
          id: "first",
          title: "Read document",
          operatorId: "mistral.ocr",
          kind: "step",
          position: { x: 0, y: 0 },
        },
        {
          id: "second",
          title: "Draw boxes",
          operatorId: "image.draw",
          kind: "step",
          position: { x: 200, y: 0 },
        },
      ],
      edges: [{ source: "first", target: "second", enabled: true }],
      states: {
        first: { state: "fresh", lastResultFingerprint: "a" },
        second: { state: "fresh", lastResultFingerprint: "b" },
      },
      keys: {},
      blocked: [],
    });
    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain('data-flow-mark="step:upToDate"');
    expect(html).toContain("below");
    expect(html).toContain("above");
    expect(html).toContain("2 steps");
  });
});

describe("StatusChip", () => {
  it("shows a word beside its dot", () => {
    const html = renderToStaticMarkup(<StatusChip chip="outOfDate" />);
    expect(html).toContain("Out of date");
    expect(html).toContain('data-status-chip="outOfDate"');
  });
});

describe("Graphs panel", () => {
  afterEach(cleanup);

  function mount(
    overrides: Partial<CanvasGraphsControls> = {},
    canEdit = true,
    canStart = true,
  ) {
    const nodes = ["read", "crop", "locate", "loose"].map((id, x) => ({
      id,
      title: id,
      kind: "step" as const,
      position: { x, y: 0 },
      operatorId: "test",
    }));
    const edges = [{ source: "crop", target: "locate", enabled: true }];
    const model = stepsModel({
      nodes,
      edges,
      states: {},
      blocked: [],
      keys: {},
    });
    const graphs: CanvasGraphsControls = {
      groups: canvasGraphs(nodes, edges, [
        {
          id: "maps",
          title: "Maps",
          nodeIds: ["read"],
          memberIds: ["read", "card"],
        },
      ]),
      activeId: "maps",
      isolatedId: null,
      hiddenIds: new Set<string>(),
      collapsedIds: new Set<string>(),
      selectedIds: ["loose"],
      canRun: true,
      onFocus: vi.fn(),
      onRename: vi.fn(),
      onRun: vi.fn(),
      onToggleHidden: vi.fn(),
      onToggleIsolate: vi.fn(),
      onToggleCollapsed: vi.fn(),
      onNameSelection: vi.fn(),
      onChangeMembers: vi.fn(),
      onDissolve: vi.fn(),
      ...overrides,
    };
    render(
      <StepsPanel
        {...context({ ...stepsContext(model), canEdit, canStart, graphs })}
      />,
    );
    return graphs;
  }

  function get<T extends HTMLElement = HTMLElement>(selector: string) {
    const found = document.querySelector<T>(selector);
    if (!found) throw new Error("Missing " + selector);
    return found;
  }

  function menuItem(label: string) {
    const found = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((item) => item.textContent?.trim() === label);
    if (!found) throw new Error("Missing menu item " + label);
    return found;
  }

  function actions(title = "Maps") {
    click(get('[aria-label="Actions for ' + title + '"]'));
  }

  it("keeps outputs and keyboard travel across groups, filters by title and selects loose steps", () => {
    const graphs = mount();
    expect(get('[aria-label="Focus Maps"]').getAttribute("aria-current")).toBe(
      "true",
    );
    click(get('[aria-label="Focus Maps"]'));
    expect(graphs.onFocus).toHaveBeenCalledWith(graphs.groups[0]);
    expect(get('[data-graph-group="maps"]').textContent).toContain(
      "Transcription",
    );
    const first = get('[data-step-row="read"]');
    first.focus();
    React.act(() => {
      first.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(get('[data-step-row="crop"]'));
    const search = get<HTMLInputElement>(
      '[aria-label="Search graphs and steps"]',
    );
    typeInto(search, "maps");
    expect(document.querySelectorAll("[data-graph-group]")).toHaveLength(1);
    expect(document.body.textContent).toContain("Transcription");
    typeInto(search, "");
    click(get('[aria-label="Select loose steps"]'));
    expect(graphs.onFocus).toHaveBeenCalledWith(graphs.groups[2]);
    click(button("Name selection…"));
    typeInto(get<HTMLInputElement>('[role="dialog"] input'), "  Index  ");
    click(button("Name graph"));
    expect(graphs.onNameSelection).toHaveBeenCalledWith("Index");
  });

  it("names the connected component independently of the current selection", () => {
    const graphs = mount();
    actions("Unnamed graph 1");
    click(menuItem("Name graph…"));
    typeInto(get<HTMLInputElement>('[role="dialog"] input'), "Locations");
    click(button("Name graph"));
    expect(graphs.onRename).toHaveBeenCalledWith(graphs.groups[1], "Locations");
    expect(graphs.onNameSelection).not.toHaveBeenCalled();
  });

  it("renames a graph and dissolves it only after confirmation", () => {
    const graphs = mount({ selectedIds: ["card"] });
    expect(document.body.textContent).not.toContain("Name selection…");
    actions();
    click(menuItem("Rename graph…"));
    const name = get<HTMLInputElement>('[role="dialog"] input');
    expect(name.value).toBe("Maps");
    typeInto(name, "Old maps");
    click(button("Rename"));
    expect(graphs.onRename).toHaveBeenCalledWith(graphs.groups[0], "Old maps");
    actions();
    click(menuItem("Dissolve graph…"));
    expect(graphs.onDissolve).not.toHaveBeenCalled();
    click(button("Dissolve graph"));
    expect(graphs.onDissolve).toHaveBeenCalledWith(graphs.groups[0]);
  });

  it("runs just the requested group and updates membership for cards and steps", () => {
    const graphs = mount({ selectedIds: ["card", "loose"] });
    actions();
    click(menuItem("Run graph"));
    expect(graphs.onRun).toHaveBeenCalledWith(graphs.groups[0]);
    actions();
    click(menuItem("Add selection"));
    expect(graphs.onChangeMembers).toHaveBeenCalledWith(
      graphs.groups[0],
      "add",
    );
    actions();
    click(menuItem("Remove selection"));
    expect(graphs.onChangeMembers).toHaveBeenCalledWith(
      graphs.groups[0],
      "remove",
    );
  });

  it("keeps visibility reversible in read-only mode and hides mutations", () => {
    const graphs = mount(
      { hiddenIds: new Set(["maps"]), activeId: null },
      false,
      false,
    );
    actions();
    expect(document.body.textContent).not.toContain("Run graph");
    expect(document.body.textContent).not.toContain("Rename graph");
    expect(document.body.textContent).not.toContain("Add selection");
    expect(document.body.textContent).not.toContain("Dissolve graph");
    click(menuItem("Show graph"));
    expect(graphs.onToggleHidden).toHaveBeenCalledWith(graphs.groups[0]);
    cleanup();
    const isolated = mount({ isolatedId: "maps" }, false, false);
    actions();
    click(menuItem("Exit isolation"));
    expect(isolated.onToggleIsolate).toHaveBeenCalledWith(isolated.groups[0]);
  });

  it("explains a move from a different graph and keeps a blocked run disabled", () => {
    const graphs = mount({
      groups: canvasGraphs(
        [{ id: "read" }, { id: "loose" }, { id: "crop" }, { id: "locate" }],
        [{ source: "crop", target: "locate" }],
        [
          { id: "maps", title: "Maps", nodeIds: ["read"] },
          { id: "index", title: "Index", nodeIds: ["loose"] },
        ],
      ),
      activeId: "index",
      canRun: false,
    });
    actions();
    expect(menuItem("Run graph").getAttribute("aria-disabled")).toBe("true");
    click(menuItem("Move selection here"));
    expect(graphs.onChangeMembers).toHaveBeenCalledWith(
      graphs.groups[0],
      "add",
    );
    expect(graphs.onRun).not.toHaveBeenCalled();
  });
});
