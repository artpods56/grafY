// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, render } from "../dialogs/test-render";
import { CompareMenu } from "./CompareMenu";
import type { ReviewCompare } from "./review-view";

afterEach(cleanup);

async function settle() {
  await React.act(async () => {
    await Promise.resolve();
  });
}

function compare(overrides: Partial<ReviewCompare> = {}): ReviewCompare {
  return {
    choices: [
      {
        id: "now",
        current: true,
        label: "Now · 15:10 · you",
        when: "15:10",
        earlierSummary: "",
      },
      {
        id: "e1",
        current: false,
        label: "14:02 · you · Model: gpt-4.1-mini → gemma-4",
        when: "14:02",
        earlierSummary: "Model: gpt-4.1-mini",
      },
    ],
    available: true,
    selectedId: null,
    on: false,
    pick: vi.fn(),
    earlierLabel: "Earlier",
    nowLabel: "Now",
    note: null,
    earlierAt: () => null,
    ...overrides,
  };
}

function trigger(): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    '[aria-label="Compare with an earlier output"]',
  );
  if (!found) throw new Error("no Compare trigger");
  return found;
}

function menuItem(text: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role^="menuitem"]'),
  ].find((item) => item.textContent?.includes(text));
  if (!found) throw new Error(`no menu item ${text}`);
  return found;
}

describe("CompareMenu", () => {
  it("is hidden while the step has only one output", () => {
    render(<CompareMenu compare={compare({ available: false })} />);
    expect(document.body.textContent).toBe("");
  });

  it("lists the earlier outputs with their changes and picks one", async () => {
    const value = compare();
    render(<CompareMenu compare={value} />);
    click(trigger());
    await settle();
    expect(document.body.textContent).toContain("Now · 15:10 · you");
    click(menuItem("Model: gpt-4.1-mini → gemma-4"));
    await settle();
    expect(value.pick).toHaveBeenCalledWith("e1");
  });

  it("stops comparing", async () => {
    const value = compare({ on: true, selectedId: "e1" });
    render(<CompareMenu compare={value} />);
    expect(trigger().getAttribute("aria-pressed")).toBe("true");
    click(trigger());
    await settle();
    click(menuItem("Stop comparing"));
    await settle();
    expect(value.pick).toHaveBeenCalledWith(null);
  });
});
