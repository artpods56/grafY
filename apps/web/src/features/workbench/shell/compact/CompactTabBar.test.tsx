// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, render } from "../dialogs/test-render";
import { CompactTabBar } from "./CompactTabBar";
import { buttonNames } from "./compact-test-commands";

afterEach(cleanup);

function tabs(): HTMLElement {
  const nav = document.querySelector('nav[aria-label="Project tabs"]');
  if (!(nav instanceof HTMLElement)) throw new Error("No tab bar");
  return nav;
}

describe("CompactTabBar", () => {
  it("lists Files · Steps · Add · Review · Runs and opens a panel from its tab", () => {
    const onToggleView = vi.fn();
    const onAdd = vi.fn();
    const onReview = vi.fn();
    render(
      <CompactTabBar
        open={false}
        view="files"
        onToggleView={onToggleView}
        onAdd={onAdd}
        onReview={onReview}
        badgeState={{ running: false }}
      />,
    );
    expect(buttonNames(tabs())).toEqual([
      "Files",
      "Steps",
      "Add",
      "Review",
      "Runs",
    ]);
    click(
      tabs().querySelector<HTMLButtonElement>(
        'button[aria-label="Review"]',
      ) as HTMLButtonElement,
    );
    expect(onReview).toHaveBeenCalledTimes(1);

    const steps = tabs().querySelector<HTMLButtonElement>(
      'button[aria-label="Steps"]',
    );
    click(steps as HTMLButtonElement);
    expect(onToggleView).toHaveBeenCalledWith("steps");

    click(
      tabs().querySelector<HTMLButtonElement>(
        'button[aria-label="Add"]',
      ) as HTMLButtonElement,
    );
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("marks the open panel's tab pressed", () => {
    render(
      <CompactTabBar
        open
        view="runs"
        onToggleView={() => undefined}
        onAdd={() => undefined}
        badgeState={{ running: false }}
      />,
    );
    const runs = tabs().querySelector('button[aria-label="Runs"]');
    expect(runs?.getAttribute("aria-pressed")).toBe("true");
    expect(runs?.getAttribute("aria-controls")).toBe("grafy-side-panel");
    expect(
      tabs()
        .querySelector('button[aria-label="Files"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("hides Add on a read-only Graph", () => {
    render(
      <CompactTabBar
        open={false}
        view="files"
        onToggleView={() => undefined}
        badgeState={{ running: false }}
      />,
    );
    expect(buttonNames(tabs())).toEqual(["Files", "Steps", "Runs"]);
  });
});
