// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TOOLTIP_DELAY_MS, Tooltip, TooltipProvider } from "./tooltip";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);

  await act(async () => root.render(element));
  return container;
}

/** Rests the pointer on `target` the way a mouse does, then lets `ms` pass. */
async function hover(target: Element, ms: number) {
  await act(async () => {
    target.dispatchEvent(
      new PointerEvent("pointerenter", {
        bubbles: false,
        pointerType: "mouse",
      }),
    );
    target.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
    target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

function popup() {
  return document.body.querySelector<HTMLElement>(".popup");
}

describe("Tooltip", () => {
  it("draws the trigger through the child element, which keeps its props", async () => {
    const container = await mount(
      <Tooltip label="Zoom in">
        <button type="button" aria-label="Zoom in" data-zoom="in" />
      </Tooltip>,
    );

    const buttons = container.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons.item(0).getAttribute("data-zoom")).toBe("in");
    expect(buttons.item(0).getAttribute("aria-label")).toBe("Zoom in");
    expect(popup()).toBeNull();
  });

  it("opens after the kit delay, with the label and the shortcut as a key cap", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <Tooltip label="Zoom in" shortcut="⌘+">
        <button type="button" aria-label="Zoom in" />
      </Tooltip>,
    );
    const button = container.querySelector("button");
    if (!button) throw new Error("expected the trigger");

    await hover(button, TOOLTIP_DELAY_MS - 50);
    expect(popup()).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    const open = popup();
    expect(open?.textContent).toBe("Zoom in⌘+");
    expect(open?.querySelector("kbd")?.textContent).toBe("⌘+");
    expect(open?.parentElement?.className).toBe("positioner");
  });

  it("draws no key cap without a shortcut", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <Tooltip label="Fit to screen" delay={0}>
        <button type="button" aria-label="Fit to screen" />
      </Tooltip>,
    );
    const button = container.querySelector("button");
    if (!button) throw new Error("expected the trigger");

    await hover(button, 10);
    expect(popup()?.textContent).toBe("Fit to screen");
    expect(popup()?.querySelector("kbd")).toBeNull();
  });

  it("stacks detail lines under the label", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <Tooltip
        label="Review progress"
        delay={0}
        detail={
          <>
            <span>120 verified</span>
            <span>4 rejected</span>
          </>
        }
      >
        <button type="button" aria-label="Filter rows" />
      </Tooltip>,
    );
    const button = container.querySelector("button");
    if (!button) throw new Error("expected the trigger");

    await hover(button, 10);
    const open = popup();
    expect(open?.textContent).toBe("Review progress120 verified4 rejected");
    expect(open?.className).toBe("popup popupStacked");
    expect(open?.lastElementChild?.className).toBe("detail");
  });

  it("stays closed while disabled", async () => {
    vi.useFakeTimers();
    const container = await mount(
      <Tooltip label="Zoom in" disabled>
        <button type="button" aria-label="Zoom in" />
      </Tooltip>,
    );
    const button = container.querySelector("button");
    if (!button) throw new Error("expected the trigger");

    await hover(button, TOOLTIP_DELAY_MS * 2);
    expect(popup()).toBeNull();
  });

  it("renders inside a provider", async () => {
    const container = await mount(
      <TooltipProvider>
        <Tooltip label="Zoom out">
          <button type="button" aria-label="Zoom out" />
        </Tooltip>
      </TooltipProvider>,
    );
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });
});
