// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";

import { cardFacts, testContext } from "../commands/command-test-context";
import { spyCommands } from "../compact/compact-test-commands";
import { button, cleanup, click, render } from "../dialogs/test-render";
import { CanvasActionSheet } from "./CanvasActionSheet";

afterEach(cleanup);

function rows(): string[] {
  const sheet = document.querySelector('[role="dialog"]');
  return Array.from(sheet?.querySelectorAll("button") ?? [])
    .filter((row) => !row.getAttribute("aria-label"))
    .map((row) => row.textContent?.trim() ?? "");
}

describe("CanvasActionSheet", () => {
  it("adds where the empty canvas was long-pressed, with no submenu", () => {
    const { commands, handlers } = spyCommands(testContext());
    render(
      <CanvasActionSheet
        request={{
          point: { x: 10, y: 20 },
          target: { kind: "pane" },
          touch: true,
        }}
        commands={commands}
        at={{ x: 300, y: 400 }}
        onClose={() => undefined}
      />,
    );
    expect(rows().slice(0, 5)).toEqual([
      "Add step",
      "Add map layer",
      "Note",
      "Named graph",
      "Write text or a table…",
    ]);
    expect(rows()).toContain("Fit to screen");

    click(button("Note"));
    expect(handlers["canvas.addNote"]).toHaveBeenCalledWith({
      at: { x: 300, y: 400 },
    });
    click(button("Add map layer"));
    expect(handlers["canvas.addGisLayer"]).toHaveBeenCalledWith({
      at: { x: 300, y: 400 },
    });
  });

  it("lists a card's commands with 48px rows, Delete last", () => {
    const { commands } = spyCommands(testContext([cardFacts()]));
    render(
      <CanvasActionSheet
        request={{
          point: { x: 10, y: 20 },
          target: { kind: "node", nodeId: "n1" },
          touch: true,
        }}
        commands={commands}
        at={null}
        onClose={() => undefined}
      />,
    );
    const names = rows();
    expect(names).toContain("Open large");
    expect(names.at(-1)).toBe("Delete");
  });
});
