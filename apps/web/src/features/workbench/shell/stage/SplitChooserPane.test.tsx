// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RelatedLineageArtifact } from "@/lib/api";

import type { MatchedGraphTool } from "../../artifacts/presentation/selection-tools";
import type { WorkflowNode } from "../../authoring/types";
import { createWorkflowNodeData } from "../../authoring/types";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";

import type { PaneSourceOption } from "./pane-source-options";
import {
  SplitChooserPane,
  type SplitChooserFlowGraph,
  type SplitChooserPaneProps,
} from "./SplitChooserPane";
import type { PaneSource } from "./stage-types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function output(nodeId: string, label: string): PaneSourceOption {
  return {
    id: `output:${nodeId}:out`,
    group: "outputs",
    mark: { kind: "artifact", artifactTypeId: "table.data" },
    label,
    detail: "Table",
    source: { kind: "output", nodeId, port: "out" },
  };
}

const REGISTER = output("register", "Register");
const MATCHES = output("match", "Match places");
const MAP: PaneSourceOption = {
  id: "card:map",
  group: "cards",
  mark: { kind: "artifact", artifactTypeId: "geo.map_document" },
  label: "Settlement map",
  source: { kind: "card", cardId: "map" },
};
const EXTRA = Array.from({ length: 7 }, (_, index) =>
  output(`extra-${index}`, `Extra step ${index}`),
);

const ARTIFACTS: Readonly<Record<string, string>> = {
  [REGISTER.id]: "a-register",
  [MATCHES.id]: "a-matches",
  [MAP.id]: "a-map",
};

function related(
  artifactId: string,
  overrides: Partial<RelatedLineageArtifact> = {},
): RelatedLineageArtifact {
  return {
    artifact_id: artifactId,
    artifact_type: "table.data",
    relationship: "downstream",
    hops: 1,
    has_record_lineage: true,
    roles: [],
    ...overrides,
  };
}

const GEOCODE = {
  nodeId: "geocode",
  title: "Geocode places",
  operatorId: "gis.geocode",
  engineLabel: "Nominatim",
  binding: { artifactArgs: [], ephemeralArtifacts: [] },
} as unknown as MatchedGraphTool;

