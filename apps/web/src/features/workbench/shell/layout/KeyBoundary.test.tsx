// @vitest-environment jsdom

import * as React from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { KeyBoundary } from "./KeyBoundary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];
const cleanups: (() => void)[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.replaceChildren();
});

function windowKeys(): string[] {
  const seen: string[] = [];
  const listener = (event: KeyboardEvent) => seen.push(event.key);
  window.addEventListener("keydown", listener);
  cleanups.push(() => window.removeEventListener("keydown", listener));
  return seen;
}

async function mount(node: React.ReactNode): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await React.act(async () => root.render(node));
  return container;
}

function press(target: Element, key: string): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

describe("KeyBoundary", () => {
  it("keeps the canvas keys pressed inside from reaching window", async () => {
    const seen = windowKeys();
    const container = await mount(
      <KeyBoundary>
        <input aria-label="Filter" />
      </KeyBoundary>,
    );
    const input = container.querySelector("input")!;

    for (const key of ["Backspace", "Delete", "Escape", "f", "F"]) {
      press(input, key);
    }
    press(input, "a");

    expect(seen).toEqual(["a"]);
  });

  it("runs onEscape before stopping Escape", async () => {
    const onEscape = vi.fn();
    const container = await mount(
      <KeyBoundary onEscape={onEscape}>
        <button type="button">Row</button>
      </KeyBoundary>,
    );

    press(container.querySelector("button")!, "Escape");
    press(container.querySelector("button")!, "Backspace");

    expect(onEscape).toHaveBeenCalledOnce();
  });

  it("lets a menu portalled out of it handle its own keys", async () => {
    const seen = windowKeys();
    const portalHost = document.createElement("div");
    document.body.append(portalHost);
    await mount(
      <KeyBoundary>
        {createPortal(<button type="button">Item</button>, portalHost)}
      </KeyBoundary>,
    );

    press(portalHost.querySelector("button")!, "Escape");

    expect(seen).toEqual(["Escape"]);
  });
});
