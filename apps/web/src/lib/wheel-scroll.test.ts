// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { wheelCanScroll, wheelScrollBox } from "./wheel-scroll";

function box(
  overflow: string,
  metrics: { scroll: number; client: number; top: number },
): HTMLElement {
  const element = document.createElement("div");
  element.style.overflowY = overflow;
  let top = metrics.top;
  Object.defineProperties(element, {
    scrollHeight: { value: metrics.scroll },
    clientHeight: { value: metrics.client },
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    },
  });
  return element;
}

describe("wheelScrollBox", () => {
  it("finds the scrolling list under the pointer and ignores the map shell", () => {
    const shell = document.createElement("div");
    shell.style.overflow = "hidden";
    const list = box("auto", { scroll: 400, client: 100, top: 0 });
    const row = document.createElement("span");
    list.append(row);
    shell.append(list);
    expect(wheelScrollBox(row, shell)).toBe(list);
    expect(wheelScrollBox(shell, shell)).toBeNull();
  });

  it("includes a boundary that is itself the scrolling list", () => {
    const list = box("auto", { scroll: 400, client: 100, top: 0 });
    const row = document.createElement("span");
    list.append(row);
    expect(wheelScrollBox(row, list)).toBe(list);
  });
});

describe("wheelCanScroll", () => {
  it("scrolls down until the last pixel, then stops", () => {
    const list = box("auto", { scroll: 200, client: 50, top: 0 });
    expect(wheelCanScroll(list, 0, 20)).toBe(true);
    list.scrollTop = 140;
    expect(wheelCanScroll(list, 0, 20)).toBe(true);
    list.scrollTop = 150;
    expect(wheelCanScroll(list, 0, 20)).toBe(false);
  });

  it("scrolls up only when the list is not already at the top", () => {
    const list = box("auto", { scroll: 200, client: 50, top: 0 });
    expect(wheelCanScroll(list, 0, -20)).toBe(false);
    list.scrollTop = 10;
    expect(wheelCanScroll(list, 0, -20)).toBe(true);
  });

  it("does not treat a hidden overflow box as a list", () => {
    const shell = box("hidden", { scroll: 400, client: 100, top: 0 });
    expect(wheelCanScroll(shell, 0, 20)).toBe(false);
  });
});
