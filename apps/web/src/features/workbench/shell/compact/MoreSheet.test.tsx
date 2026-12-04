// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { cardFacts, testContext } from "../commands/command-test-context";
import { button, cleanup, click, render } from "../dialogs/test-render";
import { spyCommands } from "./compact-test-commands";
import { MoreSheet } from "./MoreSheet";

afterEach(cleanup);

describe("MoreSheet", () => {
  it("lists the commands it is given, Delete last under a line", () => {
    const { commands, handlers } = spyCommands(testContext([cardFacts()]));
    const onClose = vi.fn();
    render(
      <MoreSheet
        ids={["canvas.duplicate", "canvas.delete"]}
        onClose={onClose}
        commands={commands}
      />,
    );
    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet?.querySelector("h2")?.textContent).toBe("More");
    expect(sheet?.querySelector("hr")).not.toBeNull();

    click(button("Duplicate"));
    expect(onClose).toHaveBeenCalled();
    expect(handlers["canvas.duplicate"]).toHaveBeenCalledTimes(1);
  });

  it("says why a command cannot run, on a second line", () => {
    const { commands } = spyCommands(
      testContext([cardFacts()], { authoring: false }),
    );
    render(
      <MoreSheet
        ids={["canvas.delete"]}
        onClose={() => undefined}
        commands={commands}
      />,
    );
    const row = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.startsWith("Delete"),
    );
    expect(row?.disabled).toBe(true);
    expect(row?.textContent).toBe("DeleteYou can't edit this graph right now.");
  });

  it("draws nothing while closed", () => {
    const { commands } = spyCommands(testContext([cardFacts()]));
    render(
      <MoreSheet ids={null} onClose={() => undefined} commands={commands} />,
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
