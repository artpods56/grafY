// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CanvasLabProvider, useCanvasLab } from "./CanvasLabProvider";
import { DEFAULT_CANVAS_LAB } from "./canvas-lab";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** The query string `useSearchParams` returns; the App Router is not mounted. */
const labQuery = vi.hoisted(() => ({
  current: null as URLSearchParams | null,
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => labQuery.current,
}));

const roots: { root: Root; container: HTMLElement }[] = [];

afterEach(() => {
  for (const { root, container } of roots.splice(0)) {
    React.act(() => root.unmount());
    container.remove();
  }
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  labQuery.current = null;
});

type LabValue = ReturnType<typeof useCanvasLab>;

function mountLabProvider(initialQuery: string) {
  labQuery.current = new URLSearchParams(initialQuery);
  const values: LabValue[] = [];
  const consumerRenders: number[] = [];
  let renderCount = 0;

  function LabConsumer() {
    consumerRenders.push(++renderCount);
    values.push(useCanvasLab());
    return null;
  }

  // One stable element: the consumer subtree rerenders only when the context
  // value changes, which is exactly what the provider's memo must guarantee.
  const children = <LabConsumer />;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });

  const rerenderWith = (query: string) => {
    labQuery.current = new URLSearchParams(query);
    React.act(() => {
      root.render(<CanvasLabProvider sandbox>{children}</CanvasLabProvider>);
    });
  };

  React.act(() => {
    root.render(<CanvasLabProvider sandbox>{children}</CanvasLabProvider>);
  });
  return { values, consumerRenders, rerenderWith };
}

describe("CanvasLabProvider context identity", () => {
  it("keeps the exact context value across an unrelated query change", () => {
    const { values, consumerRenders, rerenderWith } =
      mountLabProvider("item=1");
    const first = values[0];
    expect(consumerRenders).toEqual([1]);

    // The Stage writes ?item= while the workbench is mounted. The provider
    // reruns through useSearchParams; the context must survive untouched.
    rerenderWith("item=2");

    expect(values.at(-1)).toBe(first);
    expect(consumerRenders).toEqual([1]);
  });

  it("updates the context value when the lab parameter itself changes", () => {
    const { values, consumerRenders, rerenderWith } =
      mountLabProvider("item=1");
    const off = values[0]!;
    expect(off.settings.grid).toBe(DEFAULT_CANVAS_LAB.grid);

    rerenderWith(`item=1&lab=1:grid:${off.settings.grid ? 0 : 1}`);

    const on = values.at(-1);
    expect(on).not.toBe(off);
    expect(on?.settings.grid).not.toBe(off.settings.grid);
    expect(consumerRenders).toEqual([1, 2]);
  });
});
