// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listLeafPaneIds } from "./stage-layout-reducer";
import type { PaneSource, StageView } from "./stage-types";
import type { SavedPresentationView } from "./stage-views-adapter";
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
      graphId: options?.graphId,
      knownNodeIds: options?.knownNodeIds ?? new Set<string>(),
      knownCardIds: options?.knownCardIds ?? new Set<string>(),
      graphReady: options?.graphReady ?? true,
      onMissingTarget: options?.onMissingTarget,
      savedViews: options?.savedViews,
      onSavedViewOpened: options?.onSavedViewOpened,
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

  it("converts an old area Review link once the graph is ready without pushing history", () => {
    window.history.replaceState(null, "", START + "&review=area&output=window");
    const push = vi.spyOn(window.history, "pushState");
    const singleOutputs = new Set(["area:window"]);
    render({ graphReady: false, singleOutputs });
    expect(session.view?.coordinator?.kind).toBe("sequence-review");

    render({
      knownNodeIds: new Set(["area"]),
      graphReady: true,
      singleOutputs,
    });

    expect(sourcesOf(session.view!)).toEqual([
      { kind: "output", nodeId: "area", port: "window" },
    ]);
    expect(session.view?.coordinator).toBeNull();
    expect(push).not.toHaveBeenCalled();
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
    // Map sits on the left at full height; the review table stays active on the
    // right so a pinned live tool can split beneath it (#459).
    expect(sourcesOf(session.view!)).toEqual([
      map,
      { kind: "decision-queue", nodeId: "decide" },
    ]);
    expect(session.view?.root).toMatchObject({
      kind: "split",
      axis: "row",
      ratio: 0.46,
    });
    expect(session.view?.panes[session.view.activePaneId]?.source).toEqual({
      kind: "decision-queue",
      nodeId: "decide",
    });
    expect(session.view?.coordinator).toEqual({
      kind: "decision-queue",
      nodeId: "decide",
    });
    // Re-opening replaces the entry Stage already pushed, so Back leaves the
    // whole queue-and-map view in one step.
    expect(push).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(window.location.search).get("pane")).toBe(
      "card:map-card,decision-queue:decide",
    );
  });

  it("opens linked candidates below the queue and closes them with the queue even after moving them", () => {
    render({
      knownNodeIds: new Set(["review"]),
      knownCardIds: new Set(["map"]),
    });

    React.act(() => session.openDecisionQueue("review", card("map"), true));

    const view = session.view!;
    const [mapId, itemsId, candidatesId] = listLeafPaneIds(view.root);
    expect(view.activePaneId).toBe(itemsId);
    expect(sourcesOf(view)).toEqual([
      card("map"),
      { kind: "decision-queue", nodeId: "review" },
      { kind: "decision-queue", nodeId: "review", role: "candidates" },
    ]);
    expect(view.root).toMatchObject({ axis: "row", second: { axis: "col" } });
    expect(new URLSearchParams(window.location.search).get("pane")).toBe(
      "card:map,decision-queue:review,decision-queue:review:candidates",
    );

    React.act(() =>
      session.movePane(candidatesId!, { kind: "root", side: "left" }),
    );

    expect(listLeafPaneIds(session.view!.root)[0]).toBe(candidatesId);

    React.act(() => session.closePane(itemsId!));

    expect(session.view?.root).toEqual({ kind: "leaf", paneId: mapId });
    expect(session.view?.activePaneId).toBe(mapId);
    expect(session.view?.coordinator).toBeNull();
  });

  it("splits up to eight panes and ignores a ninth", () => {
    const nine = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    render({ knownCardIds: new Set(nine) });
    React.act(() => {
      session.openSingle(card("a"));
    });
    for (const id of nine.slice(1)) {
      React.act(() => {
        session.splitPane(session.view!.activePaneId, "row", card(id));
      });
    }
    expect(sourcesOf(session.view!)).toEqual(nine.slice(0, 8).map(card));

    React.act(() => {
      session.openCardsOrNodes(nine.map(card));
    });
    expect(sourcesOf(session.view!)).toEqual(nine.slice(0, 8).map(card));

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

  it("pages and compares an open sequence review, syncing the URL once per entry", () => {
    const push = vi.spyOn(window.history, "pushState");
    render({ knownNodeIds: new Set(["step"]) });
    React.act(() => {
      session.openSequenceReview({
        nodeId: "step",
        port: "text",
        itemIndex: 0,
        history: "h1",
      });
    });
    let params = new URLSearchParams(window.location.search);
    expect(params.get("review")).toBe("step");
    expect(params.get("item")).toBe("1");
    expect(params.get("history")).toBe("h1");

    // Sequential dispatches in one event: the last index wins.
    React.act(() => {
      session.setReviewIndex(4);
      session.setReviewIndex(2);
    });
    expect(session.view?.coordinator).toMatchObject({
      kind: "sequence-review",
      itemIndex: 2,
    });
    params = new URLSearchParams(window.location.search);
    expect(params.get("item")).toBe("3");

    React.act(() => {
      session.setReviewCompare("previous");
    });
    expect(session.view?.coordinator).toMatchObject({
      compare: "previous",
      history: null,
    });
    params = new URLSearchParams(window.location.search);
    expect(params.get("compare")).toBe("previous");
    expect(params.get("history")).toBeNull();

    // A negative index clamps to zero; compare clears back to null.
    React.act(() => {
      session.setReviewIndex(-3);
      session.setReviewCompare(null);
    });
    expect(session.view?.coordinator).toMatchObject({
      itemIndex: 0,
      compare: null,
      history: null,
    });
    params = new URLSearchParams(window.location.search);
    expect(params.get("item")).toBe("1");
    expect(params.get("compare")).toBeNull();
    // The review opened with one push; every later sync replaced that entry.
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("ignores review actions when no sequence review is open", () => {
    render({ knownCardIds: new Set(["a"]) });
    React.act(() => {
      session.openSingle(card("a"));
    });
    const before = session.view;
    React.act(() => {
      session.setReviewIndex(3);
      session.setReviewCompare("previous");
    });
    expect(session.view).toBe(before);
    expect(session.view?.coordinator).toBeNull();
  });

  it("dismissStage dismisses a review URL and leaves nothing to reopen", () => {
    render({ knownNodeIds: new Set(["step"]) });
    React.act(() => {
      session.openSequenceReview({
        nodeId: "step",
        port: "text",
        itemIndex: 1,
      });
    });
    expect(new URLSearchParams(window.location.search).get("review")).toBe(
      "step",
    );

    React.act(() => {
      session.dismissStage();
    });
    expect(session.view).toBeNull();
    expect(session.lastView).toBeNull();
    let reopened = true;
    React.act(() => {
      reopened = session.reopenLast();
    });
    expect(reopened).toBe(false);
    const params = new URLSearchParams(window.location.search);
    expect(params.get("review")).toBeNull();
    expect(params.get("output")).toBeNull();
    expect(params.get("item")).toBeNull();
    expect(params.get("pane")).toBeNull();
    expect(params.get("graph")).toBe("g1");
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

  describe("saved views", () => {
    const SAVED: SavedPresentationView = {
      id: "view-a",
      title: "Places",
      root: {
        kind: "split",
        id: "s-a",
        axis: "row",
        ratio: 0.3,
        first: { kind: "leaf", pane_id: "pa" },
        second: { kind: "leaf", pane_id: "pb" },
      },
      panes: [
        {
          id: "pa",
          source: { kind: "card", card_id: "map" },
          sync_mode: "filter",
        },
        { id: "pb", source: { kind: "node", node_id: "step" } },
      ],
      coordinator_kind: "none",
    };
    const known = {
      knownNodeIds: new Set(["step"]),
      knownCardIds: new Set(["map"]),
    };
    const viewParam = () =>
      new URLSearchParams(window.location.search).get("view");

    it("opens a saved area review as one output without rewriting the saved view", () => {
      const view: SavedPresentationView = {
        ...SAVED,
        coordinator_kind: "sequence-review",
        coordinator_node_id: "step",
        coordinator_port: "window",
      };
      const original = structuredClone(view);
      window.history.replaceState(null, "", `${START}&view=view-a`);
      const push = vi.spyOn(window.history, "pushState");

      render({
        ...known,
        graphReady: true,
        singleOutputs: new Set(["step:window"]),
        savedViews: [view],
      });

      expect(sourcesOf(session.view!)).toEqual([
        { kind: "output", nodeId: "step", port: "window" },
      ]);
      expect(session.view?.coordinator).toBeNull();
      expect(view).toEqual(original);
      expect(push).not.toHaveBeenCalled();
    });

    it("resolves reused view ids against the destination definition after it loads", () => {
      window.history.replaceState(null, "", `${START}&view=view-a`);
      render({ ...known, graphId: "g1", savedViews: [SAVED] });
      expect(sourcesOf(session.view!)).toEqual([card("map"), node("step")]);
      window.history.replaceState(
        null,
        "",
        `${START.replace("g1", "g2")}&view=view-a`,
      );
      render({ graphReady: false, graphId: "g2", savedViews: [] });
      expect(viewParam()).toBe("view-a");
      render({
        graphReady: true,
        graphId: "g2",
        knownCardIds: new Set(["scan"]),
        savedViews: [
          {
            ...SAVED,
            title: "Other places",
            panes: [
              { id: "pa", source: { kind: "card", card_id: "scan" } },
              SAVED.panes[1]!,
            ],
          },
        ],
      });
      expect(sourcesOf(session.view!)).toEqual([card("scan"), node("step")]);
      expect(session.lastView).toBeNull();
    });

    it("waits for the graph before reading ?view=, then opens it without a write", () => {
      window.history.replaceState(null, "", `${START}&view=view-a`);
      const push = vi.spyOn(window.history, "pushState");
      const replace = vi.spyOn(window.history, "replaceState");
      const onSavedViewOpened = vi.fn();
      const onMissingTarget = vi.fn();
      render({
        ...known,
        graphReady: false,
        savedViews: [],
        onSavedViewOpened,
        onMissingTarget,
      });
      expect(session.view).toBeNull();
      expect(viewParam()).toBe("view-a");

      render({ graphReady: true, savedViews: [SAVED] });
      expect(session.view?.id).toBe("view-a");
      expect(sourcesOf(session.view!)).toEqual([card("map"), node("step")]);
      expect(viewParam()).toBe("view-a");
      expect(push).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
      expect(onMissingTarget).not.toHaveBeenCalled();
      expect(onSavedViewOpened).toHaveBeenCalledTimes(1);
      expect(onSavedViewOpened).toHaveBeenCalledWith(SAVED, { pa: "filter" });

      render({ graphReady: true, savedViews: [SAVED] });
      expect(onSavedViewOpened).toHaveBeenCalledTimes(1);
    });

    it("clears a ?view= the loaded graph does not hold, once", () => {
      window.history.replaceState(null, "", `${START}&view=view-gone`);
      const onMissingTarget = vi.fn();
      render({ ...known, graphReady: false, savedViews: [], onMissingTarget });
      expect(viewParam()).toBe("view-gone");
      expect(onMissingTarget).not.toHaveBeenCalled();

      render({ graphReady: true, savedViews: [SAVED] });
      expect(viewParam()).toBeNull();
      expect(new URLSearchParams(window.location.search).get("graph")).toBe(
        "g1",
      );
      expect(session.view).toBeNull();
      expect(onMissingTarget).toHaveBeenCalledTimes(1);

      render({ graphReady: true, savedViews: [SAVED] });
      expect(onMissingTarget).toHaveBeenCalledTimes(1);
    });

    it("edits and clears only the chosen pane's filters without changing the saved View", () => {
      render({ ...known, savedViews: [SAVED] });
      React.act(() => session.openSavedView(SAVED));
      const filters = [{ column: "longitude", op: "is_empty" }] as const;

      React.act(() => session.setPaneFilters("pb", filters));

      expect(session.view?.panes.pb?.filters).toEqual(filters);
      expect(session.view?.panes.pa?.filters).toBeUndefined();
      expect(viewParam()).toBe("view-a");
      expect(SAVED.panes[1]?.filters).toBeUndefined();

      React.act(() => session.setPaneFilters("pb", []));

      expect(session.view?.panes.pb?.filters).toBeUndefined();
    });

    it("opens a saved view by id and keeps that id through local edits", () => {
      const onSavedViewOpened = vi.fn();
      render({ ...known, savedViews: [SAVED], onSavedViewOpened });
      React.act(() => {
        session.openSavedView(SAVED);
      });
      expect(viewParam()).toBe("view-a");
      expect(
        new URLSearchParams(window.location.search).get("pane"),
      ).toBeNull();
      expect(onSavedViewOpened).toHaveBeenCalledWith(SAVED, { pa: "filter" });

      React.act(() => {
        session.setSplitRatio("s-a", 0.6);
        session.setPaneMode("pa", "map");
        session.setPaneColumns("pb", ["settlement", "ocr_text"]);
        session.toggleMaximize("pb");
        session.splitPane("pb", "col", card("map"), 0.38);
      });
      render();
      expect(session.view?.id).toBe("view-a");
      expect(listLeafPaneIds(session.view!.root)).toHaveLength(3);
      expect(session.view?.panes.pa?.mode).toBe("map");
      expect(session.view?.panes.pb?.visibleColumns).toEqual([
        "settlement",
        "ocr_text",
      ]);
      expect(viewParam()).toBe("view-a");

      // Clearing visibleColumns resets the pane back to default without touching the URL.
      React.act(() => {
        session.setPaneColumns("pb", null);
      });
      expect(session.view?.panes.pb?.visibleColumns).toBeUndefined();

      // Reset: the same view again drops the tweaks.
      React.act(() => {
        session.openSavedView(SAVED);
      });
      expect(listLeafPaneIds(session.view!.root)).toEqual(["pa", "pb"]);
      expect(session.view?.root).toMatchObject({ ratio: 0.3 });
    });

    it("keeps a view it just saved open while the saved list catches up", () => {
      const onMissingTarget = vi.fn();
      render({ ...known, savedViews: [], onMissingTarget });
      React.act(() => {
        session.openSavedView(SAVED);
      });
      render();
      expect(session.view?.id).toBe("view-a");
      expect(viewParam()).toBe("view-a");
      expect(onMissingTarget).not.toHaveBeenCalled();

      render({ savedViews: [SAVED] });
      expect(session.view?.id).toBe("view-a");
    });

    it("guards browser Back (popstate) and restores the URL until proceed() confirms", () => {
      let pendingProceed: (() => void) | null = null;
      const guardUrlChange = vi.fn(({ nextView, proceed }) => {
        if (nextView === null) {
          pendingProceed = proceed;
          return true;
        }
        return false;
      });
      render({ ...known, guardUrlChange });

      React.act(() => {
        session.openDecisionQueue("step");
      });
      expect(session.view).not.toBeNull();
      const stageSearch = window.location.search;
      expect(stageSearch).toContain("pane=");

      // Simulate browser Back clearing Stage params (keeping ?graph=g1) and firing popstate.
      window.history.replaceState(
        null,
        "",
        "/workspaces/w/projects/p?graph=g1",
      );
      React.act(() => {
        window.dispatchEvent(new PopStateEvent("popstate"));
      });

      // Stage remains mounted and its URL was restored pending confirmation.
      expect(guardUrlChange).toHaveBeenCalledTimes(1);
      expect(session.view).not.toBeNull();
      expect(window.location.search).toBe(stageSearch);
      expect(pendingProceed).not.toBeNull();

      // Confirming leave adopts the deferred URL and closes Stage.
      React.act(() => {
        pendingProceed?.();
      });
      expect(session.view).toBeNull();
      expect(window.location.search).toBe("?graph=g1");
    });
  });
});
