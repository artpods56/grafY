// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useOverflowsY } from "./use-overflows-y";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ROW_HEIGHT = 20;
const VISIBLE_HEIGHT = 50;
let root: Root | null = null;
const restore: Array<() => void> = [];

// jsdom lays nothing out: a list is as tall as its rows, and shows 50px.
function stubLayout(
  name: "scrollHeight" | "clientHeight",
  read: (el: HTMLElement) => number,
) {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
  Object.defineProperty(HTMLElement.prototype, name, {
    configurable: true,
    get(this: HTMLElement) {
      return read(this);
    },
  });
  restore.push(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, name, original);
  });
}

beforeEach(() => {
  stubLayout("scrollHeight", (el) => el.children.length * ROW_HEIGHT);
  stubLayout("clientHeight", () => VISIBLE_HEIGHT);
});

afterEach(() => {
  if (root) React.act(() => root!.unmount());
  root = null;
  for (const undo of restore.splice(0)) undo();
  document.body.innerHTML = "";
});

function List({ rows }: { rows: number }) {
  const [ref, overflows] = useOverflowsY<HTMLUListElement>();
  return (
    <ul ref={ref} data-overflows={overflows ? "true" : "false"}>
      {Array.from({ length: rows }, (_, index) => (
        <li key={index}>{index}</li>
      ))}
    </ul>
  );
}

function render(rows: number) {
  if (!root) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  React.act(() => root!.render(<List rows={rows} />));
}

const state = () =>
  document.querySelector("ul")?.getAttribute("data-overflows");

describe("useOverflowsY", () => {
  it("says a list that fits does not scroll, so a finger on it pans the canvas", () => {
    render(2);
    expect(state()).toBe("false");
  });

  it("follows rows arriving and leaving", async () => {
    render(2);
    render(4);
    // The rows are reported by a MutationObserver, after the commit.
    await React.act(async () => {});
    expect(state()).toBe("true");
    render(1);
    await React.act(async () => {});
    expect(state()).toBe("false");
  });
});
