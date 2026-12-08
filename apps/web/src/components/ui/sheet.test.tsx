// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Sheet } from "./sheet";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
});

async function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);

  await act(async () => root.render(element));
  return container;
}

function popup(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>("[data-side]");
  if (!found) throw new Error("expected the sheet popup");
  return found;
}

describe("Sheet", () => {
  it("draws nothing while closed", async () => {
    await mount(
      <Sheet open={false} onOpenChange={() => undefined} title="Files">
        <p>Body</p>
      </Sheet>,
    );
    expect(document.body.querySelector("[data-side]")).toBeNull();
  });

  it("opens a modal bottom sheet with a backdrop, a handle and a titled header", async () => {
    await mount(
      <Sheet open onOpenChange={() => undefined} title="Files" id="files-sheet">
        <p>Body</p>
      </Sheet>,
    );

    const sheet = popup();
    expect(sheet.id).toBe("files-sheet");
    expect(sheet.getAttribute("data-side")).toBe("bottom");
    expect(sheet.className).toBe("popup bottom bottomFrame");
    expect(sheet.getAttribute("role")).toBe("dialog");

    const viewport = sheet.parentElement;
    expect(viewport?.className).toBe("viewport viewportFrame viewportModal");
    expect(viewport?.querySelector(".backdrop")).not.toBeNull();

    expect(sheet.querySelector('.handle[aria-hidden="true"]')).not.toBeNull();
    const title = sheet.querySelector("h2");
    expect(title?.textContent).toBe("Files");
    expect(sheet.getAttribute("aria-labelledby")).toBe(title?.id);
    expect(sheet.querySelector(".body")?.textContent).toBe("Body");
  });

  it("marks its header as canvas chrome", async () => {
    await mount(
      <Sheet
        open
        onOpenChange={() => undefined}
        title="Steps"
        header={<button type="button">Filter</button>}
      >
        <p>Body</p>
      </Sheet>,
    );

    const header = popup().querySelector("[data-cell-canvas-chrome]");
    expect(header?.className).toBe("header");
    expect(header?.querySelector("h2")?.textContent).toBe("Steps");
    expect(header?.querySelector(".headerExtra")?.textContent).toBe("Filter");
    expect(header?.querySelector('button[aria-label="Close"]')).not.toBeNull();
  });

  it("leaves the page usable around a non-modal sheet", async () => {
    await mount(
      <Sheet open modal={false} onOpenChange={() => undefined} title="Runs">
        <p>Body</p>
      </Sheet>,
    );

    const viewport = popup().parentElement;
    expect(viewport?.className).toBe("viewport viewportFrame viewportPassive");
    expect(document.body.querySelector(".backdrop")).toBeNull();
  });

  it("swipes from the header only when asked, and carries the caller's attributes", async () => {
    await mount(
      <Sheet
        open
        modal={false}
        onOpenChange={() => undefined}
        title="Steps"
        swipeArea="header"
        popupAttributes={{ "data-canvas-fit-clearance": "true" }}
      >
        <p>Body</p>
      </Sheet>,
    );

    const sheet = popup();
    expect(sheet.getAttribute("data-canvas-fit-clearance")).toBe("true");
    expect(
      sheet.querySelector(".body")?.hasAttribute("data-base-ui-swipe-ignore"),
    ).toBe(true);
    expect(
      sheet.querySelector(".header")?.hasAttribute("data-base-ui-swipe-ignore"),
    ).toBe(false);
  });

  it("comes from the right without a handle, and can fill the screen", async () => {
    await mount(
      <Sheet
        open
        side="right"
        extent="screen"
        onOpenChange={() => undefined}
        title="Settings"
      >
        <p>Body</p>
      </Sheet>,
    );

    const sheet = popup();
    expect(sheet.getAttribute("data-side")).toBe("right");
    expect(sheet.className).toBe("popup right rightScreen");
    expect(sheet.querySelector(".handle")).toBeNull();
  });

  it("keeps a hidden title as the accessible name", async () => {
    await mount(
      <Sheet open hideTitle onOpenChange={() => undefined} title="Runs">
        <p>Body</p>
      </Sheet>,
    );

    const sheet = popup();
    const title = sheet.querySelector("h2");
    expect(title?.textContent).toBe("Runs");
    expect(title?.className).toBe("titleHidden");
    expect(sheet.getAttribute("aria-labelledby")).toBe(title?.id);
    expect(sheet.querySelector("[data-cell-canvas-chrome]")?.className).toBe(
      "header headerTitleHidden",
    );
  });

  it("asks to close from its close button, with the label it is given", async () => {
    const onOpenChange = vi.fn();
    await mount(
      <Sheet
        open
        onOpenChange={onOpenChange}
        title="Files"
        closeLabel="Close files"
      >
        <p>Body</p>
      </Sheet>,
    );

    const close = popup().querySelector<HTMLButtonElement>(
      'button[aria-label="Close files"]',
    );
    expect(close?.className).toBe("base ghost md square closeTarget");
    await act(async () => close?.click());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