function props(
  overrides: Partial<SplitChooserPaneProps> = {},
): SplitChooserPaneProps {
  return {
    originTitle: "Register",
    originSource: REGISTER.source,
    originArtifactId: "a-register",
    options: [REGISTER, MATCHES, MAP],
    openSources: [REGISTER.source],
    artifactIdForOption: (option) => ARTIFACTS[option.id] ?? null,
    relatedArtifacts: [],
    relatedLoading: false,
    matchingTools: [],
    canStartRun: true,
    runningTool: null,
    toolError: null,
    onSelectSource: vi.fn(),
    onRunTool: vi.fn(),
    onCancelTool: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return {
    container,
    rerender(next: React.ReactElement) {
      React.act(() => root.render(next));
    },
  };
}

function search(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector("[data-split-chooser-search]");
  if (!(input instanceof HTMLInputElement)) throw new Error("no search box");
  return input;
}

function type(container: HTMLElement, text: string): void {
  const input = search(container);
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  React.act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(container: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  React.act(() => {
    search(container).dispatchEvent(event);
  });
  return event;
}

function rowIds(container: HTMLElement, section: string): string[] {
  return [
    ...container.querySelectorAll(
      `[data-chooser-section='${section}'] [data-chooser-row]`,
    ),
  ].map((row) => row.getAttribute("data-chooser-row") ?? "");
}

function activeRow(container: HTMLElement): string | null {
  return (
    container
      .querySelector("[data-chooser-row][data-active]")
      ?.getAttribute("data-chooser-row") ?? null
  );
}

describe("SplitChooserPane", () => {
  it("leads with related data, badges it honestly, and focuses the search", () => {
    const { container } = mount(
      <SplitChooserPane
        {...props({
          relatedArtifacts: [
            related("a-map"),
            related("a-matches", {
              relationship: "sibling",
              has_record_lineage: false,
            }),
          ],
        })}
      />,
    );
    expect(container.querySelector("h2")?.textContent).toBe(
      "Open beside Register",
    );
    expect(container.textContent).toContain(
      "Related items link automatically with your selection.",
    );
    expect(document.activeElement).toBe(search(container));
    expect(rowIds(container, "related")).toEqual([MAP.id, MATCHES.id]);

    const badges = [
      ...container.querySelectorAll(
        "[data-chooser-section='related'] [data-chooser-row] > span:last-child > span:last-child",
      ),
    ];
    expect(badges.map((badge) => badge.textContent)).toEqual([
      "Linked · Downstream",
      "Related",
    ]);
    expect(badges[0]?.hasAttribute("data-relation-linked")).toBe(true);
    expect(badges[1]?.hasAttribute("data-relation-linked")).toBe(false);
    // The first row waits for Enter.
    expect(activeRow(container)).toBe(MAP.id);
  });

  it("shows a quiet status while related data loads and a catalog prompt with no origin artifact", () => {
    const { container } = mount(
      <SplitChooserPane {...props({ relatedLoading: true })} />,
    );
    expect(
      container.querySelector("[data-chooser-section='related']")?.textContent,
    ).toContain("Finding related data…");

    const bare = mount(
      <SplitChooserPane
        {...props({ originTitle: null, originArtifactId: null })}
      />,
    );
    expect(bare.container.querySelector("h2")?.textContent).toBe(
      "What would you like to open?",
    );
    expect(bare.container.textContent).toContain(
      "Run a step to see lineage-linked suggestions.",
    );
    expect(
      bare.container.querySelector("[data-chooser-section='related']"),
    ).toBeNull();
    // With nothing related, the catalog is open from the start.
    expect(rowIds(bare.container, "browse")).toEqual([
      `browse:${MAP.id}`,
      `browse:${REGISTER.id}`,
      `browse:${MATCHES.id}`,
    ]);
  });

  it.each(["Enter", "Escape"])("leaves IME %s to the search field", (key) => {
    const handlers = props({ relatedArtifacts: [related("a-matches")] });
    const { container } = mount(<SplitChooserPane {...handlers} />);
    const input = search(container);

    React.act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key, keyCode: 229, bubbles: true }),
      );
    });

    expect(handlers.onSelectSource).not.toHaveBeenCalled();
    expect(handlers.onCancel).not.toHaveBeenCalled();
  });

  it("walks the rows with the arrows and opens one with Enter", () => {
    const onSelectSource = vi.fn<(source: PaneSource) => void>();
    const { container } = mount(
      <SplitChooserPane
        {...props({
          relatedArtifacts: [related("a-matches")],
          onSelectSource,
        })}
      />,
    );
    expect(activeRow(container)).toBe(MATCHES.id);
    press(container, "ArrowDown");
    expect(activeRow(container)).toBe(`browse:${MAP.id}`);
    press(container, "ArrowUp");
    press(container, "ArrowUp");
    // Wraps to the last row.
    expect(activeRow(container)).toBe(`browse:${REGISTER.id}`);
    const enter = press(container, "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(onSelectSource).toHaveBeenCalledExactlyOnceWith(REGISTER.source);
    expect(
      container.querySelector(`[data-chooser-row='browse:${REGISTER.id}']`)
        ?.textContent,
    ).toContain("Open");
  });

  it("folds a long catalog behind a toggle until asked or searched", () => {
    const { container } = mount(
      <SplitChooserPane
        {...props({
          options: [REGISTER, MATCHES, MAP, ...EXTRA],
          relatedArtifacts: [related("a-matches")],
        })}
      />,
    );
    const toggle = container.querySelector("[data-chooser-browse-toggle]");
    expect(toggle?.textContent).toContain(
      "Browse all outputs, cards & steps (9)",
    );
    expect(rowIds(container, "browse")).toEqual([]);

    press(container, "ArrowDown");
    expect(toggle?.hasAttribute("data-active")).toBe(true);
    press(container, "Enter");
    expect(container.querySelector("[data-chooser-browse-toggle]")).toBeNull();
    expect(rowIds(container, "browse")).toHaveLength(9);
    expect(activeRow(container)).toBe(MATCHES.id);

    const typed = mount(
      <SplitChooserPane
        {...props({
          options: [REGISTER, MATCHES, MAP, ...EXTRA],
          relatedArtifacts: [related("a-matches")],
        })}
      />,
    );
    type(typed.container, "extra step 3");
    expect(rowIds(typed.container, "browse")).toEqual([
      `browse:${EXTRA[3]?.id}`,
    ]);
    expect(rowIds(typed.container, "related")).toEqual([]);
  });

  it("says when nothing matches", () => {
    const { container } = mount(<SplitChooserPane {...props()} />);
    type(container, "zzz");
    expect(container.querySelector("[data-chooser-empty]")?.textContent).toBe(
      "No matching outputs, tools, or steps.",
    );
  });

  it("runs a tool, shows it running with Stop, and blocks tools without run permission", () => {
    const onRunTool = vi.fn<(tool: MatchedGraphTool) => void>();
    const onCancelTool = vi.fn();
    const view = mount(
      <SplitChooserPane {...props({ matchingTools: [GEOCODE], onRunTool })} />,
    );
    const row = view.container.querySelector(
      "[data-chooser-row='tool:geocode']",
    );
    expect(row?.textContent).toContain("Geocode places");
    expect(row?.textContent).toContain("Nominatim");
    React.act(() => {
      row?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onRunTool).toHaveBeenCalledExactlyOnceWith(GEOCODE);

    view.rerender(
      <SplitChooserPane
        {...props({
          matchingTools: [GEOCODE],
          onRunTool,
          onCancelTool,
          runningTool: GEOCODE,
          toolError: "The lookup failed.",
        })}
      />,
    );
    const running = view.container.querySelector("[data-chooser-running]");
    expect(running?.textContent).toContain("Running Geocode places…");
    const stop = [...(running?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "Stop",
    );
    React.act(() => stop?.click());
    expect(onCancelTool).toHaveBeenCalledOnce();
    expect(
      view.container.querySelector("[data-chooser-error]")?.textContent,
    ).toBe("The lookup failed.");

    const blocked = mount(
      <SplitChooserPane
        {...props({ matchingTools: [GEOCODE], canStartRun: false, onRunTool })}
      />,
    );
    const blockedRow = blocked.container.querySelector(
      "[data-chooser-row='tool:geocode']",
    );
    expect(blockedRow?.getAttribute("aria-disabled")).toBe("true");
    expect(blockedRow?.getAttribute("title")).toBeTruthy();
    React.act(() => {
      blockedRow?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onRunTool).toHaveBeenCalledOnce();
  });

  it("keeps every key away from the canvas and closes on Escape", () => {
    const onCancel = vi.fn();
    const { container } = mount(<SplitChooserPane {...props({ onCancel })} />);
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    press(container, "f");
    press(container, "Delete");
    const escape = press(container, "Escape");
    document.removeEventListener("keydown", outside);
    expect(outside).not.toHaveBeenCalled();
    expect(escape.defaultPrevented).toBe(true);
    expect(onCancel).toHaveBeenCalledOnce();
  });

  describe("as a flow graph", () => {
    function flowStep(id: string, title: string): WorkflowNode {
      return {
        id,
        position: { x: 0, y: 0 },
        data: createWorkflowNodeData(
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
        ),
      };
    }

    const FLOW: SplitChooserFlowGraph = {
      nodes: [
        flowStep("register", "Register"),
        flowStep("match", "Match places"),
      ],
      edges: [
        {
          id: "e",
          source: "register",
          sourcePort: "out",
          target: "match",
          targetPort: "in",
        },
      ],
      origins: [],
      viewers: [],
      viewerEdges: [],
      instanceStates: {},
      artifactTypes: [],
      stagePanes: {
        "pane-1": { id: "pane-1", source: REGISTER.source },
        "pane-2": { id: "pane-2", source: { kind: "chooser" } },
      },
    };

    function viewRadio(container: HTMLElement, label: string): HTMLElement {
      const radio = [
        ...container.querySelectorAll<HTMLElement>("[role='radio']"),
      ].find((item) => item.textContent === label);
      if (!radio) throw new Error(`no ${label} toggle`);
      return radio;
    }

    it("starts on the graph, with the origin marked and the lists folded away", () => {
      const { container } = mount(
        <SplitChooserPane
          {...props({
            flowGraph: FLOW,
            relatedArtifacts: [related("a-matches")],
          })}
        />,
      );
      expect(container.querySelector("[data-chooser-graph]")).not.toBeNull();
      const origin = container.querySelector(
        "[data-flow-node='step:register']",
      );
      expect(origin?.getAttribute("data-flow-status")).toBe("source");
      expect(origin?.textContent).toContain("Origin");
      // The origin is the pane being split: it needs no `Shown` mark.
      expect(origin?.querySelector("[data-flow-chip='shown']")).toBeNull();
      expect(rowIds(container, "related")).toEqual([]);
      expect(
        container.querySelector("[data-chooser-section='browse']"),
      ).toBeNull();
      // Nothing is highlighted until a person types or moves.
      expect(activeRow(container)).toBeNull();

      React.act(() => viewRadio(container, "List").click());
      expect(container.querySelector("[data-chooser-graph]")).toBeNull();
      expect(rowIds(container, "related")).toEqual([MATCHES.id]);
    });

    it("opens a node's source in one click", () => {
      const onSelectSource = vi.fn<(source: PaneSource) => void>();
      const { container } = mount(
        <SplitChooserPane {...props({ flowGraph: FLOW, onSelectSource })} />,
      );
      const main = container.querySelector<HTMLElement>(
        "[data-flow-node='step:match'] [data-flow-node-main]",
      );
      React.act(() => main?.click());
      expect(onSelectSource).toHaveBeenCalledExactlyOnceWith(MATCHES.source);
    });

    it("opens a Data flow tile in one click from the chooser", () => {
      const onSelectSource = vi.fn<(source: PaneSource) => void>();
      const { container } = mount(
        <SplitChooserPane {...props({ flowGraph: FLOW, onSelectSource })} />,
      );
      const flowButton = container.querySelector<HTMLButtonElement>(
        "[data-chooser-open-flow]",
      );
      expect(flowButton).not.toBeNull();
      React.act(() => flowButton?.click());
      expect(onSelectSource).toHaveBeenCalledExactlyOnceWith({ kind: "flow" });
    });

    it("dims what a search misses, lists its matches and opens one with Enter", () => {
      const onSelectSource = vi.fn<(source: PaneSource) => void>();
      const { container } = mount(
        <SplitChooserPane {...props({ flowGraph: FLOW, onSelectSource })} />,
      );
      type(container, "match");
      expect(
        container
          .querySelector("[data-flow-node='step:register']")
          ?.hasAttribute("data-flow-dimmed"),
      ).toBe(true);
      expect(
        container
          .querySelector("[data-flow-node='step:match']")
          ?.hasAttribute("data-flow-dimmed"),
      ).toBe(false);
      expect(activeRow(container)).toBe(`browse:${MATCHES.id}`);
      expect(
        container
          .querySelector("[data-flow-node='step:match']")
          ?.hasAttribute("data-flow-highlighted"),
      ).toBe(true);
      press(container, "Enter");
      expect(onSelectSource).toHaveBeenCalledExactlyOnceWith(MATCHES.source);
    });

    it("keeps tools under the graph without running one on a bare Enter", () => {
      const onRunTool = vi.fn();
      const { container } = mount(
        <SplitChooserPane
          {...props({ flowGraph: FLOW, matchingTools: [GEOCODE], onRunTool })}
        />,
      );
      expect(rowIds(container, "tools")).toEqual(["tool:geocode"]);
      press(container, "Enter");
      expect(onRunTool).not.toHaveBeenCalled();
      press(container, "ArrowDown");
      press(container, "Enter");
      expect(onRunTool).toHaveBeenCalledExactlyOnceWith(GEOCODE);
    });

    it("stays a list when the graph has fewer than two nodes", () => {
      const { container } = mount(
        <SplitChooserPane
          {...props({
            flowGraph: { ...FLOW, nodes: [FLOW.nodes[0]!], edges: [] },
          })}
        />,
      );
      expect(container.querySelector("[data-chooser-graph]")).toBeNull();
      expect(container.querySelector("[role='radio']")).toBeNull();
    });
  });
});
