// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFocusRoute, type FocusRoute } from "./use-focus-route";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Next keeps `useSearchParams` in step with the History API; read it live.
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const START = "/workspaces/team/projects/p1?graph=g1&at=10,20,1";

function popped(): Promise<void> {
  return new Promise((resolve) =>
    window.addEventListener("popstate", () => resolve(), { once: true }),
  );
}

describe("useFocusRoute", () => {
  let root: Root;
  let route: FocusRoute;

  function Probe() {
    route = useFocusRoute();
    return null;
  }

  function render() {
    React.act(() => root.render(React.createElement(Probe)));
  }

  beforeEach(() => {
    window.history.replaceState(null, "", START);
    root = createRoot(document.createElement("div"));
    render();
  });

  afterEach(() => {
    React.act(() => root.unmount());
    vi.restoreAllMocks();
  });

  it("reads the focused ids from the URL", () => {
    window.history.replaceState(null, "", `${START}&focus=a,b,c`);
    render();
    expect(route.focusedCardIds).toEqual(["a", "b"]);
  });

  it("pushes on open, replaces on change, goes back on close, and keeps graph and at", async () => {
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    const back = vi.spyOn(window.history, "back");
    const length = window.history.length;

    route.setFocusedCardIds(["a"]);
    expect(push).toHaveBeenCalledTimes(1);
    expect(window.history.length).toBe(length + 1);
    expect(window.location.search).toBe("?graph=g1&at=10%2C20%2C1&focus=a");

    route.setFocusedCardIds(["a", "b"]);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(window.history.length).toBe(length + 1);
    expect(new URLSearchParams(window.location.search).get("focus")).toBe(
      "a,b",
    );

    const landed = popped();
    route.setFocusedCardIds([]);
    expect(back).toHaveBeenCalledTimes(1);
    await landed;
    const params = new URLSearchParams(window.location.search);
    expect(params.get("focus")).toBeNull();
    expect(params.get("graph")).toBe("g1");
    expect(params.get("at")).toBe("10,20,1");
  });

  it("replaces when closing a focus the page was opened on", () => {
    window.history.replaceState(null, "", `${START}&focus=a`);
    render();
    const back = vi.spyOn(window.history, "back");
    const length = window.history.length;

    route.setFocusedCardIds([]);
    expect(back).not.toHaveBeenCalled();
    expect(window.history.length).toBe(length);
    const params = new URLSearchParams(window.location.search);
    expect(params.get("focus")).toBeNull();
    expect(params.get("graph")).toBe("g1");
  });
});
