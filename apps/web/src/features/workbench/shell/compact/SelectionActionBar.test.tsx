// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { cardFacts, testContext } from "../commands/command-test-context";
import { cleanup, click, render } from "../dialogs/test-render";
import { buttonNames, spyCommands } from "./compact-test-commands";
import { SelectionActionBar } from "./SelectionActionBar";

afterEach(cleanup);

function toolbar(): HTMLElement {
  const bar = document.querySelector('[role="toolbar"]');
  if (!(bar instanceof HTMLElement)) throw new Error("No selection bar");
  return bar;
}

function named(name: string): HTMLButtonElement {
  const found = toolbar().querySelector<HTMLButtonElement>(
    `button[aria-label="${name}"]`,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

describe("SelectionActionBar", () => {
  it("uses one row for a single step and describes the selection without a count", () => {
    const { commands } = spyCommands(testContext([cardFacts()]));
    render(
      <SelectionActionBar
        commands={commands}
        name="Read document"
        onMore={() => undefined}
      />,
    );
    expect(toolbar().getAttribute("aria-label")).toBe("Selection actions");
    expect(toolbar().getAttribute("data-canvas-fit-clearance")).toBe("true");
    const description = toolbar().getAttribute("aria-describedby");
    expect(
      description && document.getElementById(description)?.textContent,
    ).toBe("Read document");
    expect(toolbar().textContent).not.toContain("selected");
    expect(buttonNames(toolbar())).toEqual([
      "Clear selection",
      "Add next step",
      "Run",
      "Open large",
      "More",
    ]);
  });

  it("shows a count only for multiple cards or connections", () => {
    const { commands } = spyCommands(
      testContext([cardFacts()], { pipeCount: 1 }),
    );
    render(
      <SelectionActionBar
        commands={commands}
        name={null}
        onMore={() => undefined}
      />,
    );
    expect(toolbar().textContent).toContain("2 selected");
    expect(buttonNames(toolbar())).toEqual(["Clear selection", "Run", "More"]);
  });

  it("clears from ✕ and sends the rest to More", () => {
    const { commands, handlers } = spyCommands(testContext([cardFacts()]));
    const onMore = vi.fn();
    render(
      <SelectionActionBar commands={commands} name={null} onMore={onMore} />,
    );
    click(named("Clear selection"));
    expect(handlers["canvas.clearSelection"]).toHaveBeenCalledTimes(1);

    click(named("More"));
    const [more] = onMore.mock.calls[0] ?? [];
    expect(more).toEqual(
      expect.arrayContaining([
        "canvas.duplicate",
        "canvas.comment",
        "canvas.show",
        "canvas.connect",
      ]),
    );
    expect(more).not.toContain("canvas.addNextStep");
    expect(more.at(-1)).toBe("canvas.delete");
  });

  it("runs a primary command from its button", () => {
    const { commands, handlers } = spyCommands(testContext([cardFacts()]));
    render(
      <SelectionActionBar
        commands={commands}
        name="Read document"
        onMore={() => undefined}
      />,
    );
    click(named("Open large"));
    expect(handlers["canvas.openLarge"]).toHaveBeenCalledTimes(1);
  });
});
