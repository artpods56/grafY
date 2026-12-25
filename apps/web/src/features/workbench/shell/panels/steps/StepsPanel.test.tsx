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

import type { GraphMenuModel } from "../../project-bar/use-graph-menu";
import {
  canvasGraphs,
  type CanvasGraphGroup,
  type CanvasGraphsControls,
} from "./canvas-graphs";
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

function failedModel() {
  return stepsModel({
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
    const model = failedModel();
    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );
    expect(html.indexOf("Needs attention")).toBeLessThan(
      html.indexOf('data-step-row="read"'),
    );
    expect(html).not.toContain("data-attention-row");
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

  it("counts concurrent working steps without attributing one step's progress to all", () => {
    const model = stepsModel({
      nodes: ["a", "b"].map((id, x) => ({
        id,
        title: id,
        operatorId: "read",
        kind: "step",
        position: { x, y: 0 },
      })),
      edges: [],
      states: {
        a: { state: "running", lastResultFingerprint: null },
        b: { state: "running", lastResultFingerprint: null },
      },
      keys: {},
      blocked: [],
      itemsOf: () => ({ done: 1, total: 10 }),
    });

    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );

    expect(html).toContain("Working on 2 steps");
    expect(html).toContain("Runs");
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
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem("grafy-graph-layout");
  });

  function mount(
    overrides: Partial<CanvasGraphsControls> = {},
    canEdit = true,
    canStart = true,
    custom: Partial<StepsPanelContext> = {},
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
      canRun: (graph) => graph.nodeIds.length > 0,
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
    function ProjectPanel() {
      const [focused, setFocused] = React.useState<CanvasGraphGroup | null>(
        null,
      );
      const canvas = {
        ...graphs,
        activeId: focused
          ? focused.kind === "loose"
            ? null
            : focused.id
          : graphs.activeId,
        selectedIds: focused?.nodeIds ?? graphs.selectedIds,
        onFocus(group: CanvasGraphGroup) {
          graphs.onFocus(group);
          setFocused(group);
        },
      };
      return (
        <StepsPanel
          {...context({
            ...stepsContext(model),
            canEdit,
            canStart,
            graphs: canvas,
            ...custom,
          })}
        />
      );
    }
    render(<ProjectPanel />);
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

  function chooseLayout(name: string) {
    const option = get(
      '[role="radiogroup"][aria-label="Graph layout"] [title="' + name + '"]',
    );
    click(option);
    expect(option.closest('[role="radio"]')?.getAttribute("aria-checked")).toBe(
      "true",
    );
  }

  it("reuses a named graph as a step from its actions", () => {
    const onReuseAsStep = vi.fn();
    mount({ onReuseAsStep });

    actions();
    click(menuItem("Reuse as a step"));

    expect(onReuseAsStep).toHaveBeenCalledWith(
      expect.objectContaining({ id: "maps", kind: "named" }),
    );
  });

  it("offers no reuse where the Project cannot take a new Graph", () => {
    mount();

    actions();

    expect(() => menuItem("Reuse as a step")).toThrow("Missing menu item");
  });

  it("discloses a group's list independently of its canvas capsule and preserves keyboard travel", () => {
    const graphs = mount({ collapsedIds: new Set(["maps"]) });
    const first = get('[aria-label^="Focus Maps"]');
    first.focus();
    React.act(() => {
      first.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(
      get('[aria-label="Focus Unnamed graph 1"]'),
    );
    click(get('[aria-label="Hide steps in Maps"]'));
    expect(document.querySelector('[data-step-row="read"]')).toBeNull();
    expect(graphs.onToggleCollapsed).not.toHaveBeenCalled();
    click(get('[aria-label="Show steps in Maps"]'));
    expect(get('[data-step-row="read"]').textContent).toBe("read");
    actions();
    click(menuItem("Expand graph"));
    expect(graphs.onToggleCollapsed).toHaveBeenCalledWith(graphs.groups[0]);
  });

  it("navigates one live group at a time, including loose steps, and scopes its shortcuts", () => {
    const graphs = mount();
    chooseLayout("Graph navigator");
    expect(get('[aria-label="Steps in Maps"]').textContent).toContain(
      "Transcription",
    );
    expect(document.querySelector('[data-step-row="crop"]')).toBeNull();
    click(get('[aria-label="Focus Unnamed graph 1"]'));
    expect(
      get('[aria-label="Steps in Unnamed graph 1"]').textContent,
    ).toContain("crop");
    expect(document.querySelector('[data-step-row="read"]')).toBeNull();
    click(get('[aria-label="Run graph"]'));
    click(get('[aria-label="Isolate graph"]'));
    expect(graphs.onRun).toHaveBeenCalledWith(graphs.groups[1]);
    expect(graphs.onToggleIsolate).toHaveBeenCalledWith(graphs.groups[1]);
    click(get('[aria-label="Select loose steps"]'));
    expect(get('[aria-label="Steps in Loose steps"]').textContent).toContain(
      "loose",
    );
    expect(document.querySelector('[aria-label="Run graph"]')).toBeNull();
  });

  it("keeps the active navigator row in view when focus or its filtered position changes", () => {
    mount();
    chooseLayout("Graph navigator");
    const focus = get('[aria-label="Focus Unnamed graph 1"]');
    const reveal = vi.fn();
    focus.closest<HTMLElement>("[data-graph-group]")!.scrollIntoView = reveal;
    click(focus);
    expect(reveal).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
    });
    const search = get<HTMLInputElement>(
      '[aria-label="Search graphs and steps"]',
    );
    reveal.mockClear();
    typeInto(search, "crop");
    expect(reveal).toHaveBeenCalledOnce();
    // Typing more into the same filter should leave manual scrolling alone.
    reveal.mockClear();
    typeInto(search, "cro");
    expect(reveal).not.toHaveBeenCalled();
  });

  it("previews only internal connections, opens matches and remembers only the layout", () => {
    mount();
    chooseLayout("Visual outline");
    expect(document.querySelectorAll("[data-graph-preview]")).toHaveLength(3);
    expect(document.querySelectorAll("[data-graph-preview] path")).toHaveLength(
      1,
    );
    expect(
      document.querySelectorAll('[data-graph-preview="maps"] path'),
    ).toHaveLength(0);
    expect(document.querySelectorAll("[data-step-row]")).toHaveLength(0);
    click(get('[aria-label="Show steps in Maps"]'));
    expect(get('[data-graph-group="maps"]').textContent).toContain(
      "Transcription",
    );
    const search = get<HTMLInputElement>(
      '[aria-label="Search graphs and steps"]',
    );
    typeInto(search, "locate");
    expect(document.querySelectorAll("[data-graph-group]")).toHaveLength(1);
    expect(get('[data-step-row="locate"]').textContent).toBe("locate");
    cleanup();
    mount();
    expect(
      get<HTMLInputElement>('[aria-label="Search graphs and steps"]').value,
    ).toBe("");
    expect(document.querySelectorAll("[data-graph-preview]")).toHaveLength(3);
    expect(document.querySelectorAll("[data-step-row]")).toHaveLength(0);
    chooseLayout("Minimal outline");
    expect(document.querySelectorAll("[data-step-row]")).toHaveLength(4);
  });

  it.each(["Minimal outline", "Graph navigator", "Visual outline"])(
    "keeps the attention index compact and actionable in %s",
    (name) => {
      const model = failedModel();
      const onShowStep = vi.fn();
      const onAttention = vi.fn();
      const onReviewOutput = vi.fn();
      const onRemoveFromList = vi.fn();
      mount({}, true, true, {
        model,
        onShowStep,
        onAttention,
        onReviewOutput,
        onRemoveFromList,
        removeConfirm: () => ({
          title: "Remove page 57?",
          body: "Remove page 57 from the list?",
        }),
      });
      chooseLayout(name);
      const toggle = get('[aria-label^="Needs attention "]');
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelectorAll("[data-attention-row]")).toHaveLength(0);
      click(toggle);
      expect(get('[aria-label^="Focus Maps"]')).toBeTruthy();
      click(get('[aria-label$="Show Read document on canvas"]'));
      expect(onShowStep).toHaveBeenCalledWith("read");
      click(button("Retry failed pages"));
      expect(onAttention).toHaveBeenCalledWith(model.attention[0]);
      click(button("Review failed pages"));
      expect(onReviewOutput).toHaveBeenCalledWith("read", null, {
        failed: true,
      });
      click(button("Remove from the list"));
      expect(onRemoveFromList).not.toHaveBeenCalled();
      const confirm = Array.from(
        get('[role="dialog"]').querySelectorAll("button"),
      ).find((button) => button.textContent === "Remove from the list");
      if (!confirm) throw new Error("Missing removal confirmation");
      click(confirm);
      expect(onRemoveFromList).toHaveBeenCalledWith("read", 56);
      click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(document.querySelectorAll("[data-attention-row]")).toHaveLength(0);
    },
  );

  it("retains the active status filter across layout switches and lets users clear it", () => {
    mount({}, true, true, { model: failedModel() });
    function filter(label: string) {
      click(get('[aria-label^="Filter steps"]'));
      const item = Array.from(
        document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
      ).find((item) => item.textContent?.startsWith(label));
      if (!item) throw new Error("Missing filter " + label);
      click(item);
    }
    filter("Needs attention");
    expect(get('[aria-label^="Filter steps"]').textContent).toBe(
      "Needs attention",
    );
    chooseLayout("Visual outline");
    expect(get('[data-step-row="read"]').textContent).toBe("Read document");
    filter("All");
    expect(document.querySelectorAll("[data-step-row]")).toHaveLength(0);
  });

  it("keeps navigation and review available without run or edit permission", () => {
    const onReviewOutput = vi.fn();
    const onShowStep = vi.fn();
    mount({}, false, false, {
      model: failedModel(),
      onReviewOutput,
      onShowStep,
    });
    chooseLayout("Graph navigator");
    expect(document.querySelector('[aria-label="Run graph"]')).toBeNull();
    click(get('[aria-label^="Needs attention "]'));
    expect(document.body.textContent).not.toContain("Retry failed pages");
    expect(document.body.textContent).not.toContain("Remove from the list");
    click(get('[aria-label$="Show Read document on canvas"]'));
    expect(onShowStep).toHaveBeenCalledWith("read");
    click(button("Review failed pages"));
    expect(onReviewOutput).toHaveBeenCalledWith("read", null, { failed: true });
  });

  it("keeps outputs and keyboard travel across groups, filters by title and selects loose steps", () => {
    const graphs = mount();
    expect(get('[aria-label^="Focus Maps"]').getAttribute("aria-current")).toBe(
      "true",
    );
    click(get('[aria-label^="Focus Maps"]'));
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
      canRun: () => false,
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

  it("shows Run out of date, inline graph run and the stale dot in the Graphs panel", () => {
    const onRunOutOfDate = vi.fn();
    const graphs = mount({}, true, true, {
      model: failedModel(),
      onRunOutOfDate,
      canRunAll: true,
    });
    const runStale = get("[data-run-stale]");
    expect(runStale.textContent).toContain("Run out of date (1)");
    click(runStale);
    expect(onRunOutOfDate).toHaveBeenCalledOnce();

    expect(document.querySelector("[data-graph-stale]")).not.toBeNull();
    click(get('[data-graph-run="maps"]'));
    expect(graphs.onRun).toHaveBeenCalledWith(graphs.groups[0]);
  });

  describe("the Project's Graphs", () => {
    function projectGraph(id: string, name: string, calls: string[] = []) {
      return {
        id,
        name,
        document: {
          nodes: calls.map((callee) => ({
            id: `call-${callee}`,
            kind: "call",
            operator_id: callee,
          })),
        },
      };
    }
    const main = projectGraph("main", "Main", ["sub"]);
    const sub = projectGraph("sub", "Normalise spelling");
    const report = projectGraph("report", "Report");

    function mountGraphs(overrides: Record<string, unknown> = {}) {
      const graphMenu = {
        graphs: [main, sub, report],
        openGraph: main,
        canEdit: true,
        canDelete: true,
        canSwitch: true,
        blockedReason: null,
        backLabel: null,
        switchTo: vi.fn(),
        add: vi.fn(),
        duplicate: vi.fn(),
        requestRename: vi.fn(),
        requestDelete: vi.fn(),
        back: vi.fn(),
        ...overrides,
      } as unknown as GraphMenuModel;
      mount({}, true, true, { graphMenu });
      return graphMenu;
    }

    function rows() {
      return Array.from(
        document.querySelectorAll<HTMLElement>("[data-project-graph]"),
      );
    }

    it("lists every Graph under its own name and marks the open one", () => {
      const menu = mountGraphs();

      expect(rows().map((row) => row.title)).toEqual([
        "Main",
        "Normalise spelling",
        "Report",
      ]);
      expect(rows().map((row) => row.getAttribute("aria-current"))).toEqual([
        "true",
        null,
        null,
      ]);
      click(get('[data-project-graph="report"]'));
      expect(menu.switchTo).toHaveBeenCalledWith("report");
      click(button("New graph…"));
      expect(menu.add).toHaveBeenCalledOnce();
    });

    it("says where a Graph is used only when another Graph calls it", () => {
      mountGraphs();

      const uses = document.querySelectorAll<HTMLElement>(
        "[data-graph-used-in]",
      );
      expect(uses).toHaveLength(1);
      expect(uses[0]?.closest("[data-project-graph]")).toBe(
        get('[data-project-graph="sub"]'),
      );
      expect(uses[0]?.textContent).toBe("Used in 1 graph");
      expect(uses[0]?.title).toBe("Used by “Main”");
    });

    it("offers Rename, Duplicate and Delete on the first Graph", () => {
      const menu = mountGraphs();
      const openActions = () => click(get('[aria-label="Actions for Main"]'));

      openActions();
      click(menuItem("Rename graph…"));
      openActions();
      click(menuItem("Duplicate graph"));
      openActions();
      click(menuItem("Delete graph…"));

      expect(menu.requestRename).toHaveBeenCalledWith("main");
      expect(menu.duplicate).toHaveBeenCalledWith("main");
      expect(menu.requestDelete).toHaveBeenCalledWith("main");
    });

    it("disables Delete on the only Graph", () => {
      mountGraphs({ graphs: [report], openGraph: report, canDelete: false });

      click(get('[aria-label="Actions for Report"]'));

      expect(menuItem("Delete graph…").getAttribute("aria-disabled")).toBe(
        "true",
      );
    });

    it("hides the list from a viewer of a single-Graph Project", () => {
      mountGraphs({ graphs: [report], openGraph: report, canEdit: false });

      expect(document.querySelector("[data-project-graphs]")).toBeNull();
    });

    it("offers the way back only inside a call", () => {
      mountGraphs({ openGraph: sub });
      expect(document.body.textContent).not.toContain("Back to");
      cleanup();

      const menu = mountGraphs({ openGraph: sub, backLabel: "Back to Main" });
      click(button("Back to Main"));

      expect(menu.back).toHaveBeenCalledOnce();
    });
  });
});
