// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listLeafPaneIds } from "./stage-layout-reducer";
import type { PaneSource, StageView } from "./stage-types";
import {
  useStageSession,
  type StageSession,
  type UseStageSessionOptions,
} from "./useStageSession";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const START = "/workspaces/team/projects/p1?graph=g1";

const card = (cardId: string): PaneSource => ({ kind: "card", cardId });
const node = (nodeId: string): PaneSource => ({ kind: "node", nodeId });

function sourcesOf(view: StageView): PaneSource[] {
  return listLeafPaneIds(view.root).map((paneId) => {
    const source = view.panes[paneId]?.source;
    if (!source) throw new Error(`missing pane ${paneId}`);
    return source;
  });
}

function popped(): Promise<void> {
  return new Promise((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
  });
}

describe("useStageSession", () => {
  let root: Root;
  let session: StageSession;
  let options: UseStageSessionOptions;

  function Probe() {
    const current = useStageSession(options);
    React.useEffect(() => {
      session = current;
    });
    return null;
  }

  function render(next: Partial<UseStageSessionOptions> = {}) {
    options = {
      knownNodeIds: options?.knownNodeIds ?? new Set<string>(),
      knownCardIds: options?.knownCardIds ?? new Set<string>(),
      graphReady: options?.graphReady ?? true,
      onMissingTarget: options?.onMissingTarget,
      resolveLegacyFocusKind: options?.resolveLegacyFocusKind,
      ...next,
    };
    React.act(() => {
      root.render(<Probe />);
    });
  }

  beforeEach(() => {
    session = undefined as unknown as StageSession;
    options = undefined as unknown as UseStageSessionOptions;
    window.history.replaceState(null, "", START);
    root = createRoot(document.createElement("div"));
  });

  afterEach(() => {
    React.act(() => root.unmount());
    vi.restoreAllMocks();
  });

  it("opens one pane, a pair, and sequence review", () => {
    const push = vi.spyOn(window.history, "pushState");
    render({
      knownNodeIds: new Set(["step"]),
      knownCardIds: new Set(["a", "b"]),
    });

    React.act(() => {
      session.openSingle(card("a"), "Card A");
    });
    expect(session.isOpen).toBe(true);
    expect(sourcesOf(session.view!)).toEqual([card("a")]);
    expect(session.view?.title).toBe("Card A");
    expect(new URLSearchParams(window.location.search).get("pane")).toBe(
      "card:a",
    );
    expect(push).toHaveBeenCalledTimes(1);

    React.act(() => {
      session.openPair(card("a"), node("step"), {
        axis: "col",
        ratio: 0.25,
        title: "Pair",
      });
    });
    expect(sourcesOf(session.view!)).toEqual([card("a"), node("step")]);
    expect(session.view?.root).toMatchObject({ kind: "split", axis: "col" });
    expect(session.view?.title).toBe("Pair");

    React.act(() => {
      session.openSequenceReview({
        nodeId: "step",
        port: "text",
        itemIndex: 2,
        compare: "previous",
        history: "h1",
      });
    });
    expect(sourcesOf(session.view!)).toEqual([
      { kind: "review-slot", role: "source" },
      { kind: "review-slot", role: "output" },
    ]);
    expect(session.view?.coordinator).toEqual({
      kind: "sequence-review",
      nodeId: "step",
      port: "text",
      itemIndex: 2,
      compare: "previous",
      history: "h1",
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("review")).toBe("step");
    expect(params.get("output")).toBe("text");
    expect(params.get("item")).toBe("3");
    expect(params.get("compare")).toBe("previous");
    expect(params.get("history")).toBe("h1");
  });

  it("opens a decision queue alone, or beside a map, in one URL write", () => {
    const push = vi.spyOn(window.history, "pushState");
    render({
      knownNodeIds: new Set(["decide"]),
      knownCardIds: new Set(["map-card"]),
    });

    React.act(() => {
      session.openDecisionQueue("decide");
    });
    expect(sourcesOf(session.view!)).toEqual([
      { kind: "decision-queue", nodeId: "decide" },
    ]);
    expect(session.view?.coordinator).toEqual({
      kind: "decision-queue",
      nodeId: "decide",
    });
    expect(new URLSearchParams(window.location.search).get("pane")).toBe(
      "decision-queue:decide",
    );
    expect(push).toHaveBeenCalledTimes(1);

    const map = card("map-card");
    React.act(() => {
      session.openDecisionQueue("decide", map);
    });
    expect(sourcesOf(session.view!)).toEqual([
      { kind: "decision-queue", nodeId: "decide" },
      map,
    ]);
    // The queue keeps the narrower share, and the map stays readable.
    expect(session.view?.root).toMatchObject({
      kind: "split",
      axis: "row",
      ratio: 0.42,
    });
    expect(session.view?.coordinator).toEqual({
      kind: "decision-queue",
      nodeId: "decide",
    });
    // Re-opening replaces the entry Stage already pushed, so Back leaves the
    // whole queue-and-map view in one step.
    expect(push).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(window.location.search).get("pane")).toBe(
      "decision-queue:decide,card:map-card",
    );
  });

  it("splits up to four panes and ignores a fifth", () => {
    render({ knownCardIds: new Set(["a", "b", "c", "d", "e"]) });
    React.act(() => {
      session.openSingle(card("a"));
    });
    for (const id of ["b", "c", "d", "e"]) {
      React.act(() => {
        session.splitPane(session.view!.activePaneId, "row", card(id));
      });
    }
    expect(sourcesOf(session.view!)).toEqual([
      card("a"),
      card("b"),
      card("c"),
      card("d"),
    ]);

    React.act(() => {
      session.openCardsOrNodes([
        card("a"),
        card("b"),
        card("c"),
        card("d"),
        card("e"),
      ]);
    });
    expect(sourcesOf(session.view!)).toEqual([
      card("a"),
      card("b"),
      card("c"),
      card("d"),
    ]);

    React.act(() => {
      session.openCardsOrNodes([card("b")]);
    });
    expect(sourcesOf(session.view!)).toEqual([card("b")]);
  });

  it("closes a pane, remembers a closed stage, and reopens it", () => {
    render({ knownCardIds: new Set(["a", "b"]) });
    expect(session.reopenLast()).toBe(false);

    React.act(() => {
      session.openPair(card("a"), card("b"));
    });
    const opened = session.view!;
    const second = listLeafPaneIds(opened.root)[1];
    if (!second) throw new Error("expected a second pane");
    React.act(() => {
      session.closePane(second);
    });
    expect(sourcesOf(session.view!)).toEqual([card("a")]);
    expect(session.isOpen).toBe(true);

    React.act(() => {
      session.closeStage();
    });
    expect(session.view).toBeNull();
    expect(session.lastView && sourcesOf(session.lastView)).toEqual([
      card("a"),
    ]);
    expect(session.isOpen).toBe(false);

    let reopened = false;
    React.act(() => {
      reopened = session.reopenLast();
    });
    expect(reopened).toBe(true);
    expect(sourcesOf(session.view!)).toEqual([card("a")]);
  });

  it("returns false from reopenLast when nothing was closed", () => {
    render();
    let reopened = true;
    React.act(() => {
      reopened = session.reopenLast();
    });
    expect(reopened).toBe(false);
    expect(session.view).toBeNull();
  });

  it("keeps a missing card until the graph is ready, then drops every pane", () => {
    const onMissingTarget = vi.fn();
    render({
      graphReady: false,
      knownCardIds: new Set<string>(),
      knownNodeIds: new Set<string>(),
      onMissingTarget,
    });
    React.act(() => {
      session.openPair(card("gone"), node("missing"));
    });
    expect(sourcesOf(session.view!)).toEqual([card("gone"), node("missing")]);
    expect(onMissingTarget).not.toHaveBeenCalled();

    render({ graphReady: true, onMissingTarget });
    expect(session.view).toBeNull();
    expect(onMissingTarget).toHaveBeenCalledTimes(1);

    render({ graphReady: true, onMissingTarget });
    expect(onMissingTarget).toHaveBeenCalledTimes(1);
  });

  it("prunes a missing pane and leaves one that the graph still has", () => {
    const onMissingTarget = vi.fn();
    render({
      graphReady: true,
      knownCardIds: new Set(["kept"]),
      knownNodeIds: new Set<string>(),
      onMissingTarget,
    });
    React.act(() => {
      session.openPair(card("kept"), node("gone"));
    });
    expect(sourcesOf(session.view!)).toEqual([card("kept")]);
    expect(onMissingTarget).not.toHaveBeenCalled();
    expect(session.lastView).toBeNull();
  });

  it("dismissStage clears the open view and the remembered one", () => {
    render({ knownCardIds: new Set(["a"]) });
    React.act(() => {
      session.openSingle(card("a"));
    });
    React.act(() => {
      session.closeStage();
    });
    expect(session.lastView).not.toBeNull();

    React.act(() => {
      session.dismissStage();
    });
    expect(session.view).toBeNull();
    expect(session.lastView).toBeNull();
    expect(session.reopenLast()).toBe(false);
    expect(new URLSearchParams(window.location.search).get("pane")).toBeNull();
    expect(new URLSearchParams(window.location.search).get("graph")).toBe("g1");
  });

  it("adopts a loaded URL without writing it, and Back closes the stage", async () => {
    window.history.replaceState(null, "", START);
    window.history.pushState(null, "", `${START}&pane=card:keep`);
    const push = vi.spyOn(window.history, "pushState");
    render({
      graphReady: true,
      knownCardIds: new Set(["keep"]),
    });
    expect(sourcesOf(session.view!)).toEqual([card("keep")]);
    expect(push).not.toHaveBeenCalled();

    const landed = popped();
    window.history.back();
    await React.act(async () => {
      await landed;
    });
    expect(session.view).toBeNull();
    expect(session.lastView).not.toBeNull();
    expect(push).not.toHaveBeenCalled();
  });
});
