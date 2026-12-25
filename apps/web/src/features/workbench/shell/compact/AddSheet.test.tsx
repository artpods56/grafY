// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { testContext } from "../commands/command-test-context";
import { button, cleanup, click, render } from "../dialogs/test-render";
import { AddSheet } from "./AddSheet";
import { spyCommands } from "./compact-test-commands";

afterEach(cleanup);

function sheet(): HTMLElement {
  const found = document.querySelector('[role="dialog"]');
  if (!(found instanceof HTMLElement)) throw new Error("No sheet");
  return found;
}

describe("AddSheet", () => {
  it("lists every add in order", () => {
    const { commands } = spyCommands(testContext());
    render(
      <AddSheet
        open
        onOpenChange={() => undefined}
        commands={commands}
        onChooseFromLibrary={() => undefined}
      />,
    );
    const rows = Array.from(sheet().querySelectorAll("button"))
      .map((row) => row.textContent?.trim())
      .filter((text) => text);
    expect(rows).toEqual([
      "Add step",
      "Add files",
      "Add map layer",
      "Choose from Library",
      "Note",
      "Named graph",
      "Write text or a table…",
    ]);
  });

  it("closes before it runs the add, so the picker is not under it", () => {
    const { commands, handlers } = spyCommands(testContext());
    const onOpenChange = vi.fn();
    const onChooseFromLibrary = vi.fn();
    render(
      <AddSheet
        open
        onOpenChange={onOpenChange}
        commands={commands}
        onChooseFromLibrary={onChooseFromLibrary}
      />,
    );
    click(button("Add step"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(handlers["canvas.addStep"]).toHaveBeenCalledTimes(1);

    click(button("Choose from Library"));
    expect(onChooseFromLibrary).toHaveBeenCalledTimes(1);
  });
});
