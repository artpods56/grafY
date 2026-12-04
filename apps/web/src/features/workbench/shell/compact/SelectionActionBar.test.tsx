// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { cardFacts, testContext } from "../commands/command-test-context";
import { cleanup, click, render } from "../dialogs/test-render";
import { buttonNames, spyCommands } from "./compact-test-commands";
import { SelectionActionBar, selectionBarLayout } from "./SelectionActionBar";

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
  it("shows a step's four primary commands, then More, as Selection actions", () => {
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
    expect(toolbar().textContent).toContain("1 selected · Read document");
    const names = buttonNames(toolbar());
    expect(names[0]).toBe("Clear selection");
    expect(names).toContain("Open large");
    expect(names).toContain("Connect…");
    expect(names.at(-1)).toBe("More");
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
    expect(more).toEqual(selectionBarLayout(commands).more);
    expect(more).toContain("canvas.delete");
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
