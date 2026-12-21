// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PendingLabel } from "./pending";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(host);
});
afterEach(() => {
  React.act(() => root.unmount());
  vi.useRealTimers();
});
function render(pending: boolean) {
  React.act(() =>
    root.render(<PendingLabel label="Save" busy="Saving…" pending={pending} />),
  );
}
function advance(ms: number) {
  React.act(() => {
    vi.advanceTimersByTime(ms);
  });
}

it("does not flash a spinner on a fast save", () => {
  render(true);
  advance(299);
  expect(host.querySelector("svg")).toBeNull();

  render(false);
  advance(800);

  expect(host.querySelector("svg")).toBeNull();
});

it("reserves both label widths and keeps only the icon for the minimum display time", () => {
  render(true);
  expect(host.textContent).toBe("Saving…");
  expect(
    host.querySelector("[data-alternate]")?.getAttribute("data-alternate"),
  ).toBe("Save");

  advance(300);

  expect(host.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

  render(false);
  advance(499);

  expect(host.textContent).toBe("Save");
  expect(
    host.querySelector("[data-alternate]")?.getAttribute("data-alternate"),
  ).toBe("Saving…");
  expect(host.querySelector("svg")).not.toBeNull();

  advance(1);

  expect(host.querySelector("svg")).toBeNull();
});
