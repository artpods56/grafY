// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomBanner } from "./RoomBanner";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("RoomBanner", () => {
  const roots: ReturnType<typeof createRoot>[] = [];

  afterEach(() => {
    React.act(() => {
      for (const root of roots.splice(0)) root.unmount();
    });
    document.body.replaceChildren();
  });

  function mount(element: React.ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    React.act(() => root.render(element));
    return container;
  }

  it("keeps only the hidden Graph current status while current", () => {
    const container = mount(
      <RoomBanner
        readiness="current"
        status="ready"
        terminalReason={null}
        onRetry={() => undefined}
        onReload={() => undefined}
      />,
    );
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Graph current");
    expect(container.querySelector("[data-room-banner]")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
  });

  it("says the last saved version shows and offers Try again and Reload once stopped", () => {
    const onRetry = vi.fn();
    const onReload = vi.fn();
    const container = mount(
      <RoomBanner
        readiness="stale"
        status="stopped"
        terminalReason="reconnect_exhausted"
        onRetry={onRetry}
        onReload={onReload}
      />,
    );
    const banner = container.querySelector("[data-room-banner]");
    expect(banner?.getAttribute("role")).toBe("status");
    expect(banner?.textContent).toContain(
      "Showing the last saved version. Editing is paused.",
    );
    const buttons = [...container.querySelectorAll("button")];
    const retry = buttons.find((b) => b.textContent === "Try again");
    const reload = buttons.find((b) => b.textContent?.includes("Reload"));
    React.act(() => retry?.click());
    React.act(() => reload?.click());
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onReload).toHaveBeenCalledOnce();
  });

  it("offers only Reload while it reconnects on its own, or when the page is out of date", () => {
    const reconnecting = mount(
      <RoomBanner
        readiness="stale"
        status="reconnecting"
        terminalReason={null}
        onRetry={() => undefined}
        onReload={() => undefined}
      />,
    );
    expect(
      [...reconnecting.querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["Reload"]);

    const outdated = mount(
      <RoomBanner
        readiness="stale"
        status="stopped"
        terminalReason="protocol_incompatible"
        onRetry={() => undefined}
        onReload={() => undefined}
      />,
    );
    expect(outdated.textContent).toContain("This page is out of date");
    expect(
      [...outdated.querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["Reload"]);
  });
});
