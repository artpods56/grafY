// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GraphDefinition, SavedGraphNode } from "@/lib/api";

import {
  button,
  cleanup,
  click,
  render,
  typeInto,
} from "../dialogs/test-render";
import { GraphMenu } from "./GraphMenu";
import { useGraphMenu, type UseGraphMenuOptions } from "./use-graph-menu";

afterEach(cleanup);

function graph(
  id: string,
  name: string,
  nodes: readonly SavedGraphNode[] = [],
): GraphDefinition {
  return {
    id,
    name,
    document: {
      schema_version: 7,
      nodes,
      edges: [],
      origins: [],
      agents: [],
      presentation: {
        views: [],
        cards: [],
        links: [],
        bindings: [],
        annotations: [],
      },
    },
  };
}

/** A step that places the sibling Graph `calleeId` on the canvas. */
function callNode(id: string, calleeId: string): SavedGraphNode {
  return {
    id,
    kind: "call",
    operator_id: calleeId,
    operator_version: 1,
    position: { x: 0, y: 0 },
    config: {},
    input_plugs: [],
    artifact_type_bindings: [],
  };
}

function handlers() {
  return {
    addGraph: vi.fn(),
    renameGraph: vi.fn(),
    duplicateGraph: vi.fn(),
    removeGraph: vi.fn(),
    openGraph: vi.fn(),
    openCall: vi.fn(),
    backFromCall: vi.fn(),
  };
}

function Harness(props: UseGraphMenuOptions & { startOpen?: boolean }) {
  const menu = useGraphMenu(props);
  const { setOpen } = menu;
  React.useEffect(() => {
    if (props.startOpen) setOpen(true);
  }, [props.startOpen, setOpen]);
  return <GraphMenu menu={menu} />;
}

function mount(overrides: Partial<UseGraphMenuOptions> = {}) {
  const fns = handlers();
  const options: UseGraphMenuOptions = {
    graphs: [graph("main", "Main"), graph("clean", "Clean pages")],
    openGraphId: "main",
    canEdit: true,
    canSwitch: true,
    selectedCall: null,
    callTrail: [],
    ...fns,
    ...overrides,
  };
  render(<Harness {...options} startOpen />);
  return fns;
}

function item(text: string): HTMLElement {
  const found = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="menuitem"], [role="menuitemradio"]',
    ),
  ).find((candidate) => candidate.textContent?.trim() === text);
  if (!found) throw new Error(`No menu item "${text}"`);
  return found;
}

/** Opens the ⋯ at the end of a Graph's row. */
function openRowActions(name: string) {
  const trigger = document.querySelector<HTMLElement>(
    `[aria-label="Actions for ${name}"]`,
  );
  if (!trigger) throw new Error(`No row actions for "${name}"`);
  click(trigger);
}

function hasItem(text: string): boolean {
  return Array.from(
    document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]'),
  ).some((candidate) => candidate.textContent?.trim() === text);
}

