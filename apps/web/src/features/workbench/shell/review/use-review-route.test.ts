// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseReviewParams,
  useReviewRoute,
  type ReviewRoute,
} from "./use-review-route";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const START = "/workspaces/team/projects/p1?graph=g1";

function popped(): Promise<void> {
  return new Promise((resolve) =>
    window.addEventListener("popstate", () => resolve(), { once: true }),
  );
}

function params(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

describe("parseReviewParams", () => {
  it("reads a 1-based item as a 0-based index", () => {
    expect(
      parseReviewParams(new URLSearchParams("review=n&output=text&item=57")),
    ).toEqual({
      nodeId: "n",
      port: "text",
      index: 56,
      compare: null,
      history: null,
    });
    expect(
      parseReviewParams(new URLSearchParams("review=n&output=text&item=x")),
    ).toMatchObject({ nodeId: "n", port: "text", index: 0 });
    expect(parseReviewParams(new URLSearchParams("review=n"))).toBeNull();
  });

  it("reads Compare and a run's output", () => {
    expect(
      parseReviewParams(
        new URLSearchParams("review=n&output=t&compare=previous&history=h"),
      ),
    ).toMatchObject({ compare: "previous", history: "h" });
  });
});

describe("useReviewRoute", () => {
  let root: Root;
  let route: ReviewRoute;
  let known: (nodeId: string) => boolean | null = () => true;
  const onMissing = vi.fn();

  function Probe() {
    route = useReviewRoute({ isKnown: (id) => known(id), onMissing });
    return null;
  }

  function render() {
    React.act(() => root.render(React.createElement(Probe)));
  }

  beforeEach(() => {
    known = () => true;
    onMissing.mockReset();
    window.history.replaceState(null, "", START);
    root = createRoot(document.createElement("div"));
    render();
  });

  afterEach(() => {
    React.act(() => root.unmount());
    vi.restoreAllMocks();
  });

  it("pushes on open, replaces the item on paging, and Back closes", async () => {
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");

    route.open({ nodeId: "read", port: "text" });
    expect(push).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe(
      "?graph=g1&review=read&output=text&item=1",
    );
    render();
    expect(route.target).toEqual({
      nodeId: "read",
      port: "text",
      index: 0,
      compare: null,
      history: null,
    });

    route.setIndex(4);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(params().get("item")).toBe("5");

    const landed = popped();
    route.close();
    await landed;
    render();
    expect(params().get("review")).toBeNull();
    expect(params().get("item")).toBeNull();
    expect(params().get("graph")).toBe("g1");
    expect(route.target).toBeNull();
  });

  it("turns Compare on and off by replace, and closing drops it", async () => {
    route.open({ nodeId: "read", port: "text", compare: "previous" });
    expect(params().get("compare")).toBe("previous");
    const replace = vi.spyOn(window.history, "replaceState");
    route.setCompare("entry-1");
    expect(replace).toHaveBeenCalledTimes(1);
    expect(params().get("compare")).toBe("entry-1");
    route.setCompare(null);
    expect(params().get("compare")).toBeNull();

    route.open({ nodeId: "read", port: "text", history: "h1" });
    expect(params().get("history")).toBe("h1");
    const landed = popped();
    route.close();
    await landed;
    expect(window.location.search).toBe("?graph=g1");
  });

  it("replaces focus's entry when opened over focus", async () => {
    window.history.pushState(null, "", `${START}&focus=a`);
    const push = vi.spyOn(window.history, "pushState");
    const length = window.history.length;

    route.open(
      { nodeId: "read", port: "text", index: 2 },
      { focusOwnsEntry: true },
    );
    expect(push).not.toHaveBeenCalled();
    expect(window.history.length).toBe(length);
    expect(params().get("focus")).toBeNull();
    expect(params().get("item")).toBe("3");

    const landed = popped();
    route.close();
    await landed;
    expect(window.location.search).toBe("?graph=g1");
  });

  it("closes an unknown step and says so", () => {
    known = () => false;
    window.history.replaceState(
      null,
      "",
      `${START}&review=gone&output=text&item=1`,
    );
    render();
    expect(params().get("review")).toBeNull();
    expect(onMissing).toHaveBeenCalledTimes(1);
  });

  it("waits while the document loads", () => {
    known = () => null;
    window.history.replaceState(
      null,
      "",
      `${START}&review=later&output=text&item=1`,
    );
    render();
    expect(params().get("review")).toBe("later");
    expect(onMissing).not.toHaveBeenCalled();
  });
});