describe("GraphMenu", () => {
  it("names the open Graph on its trigger and lists every Graph as a radio", () => {
    mount();
    expect(
      document.querySelector('[aria-label="Graph: Main"]')?.textContent,
    ).toBe("Main");
    const radios = Array.from(
      document.querySelectorAll('[role="menuitemradio"]'),
    );
    expect(radios.map((radio) => radio.textContent)).toEqual([
      "Main",
      "Clean pages",
    ]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
  });

  it("names the region selected on the canvas in the breadcrumb", () => {
    const showGraphs = vi.fn();
    mount({ activeName: "Map index", showGraphs });
    expect(
      document.querySelector('[aria-label="Graph: Map index"]')?.textContent,
    ).toBe("Map index");
    click(item("Show graphs on canvas"));
    expect(showGraphs).toHaveBeenCalledOnce();
  });

  it("renames the first Graph like any other", () => {
    const fns = mount();
    openRowActions("Main");
    click(item("Rename graph…"));
    typeInto(
      document.querySelector("input") as HTMLInputElement,
      "Read register",
    );
    click(button("Rename"));
    expect(fns.renameGraph).toHaveBeenCalledWith("main", "Read register");
  });

  it("deletes the first Graph while another one remains", () => {
    const fns = mount();
    openRowActions("Main");
    click(item("Delete graph…"));
    click(button("Delete"));
    expect(fns.removeGraph).toHaveBeenCalledWith("main");
  });

  it("refuses to delete the first Graph while another one calls it", () => {
    const fns = mount({
      graphs: [
        graph("main", "Main"),
        graph("report", "Report", [callNode("call-1", "main")]),
      ],
    });
    openRowActions("Main");
    click(item("Delete graph…"));
    expect(document.body.textContent).toContain(
      "“Main” is used by “Report”. Remove those steps first.",
    );
    expect(fns.removeGraph).not.toHaveBeenCalled();
  });

  it("keeps the only Graph of a Project", () => {
    mount({ graphs: [graph("main", "Main")] });
    openRowActions("Main");
    expect(item("Rename graph…").getAttribute("aria-disabled")).not.toBe(
      "true",
    );
    expect(item("Delete graph…").getAttribute("aria-disabled")).toBe("true");
  });

  it("switches to another Graph", () => {
    const fns = mount();
    click(item("Clean pages"));
    expect(fns.openGraph).toHaveBeenCalledWith("clean");
  });

  it("waits for edits to save before switching or changing Graph definitions", () => {
    const fns = mount({ canSwitch: false });
    expect(document.body.textContent).toContain(
      "Wait until your changes are saved.",
    );
    click(item("Clean pages"));
    expect(fns.openGraph).not.toHaveBeenCalled();
    openRowActions("Clean pages");
    expect(item("Rename graph…").getAttribute("aria-disabled")).toBe("true");
  });

  it("adds, duplicates a row's Graph, and disables every Graph action without edit rights", () => {
    const fns = mount();
    click(item("New graph…"));
    expect(fns.addGraph).toHaveBeenCalledTimes(1);
    cleanup();
    const again = mount();
    openRowActions("Clean pages");
    click(item("Duplicate graph"));
    expect(again.duplicateGraph).toHaveBeenCalledWith("clean");
    expect(again.openGraph).not.toHaveBeenCalled();
    cleanup();
    mount({ canEdit: false });
    expect(item("New graph…").getAttribute("aria-disabled")).toBe("true");
    openRowActions("Clean pages");
    for (const label of ["Rename graph…", "Duplicate graph", "Delete graph…"]) {
      expect(item(label).getAttribute("aria-disabled")).toBe("true");
    }
  });

  it("renames a Graph that is not open, through the kit dialog", () => {
    const fns = mount();
    openRowActions("Clean pages");
    click(item("Rename graph…"));
    const input = document.querySelector("input");
    expect(input?.value).toBe("Clean pages");
    typeInto(input as HTMLInputElement, "Read the register");
    click(button("Rename"));
    expect(fns.renameGraph).toHaveBeenCalledWith("clean", "Read the register");
    expect(fns.openGraph).not.toHaveBeenCalled();
  });

  it("asks in a kit dialog before deleting an uncalled Graph", () => {
    const fns = mount();
    openRowActions("Clean pages");
    click(item("Delete graph…"));
    expect(document.body.textContent).toContain(
      "Delete “Clean pages”? You can bring it back from Version history.",
    );
    click(button("Delete"));
    expect(fns.removeGraph).toHaveBeenCalledWith("clean");
  });

  it("refuses to delete a Graph another Graph calls, naming the callers", () => {
    const fns = mount({
      graphs: [
        graph("main", "Main", [callNode("call-1", "clean")]),
        graph("clean", "Clean pages"),
      ],
      openGraphId: "clean",
    });
    openRowActions("Clean pages");
    click(item("Delete graph…"));
    expect(document.body.textContent).toContain(
      "“Clean pages” is used by “Main”. Remove those steps first.",
    );
    expect(
      Array.from(document.querySelectorAll("button")).some(
        (candidate) => candidate.textContent === "Delete",
      ),
    ).toBe(false);
    click(button("Close"));
    expect(fns.removeGraph).not.toHaveBeenCalled();
  });

  it("offers to open the selected call step's Graph", () => {
    const fns = mount({
      selectedCall: {
        nodeId: "call-1",
        calleeGraphId: "clean",
        calleeName: "Clean pages",
      },
    });
    click(item("Open called graph “Clean pages”"));
    expect(fns.openCall).toHaveBeenCalledWith("call-1", "clean");
  });

  it("offers no Open called graph without a selected call", () => {
    mount();
    expect(
      Array.from(document.querySelectorAll('[role="menuitem"]')).some(
        (candidate) => candidate.textContent?.startsWith("Open called graph"),
      ),
    ).toBe(false);
  });

  it("goes back to the caller a Graph was opened from", () => {
    const fns = mount({
      openGraphId: "clean",
      callTrail: [{ graphId: "main", nodeId: "call-1", name: "Main" }],
    });
    expect(document.body.textContent).not.toContain("Called from");
    click(item("Back to Main"));
    expect(fns.backFromCall).toHaveBeenCalledTimes(1);
  });

  it("names the innermost caller and spells out a trail of two or more", () => {
    mount({
      graphs: [
        graph("main", "Main"),
        graph("report", "Report"),
        graph("clean", "Clean pages"),
      ],
      openGraphId: "clean",
      callTrail: [
        { graphId: "main", nodeId: "call-1", name: "Main" },
        { graphId: "report", nodeId: "call-2", name: "Report" },
      ],
    });
    expect(hasItem("Back to Report")).toBe(true);
    expect(document.body.textContent).toContain(
      "Called from Main › Report › Clean pages",
    );
  });

  it("names a caller as it is called now", () => {
    mount({
      graphs: [graph("main", "Read register"), graph("clean", "Clean pages")],
      openGraphId: "clean",
      callTrail: [{ graphId: "main", nodeId: "call-1", name: "Main" }],
    });
    expect(hasItem("Back to Read register")).toBe(true);
  });

  it("shows no Back row when the Graph was opened directly", () => {
    mount({ openGraphId: "clean" });
    expect(
      Array.from(document.querySelectorAll('[role="menuitem"]')).some(
        (candidate) => candidate.textContent?.startsWith("Back to"),
      ),
    ).toBe(false);
  });
});
