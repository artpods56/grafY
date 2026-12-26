import { describe, expect, it } from "vitest";

import {
  clampRatio,
  findSplitById,
  INITIAL_STAGE_STATE,
  isSourceValid,
  listLeafPaneIds,
  reduceStage,
  type StageAction,
  type StageEffect,
  type StageState,
} from "./stage-layout-reducer";
import type { PaneSource, SplitNode, StageView } from "./stage-types";

function run(state: StageState, ...actions: StageAction[]) {
  const effects: StageEffect[] = [];
  let next = state;
  for (const action of actions) {
    next = reduceStage(next, action, (effect) => {
      effects.push(effect);
    });
  }
  return { state: next, effects };
}

function viewOf(state: StageState): StageView {
  if (!state.view) throw new Error("expected an open stage");
  return state.view;
}

const card = (cardId: string): PaneSource => ({ kind: "card", cardId });
const node = (nodeId: string): PaneSource => ({ kind: "node", nodeId });

function openSingle(cardId = "a", paneId = "p0", viewId = "v"): StageAction {
  return { kind: "open_single", source: card(cardId), paneId, viewId };
}

describe("stage layout helpers", () => {
  it("lists leaves first-child first and finds a split by id", () => {
    const opened = viewOf(
      run(INITIAL_STAGE_STATE, {
        kind: "open_pair",
        first: card("a"),
        second: card("b"),
        paneIds: ["p0", "p1"],
        splitId: "s0",
        viewId: "v",
      }).state,
    );
    const split = run(
      { view: opened, lastView: null },
      {
        kind: "split_pane",
        targetPaneId: "p1",
        axis: "col",
        newSource: card("c"),
        newPaneId: "p2",
        splitId: "s1",
      },
    ).state;
    const root = viewOf(split).root;
    expect(listLeafPaneIds(root)).toEqual(["p0", "p1", "p2"]);
    expect(findSplitById(root, "s1")).toMatchObject({
      kind: "split",
      id: "s1",
      axis: "col",
    });
    expect(findSplitById(root, "p0")).toBeNull();
    expect(findSplitById(root, "missing")).toBeNull();
  });

  it("clamps ratios and treats a non-number as one half", () => {
    expect(clampRatio(0.5)).toBe(0.5);
    expect(clampRatio(0.2)).toBe(0.2);
    expect(clampRatio(0.8)).toBe(0.8);
    expect(clampRatio(0.1)).toBe(0.2);
    expect(clampRatio(1.4)).toBe(0.8);
    expect(clampRatio(Number.NaN)).toBe(0.5);
    expect(clampRatio(Number.POSITIVE_INFINITY)).toBe(0.5);
    expect(clampRatio(Number.NEGATIVE_INFINITY)).toBe(0.5);
  });

  it("keeps an artifact and a review slot, and drops a missing node or card", () => {
    const nodes = new Set(["n"]);
    const cards = new Set(["a"]);
    expect(isSourceValid(card("a"), nodes, cards)).toBe(true);
    expect(isSourceValid(card("gone"), nodes, cards)).toBe(false);
    expect(isSourceValid(node("n"), nodes, cards)).toBe(true);
    expect(isSourceValid(node("gone"), nodes, cards)).toBe(false);
    expect(
      isSourceValid(
        { kind: "output", nodeId: "n", port: "text" },
        nodes,
        cards,
      ),
    ).toBe(true);
    expect(
      isSourceValid(
        { kind: "output", nodeId: "gone", port: "text" },
        nodes,
        cards,
      ),
    ).toBe(false);
    expect(
      isSourceValid({ kind: "decision-queue", nodeId: "gone" }, nodes, cards),
    ).toBe(false);
    expect(
      isSourceValid(
        {
          kind: "artifact",
          ref: { artifact_id: "id", artifact_type: "text", schema_version: 1 },
        },
        nodes,
        cards,
      ),
    ).toBe(true);
    expect(
      isSourceValid({ kind: "review-slot", role: "source" }, nodes, cards),
    ).toBe(true);
    expect(
      isSourceValid({ kind: "live-tool", nodeId: "n" }, nodes, cards),
    ).toBe(true);
    expect(
      isSourceValid({ kind: "live-tool", nodeId: "gone" }, nodes, cards),
    ).toBe(false);
  });
});

describe("reduceStage", () => {
  it("opens one pane and syncs that view", () => {
    const { state, effects } = run(INITIAL_STAGE_STATE, openSingle());
    const opened = viewOf(state);
    expect(opened).toMatchObject({
      id: "v",
      activePaneId: "p0",
      maximizedPaneId: null,
      coordinator: null,
      root: { kind: "leaf", paneId: "p0" },
    });
    expect(opened.panes.p0?.source).toEqual(card("a"));
    expect(state.lastView).toBeNull();
    expect(effects).toEqual([{ kind: "sync_url", view: opened }]);
  });

  it("opens a pair on a row at one half, and clamps a ratio", () => {
    const coordinator = {
      kind: "sequence-review" as const,
      nodeId: "n",
      port: "text",
      itemIndex: 2,
      compare: null,
      history: null,
    };
    const { state, effects } = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: { kind: "review-slot", role: "source" },
      second: { kind: "review-slot", role: "output" },
      axis: "col",
      ratio: 0.1,
      paneIds: ["src", "out"],
      splitId: "s0",
      viewId: "review",
      coordinator,
    });
    const opened = viewOf(state);
    expect(opened.root).toMatchObject({
      kind: "split",
      id: "s0",
      axis: "col",
      ratio: 0.2,
    });
    expect(listLeafPaneIds(opened.root)).toEqual(["src", "out"]);
    expect(opened.activePaneId).toBe("src");
    expect(opened.coordinator).toEqual(coordinator);
    expect(effects).toEqual([{ kind: "sync_url", view: opened }]);
  });

  it("splits up to eight panes, refuses a ninth, and leaves maximize", () => {
    let state = run(INITIAL_STAGE_STATE, openSingle("a", "p0")).state;
    state = run(state, {
      kind: "toggle_maximize",
      paneId: "p0",
    }).state;
    expect(viewOf(state).maximizedPaneId).toBe("p0");

    const added = ["p1", "p2", "p3", "p4", "p5", "p6", "p7"] as const;
    for (const [index, paneId] of added.entries()) {
      const leaves = listLeafPaneIds(viewOf(state).root);
      const target = leaves[leaves.length - 1];
      if (!target) throw new Error("expected a pane to split");
      const step = run(state, {
        kind: "split_pane",
        targetPaneId: target,
        axis: index % 2 === 0 ? "row" : "col",
        newSource: card(paneId),
        newPaneId: paneId,
        splitId: `s${index}`,
      });
      expect(step.effects).toHaveLength(1);
      state = step.state;
    }

    const full = viewOf(state);
    expect(listLeafPaneIds(full.root)).toEqual([...["p0"], ...added]);
    expect(full.maximizedPaneId).toBeNull();
    expect(full.activePaneId).toBe("p7");

    const effects: StageEffect[] = [];
    const refused = reduceStage(
      state,
      {
        kind: "split_pane",
        targetPaneId: "p7",
        axis: "row",
        newSource: card("p8"),
        newPaneId: "p8",
        splitId: "s7",
      },
      (effect) => {
        effects.push(effect);
      },
    );
    expect(refused).toBe(state);
    expect(effects).toEqual([]);
  });

  it("collapses the parent split when a pane closes", () => {
    let state = run(INITIAL_STAGE_STATE, openSingle("a", "p0")).state;
    state = run(state, {
      kind: "split_pane",
      targetPaneId: "p0",
      axis: "row",
      newSource: card("b"),
      newPaneId: "p1",
      splitId: "s0",
    }).state;
    state = run(state, {
      kind: "split_pane",
      targetPaneId: "p1",
      axis: "row",
      newSource: card("c"),
      newPaneId: "p2",
      splitId: "s1",
    }).state;
    state = run(state, { kind: "activate_pane", paneId: "p1" }).state;
    state = run(state, { kind: "toggle_maximize", paneId: "p1" }).state;
    expect(viewOf(state).maximizedPaneId).toBe("p1");

    const closed = run(state, { kind: "close_pane", paneId: "p1" });
    const next = viewOf(closed.state);
    expect(listLeafPaneIds(next.root)).toEqual(["p0", "p2"]);
    expect(next.root).toMatchObject({ kind: "split", id: "s0" });
    expect(next.activePaneId).toBe("p2");
    expect(next.maximizedPaneId).toBeNull();
    expect(next.panes.p1).toBeUndefined();
    expect(closed.effects).toEqual([{ kind: "sync_url", view: next }]);
  });

  it("keeps maximize on a pane that stayed open", () => {
    let state = run(
      INITIAL_STAGE_STATE,
      {
        kind: "open_pair",
        first: card("a"),
        second: card("b"),
        paneIds: ["p0", "p1"],
        splitId: "s0",
        viewId: "v",
      },
      { kind: "toggle_maximize", paneId: "p0" },
    ).state;
    state = run(state, { kind: "close_pane", paneId: "p1" }).state;
    expect(viewOf(state).root).toEqual({ kind: "leaf", paneId: "p0" });
    expect(viewOf(state).maximizedPaneId).toBe("p0");
    expect(viewOf(state).activePaneId).toBe("p0");
  });

  it("closes the stage when the last pane closes and remembers it", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const remembered = viewOf(opened);
    const closed = run(opened, { kind: "close_pane", paneId: "p0" });
    expect(closed.state.view).toBeNull();
    expect(closed.state.lastView).toEqual(remembered);
    expect(closed.effects).toEqual([{ kind: "sync_url", view: null }]);

    const unknown = run(opened, { kind: "close_pane", paneId: "missing" });
    expect(unknown.state).toBe(opened);
    expect(unknown.effects).toEqual([]);
  });

  it("reopens the remembered view and ignores a second open stage", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const closed = run(opened, { kind: "close_stage" });
    expect(closed.state.view).toBeNull();
    expect(closed.state.lastView).toEqual(viewOf(opened));

    const reopened = run(closed.state, { kind: "reopen_last" });
    expect(reopened.state.view).toEqual(viewOf(opened));
    expect(reopened.effects).toEqual([
      { kind: "sync_url", view: viewOf(opened) },
    ]);

    const stay = run(reopened.state, { kind: "reopen_last" });
    expect(stay.state).toBe(reopened.state);
    expect(stay.effects).toEqual([]);
    expect(
      run(INITIAL_STAGE_STATE, { kind: "reopen_last" }).state.view,
    ).toBeNull();
  });

  it("clamps a split ratio and does not sync the URL", () => {
    const opened = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: card("a"),
      second: card("b"),
      paneIds: ["p0", "p1"],
      splitId: "s0",
      viewId: "v",
      ratio: 0.4,
    }).state;

    const low = run(opened, {
      kind: "set_split_ratio",
      splitId: "s0",
      ratio: 0,
    });
    expect(findSplitById(viewOf(low.state).root, "s0")?.ratio).toBe(0.2);
    expect(low.effects).toEqual([]);

    const high = run(low.state, {
      kind: "set_split_ratio",
      splitId: "s0",
      ratio: 2,
    });
    expect(findSplitById(viewOf(high.state).root, "s0")?.ratio).toBe(0.8);

    const nan = run(high.state, {
      kind: "set_split_ratio",
      splitId: "s0",
      ratio: Number.NaN,
    });
    expect(findSplitById(viewOf(nan.state).root, "s0")?.ratio).toBe(0.5);
    const moved = run(nan.state, {
      kind: "set_split_ratio",
      splitId: "s0",
      ratio: 0.3,
    });
    const infinite = run(moved.state, {
      kind: "set_split_ratio",
      splitId: "s0",
      ratio: Number.POSITIVE_INFINITY,
    });
    expect(findSplitById(viewOf(infinite.state).root, "s0")?.ratio).toBe(0.5);
    expect(infinite.effects).toEqual([]);

    const same = reduceStage(
      infinite.state,
      { kind: "set_split_ratio", splitId: "s0", ratio: 0.5 },
      () => {
        throw new Error("ratio sync");
      },
    );
    expect(same).toBe(infinite.state);
    expect(
      reduceStage(
        infinite.state,
        { kind: "set_split_ratio", splitId: "missing", ratio: 0.4 },
        () => {
          throw new Error("ratio sync");
        },
      ),
    ).toBe(infinite.state);
  });

  it("toggles maximize without syncing, and activates the pane", () => {
    const opened = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: card("a"),
      second: card("b"),
      paneIds: ["p0", "p1"],
      splitId: "s0",
      viewId: "v",
    }).state;
    const on = run(opened, { kind: "toggle_maximize", paneId: "p1" });
    expect(viewOf(on.state).maximizedPaneId).toBe("p1");
    expect(viewOf(on.state).activePaneId).toBe("p1");
    expect(on.effects).toEqual([]);

    const off = run(on.state, { kind: "toggle_maximize", paneId: "p1" });
    expect(viewOf(off.state).maximizedPaneId).toBeNull();
    expect(viewOf(off.state).activePaneId).toBe("p1");
    expect(
      run(opened, { kind: "toggle_maximize", paneId: "missing" }).state,
    ).toBe(opened);

    const active = run(opened, { kind: "activate_pane", paneId: "p1" });
    expect(viewOf(active.state).activePaneId).toBe("p1");
    expect(active.effects).toEqual([]);
    expect(
      run(active.state, { kind: "activate_pane", paneId: "p1" }).state,
    ).toBe(active.state);
  });

  it("swaps two panes in the tree and syncs", () => {
    const opened = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: card("a"),
      second: node("n"),
      paneIds: ["p0", "p1"],
      splitId: "s0",
      viewId: "v",
    }).state;
    const swapped = run(opened, { kind: "swap_panes", a: "p0", b: "p1" });
    expect(listLeafPaneIds(viewOf(swapped.state).root)).toEqual(["p1", "p0"]);
    expect(viewOf(swapped.state).panes.p0?.source).toEqual(card("a"));
    expect(viewOf(swapped.state).panes.p1?.source).toEqual(node("n"));
    expect(swapped.effects).toEqual([
      { kind: "sync_url", view: viewOf(swapped.state) },
    ]);
    expect(
      run(opened, { kind: "swap_panes", a: "p0", b: "missing" }).state,
    ).toBe(opened);
  });

  it("replaces a pane source and syncs, and stores a mode without syncing", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const sourced = run(opened, {
      kind: "set_pane_source",
      paneId: "p0",
      source: node("n"),
    });
    expect(viewOf(sourced.state).panes.p0?.source).toEqual(node("n"));
    expect(sourced.effects).toEqual([
      { kind: "sync_url", view: viewOf(sourced.state) },
    ]);
    expect(
      run(sourced.state, {
        kind: "set_pane_source",
        paneId: "p0",
        source: node("n"),
      }).state,
    ).toBe(sourced.state);

    const mode = run(sourced.state, {
      kind: "set_pane_mode",
      paneId: "p0",
      mode: "diff",
    });
    expect(viewOf(mode.state).panes.p0?.mode).toBe("diff");
    expect(mode.effects).toEqual([]);
    expect(
      run(mode.state, { kind: "set_pane_mode", paneId: "p0", mode: "diff" })
        .state,
    ).toBe(mode.state);
  });

  it("restores a whole view", () => {
    const stored = viewOf(
      run(INITIAL_STAGE_STATE, openSingle("saved", "leaf", "saved")).state,
    );
    const restored = run(INITIAL_STAGE_STATE, {
      kind: "open_view",
      view: stored,
    });
    expect(restored.state.view).toBe(stored);
    expect(restored.effects).toEqual([{ kind: "sync_url", view: stored }]);
  });

  it("drops panes whose node or card is gone and clears a coordinator", () => {
    const artifact: PaneSource = {
      kind: "artifact",
      ref: { artifact_id: "art", artifact_type: "text", schema_version: 1 },
    };
    let state = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: card("a"),
      second: artifact,
      paneIds: ["p0", "p1"],
      splitId: "s0",
      viewId: "v",
    }).state;
    state = run(state, {
      kind: "split_pane",
      targetPaneId: "p1",
      axis: "row",
      newSource: { kind: "output", nodeId: "gone", port: "text" },
      newPaneId: "p2",
      splitId: "s1",
    }).state;
    state = run(state, {
      kind: "set_coordinator",
      coordinator: { kind: "decision-queue", nodeId: "gone" },
    }).state;

    const pruned = run(state, {
      kind: "prune_missing",
      singleOutputs: new Set<string>(),
      knownNodeIds: new Set<string>(),
      knownCardIds: new Set<string>(),
    });
    const next = viewOf(pruned.state);
    expect(listLeafPaneIds(next.root)).toEqual(["p1"]);
    expect(next.panes.p1?.source).toEqual(artifact);
    expect(next.coordinator).toBeNull();
    expect(next.activePaneId).toBe("p1");
    expect(pruned.effects).toEqual([{ kind: "sync_url", view: next }]);
    expect(pruned.state.lastView).toBeNull();
  });

  it("closes a lost review slot and focuses the independent card in the same view", () => {
    const opened = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: { kind: "review-slot", role: "output" },
      second: card("places"),
      paneIds: ["slot", "table"],
      splitId: "split",
      viewId: "view-places",
      coordinator: {
        kind: "sequence-review",
        nodeId: "ocr",
        port: "pages",
        itemIndex: 0,
        compare: null,
        history: null,
      },
    }).state;
    const pruned = run(opened, {
      kind: "prune_missing",
      singleOutputs: new Set<string>(),
      knownNodeIds: new Set<string>(),
      knownCardIds: new Set(["places"]),
    });
    expect(viewOf(pruned.state)).toMatchObject({
      id: "view-places",
      coordinator: null,
      activePaneId: "table",
      root: { kind: "leaf", paneId: "table" },
    });
    expect(Object.keys(viewOf(pruned.state).panes)).toEqual(["table"]);
  });

  it("drops a live-tool pane with its step, like a node pane", () => {
    const paired = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: card("a"),
      second: { kind: "live-tool", nodeId: "tool" },
      paneIds: ["p0", "p1"],
      splitId: "s0",
      viewId: "v",
    }).state;
    const pruned = run(paired, {
      kind: "prune_missing",
      singleOutputs: new Set<string>(),
      knownNodeIds: new Set<string>(),
      knownCardIds: new Set(["a"]),
    });
    const next = viewOf(pruned.state);
    expect(listLeafPaneIds(next.root)).toEqual(["p0"]);
    expect(next.panes.p1).toBeUndefined();

    const only = run(INITIAL_STAGE_STATE, {
      kind: "open_single",
      source: { kind: "live-tool", nodeId: "tool" },
      paneId: "p0",
      viewId: "v",
    }).state;
    const emptied = run(only, {
      kind: "prune_missing",
      singleOutputs: new Set<string>(),
      knownNodeIds: new Set<string>(),
      knownCardIds: new Set<string>(),
    });
    expect(emptied.state.view).toBeNull();
  });

  it("closes an emptied stage without remembering it", () => {
    const first = run(INITIAL_STAGE_STATE, openSingle("kept", "old", "old"));
    const closed = run(first.state, { kind: "close_stage" });
    const second = run(closed.state, openSingle("doomed", "new", "new"));
    const pruned = run(second.state, {
      kind: "prune_missing",
      singleOutputs: new Set<string>(),
      knownNodeIds: new Set<string>(),
      knownCardIds: new Set<string>(),
    });
    expect(pruned.state.view).toBeNull();
    expect(pruned.state.lastView).toEqual(viewOf(first.state));
    expect(pruned.effects).toEqual([{ kind: "sync_url", view: null }]);

    const only = run(INITIAL_STAGE_STATE, {
      kind: "open_single",
      source: { kind: "decision-queue", nodeId: "n" },
      paneId: "p0",
      viewId: "v",
    }).state;
    const emptied = run(only, {
      kind: "prune_missing",
      singleOutputs: new Set<string>(),
      knownNodeIds: new Set<string>(),
      knownCardIds: new Set(["unused"]),
    });
    expect(emptied.state).toEqual({ view: null, lastView: null });
    expect(run(emptied.state, { kind: "reopen_last" }).state.view).toBeNull();

    const live = run(INITIAL_STAGE_STATE, openSingle()).state;
    const kept = run(live, {
      kind: "prune_missing",
      singleOutputs: new Set<string>(),
      knownNodeIds: new Set<string>(),
      knownCardIds: new Set(["a"]),
    });
    expect(kept.state).toBe(live);
    expect(kept.effects).toEqual([]);
  });

  it("syncs a sequence-review address and not a decision-queue node change", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const review = {
      kind: "sequence-review" as const,
      nodeId: "n",
      port: "text",
      itemIndex: 0,
      compare: null,
      history: null,
    };
    const started = run(opened, {
      kind: "set_coordinator",
      coordinator: review,
    });
    expect(viewOf(started.state).coordinator).toEqual(review);
    expect(started.effects).toEqual([
      { kind: "sync_url", view: viewOf(started.state) },
    ]);

    const paged = run(started.state, {
      kind: "set_coordinator",
      coordinator: { ...review, itemIndex: 4, compare: "previous" },
    });
    expect(paged.effects).toHaveLength(1);

    const queue = run(paged.state, {
      kind: "set_coordinator",
      coordinator: { kind: "decision-queue", nodeId: "n" },
    });
    expect(queue.effects).toHaveLength(1);
    const moved = run(queue.state, {
      kind: "set_coordinator",
      coordinator: { kind: "decision-queue", nodeId: "other" },
    });
    expect(viewOf(moved.state).coordinator).toEqual({
      kind: "decision-queue",
      nodeId: "other",
    });
    expect(moved.effects).toEqual([]);
  });
});

describe("set_pane_columns", () => {
  it("sets the ordered columns without syncing the URL", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const set = run(opened, {
      kind: "set_pane_columns",
      paneId: "p0",
      visibleColumns: ["b", "a"],
    });
    expect(viewOf(set.state).panes.p0?.visibleColumns).toEqual(["b", "a"]);
    expect(set.effects).toEqual([]);
  });

  it("no-ops when the columns are unchanged, the pane is missing, or no Stage is open", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const set = run(opened, {
      kind: "set_pane_columns",
      paneId: "p0",
      visibleColumns: ["b", "a"],
    }).state;
    const same = run(set, {
      kind: "set_pane_columns",
      paneId: "p0",
      visibleColumns: ["b", "a"],
    });
    expect(same.state).toBe(set);
    const reordered = run(set, {
      kind: "set_pane_columns",
      paneId: "p0",
      visibleColumns: ["a", "b"],
    });
    expect(viewOf(reordered.state).panes.p0?.visibleColumns).toEqual([
      "a",
      "b",
    ]);
    const missing = run(set, {
      kind: "set_pane_columns",
      paneId: "nope",
      visibleColumns: ["a"],
    });
    expect(missing.state).toBe(set);
    expect(
      run(INITIAL_STAGE_STATE, {
        kind: "set_pane_columns",
        paneId: "p0",
        visibleColumns: ["a"],
      }).state,
    ).toBe(INITIAL_STAGE_STATE);
  });

  it("clears the key on null or an empty list, and null on an unset pane is a no-op", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const fromNull = run(opened, {
      kind: "set_pane_columns",
      paneId: "p0",
      visibleColumns: null,
    });
    expect(fromNull.state).toBe(opened);

    const set = run(opened, {
      kind: "set_pane_columns",
      paneId: "p0",
      visibleColumns: ["a"],
    }).state;
    for (const clearing of [null, []] as const) {
      const cleared = run(set, {
        kind: "set_pane_columns",
        paneId: "p0",
        visibleColumns: clearing,
      });
      const pane = viewOf(cleared.state).panes.p0;
      expect(pane?.visibleColumns).toBeUndefined();
      expect(pane && "visibleColumns" in pane).toBe(false);
    }
  });

  it("clears the columns when the pane is swapped to a different source", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const withColumns = run(opened, {
      kind: "set_pane_columns",
      paneId: "p0",
      visibleColumns: ["a", "b"],
    }).state;
    const swapped = run(withColumns, {
      kind: "set_pane_source",
      paneId: "p0",
      source: node("n"),
    });
    const pane = viewOf(swapped.state).panes.p0;
    expect(pane?.source).toEqual(node("n"));
    expect(pane && "visibleColumns" in pane).toBe(false);
    expect(swapped.effects).toEqual([
      { kind: "sync_url", view: viewOf(swapped.state) },
    ]);

    // Re-setting the same source is a no-op and keeps the columns.
    const same = run(withColumns, {
      kind: "set_pane_source",
      paneId: "p0",
      source: card("a"),
    });
    expect(same.state).toBe(withColumns);
  });
});

/** `r(p0,c(p1,p2))`: one pane on the left, two stacked on the right. */
function threePanes(): StageState {
  const panes = ["p0", "p1", "p2"] as const;
  return {
    view: {
      id: "v",
      root: {
        kind: "split",
        id: "s0",
        axis: "row",
        ratio: 0.5,
        first: { kind: "leaf", paneId: "p0" },
        second: {
          kind: "split",
          id: "s1",
          axis: "col",
          ratio: 0.5,
          first: { kind: "leaf", paneId: "p1" },
          second: { kind: "leaf", paneId: "p2" },
        },
      },
      panes: Object.fromEntries(
        panes.map((id) => [id, { id, source: card(id) }]),
      ),
      activePaneId: "p0",
      maximizedPaneId: "p1",
      coordinator: null,
    },
    lastView: null,
  };
}

/** The tree as `r(…)` / `c(…)` text, ratios left out. */
function shape(node: SplitNode): string {
  if (node.kind === "leaf") return node.paneId;
  const axis = node.axis === "row" ? "r" : "c";
  return `${axis}(${shape(node.first)},${shape(node.second)})`;
}

describe("move_pane", () => {
  const move = (
    state: StageState,
    sourcePaneId: string,
    target: Extract<StageAction, { kind: "move_pane" }>["target"],
  ) => run(state, { kind: "move_pane", sourcePaneId, target, splitId: "s9" });

  it("swaps on a pane's centre and takes focus", () => {
    const moved = move(threePanes(), "p0", {
      kind: "pane",
      paneId: "p2",
      zone: "center",
    });
    const view = viewOf(moved.state);
    expect(shape(view.root)).toBe("r(p2,c(p1,p0))");
    expect(view.activePaneId).toBe("p0");
    expect(view.maximizedPaneId).toBeNull();
    expect(moved.effects).toEqual([{ kind: "sync_url", view }]);
  });

  it("docks beside a pane, collapsing the split it left", () => {
    const left = move(threePanes(), "p2", {
      kind: "pane",
      paneId: "p0",
      zone: "left",
    });
    expect(shape(viewOf(left.state).root)).toBe("r(r(p2,p0),p1)");
    const below = move(threePanes(), "p0", {
      kind: "pane",
      paneId: "p1",
      zone: "bottom",
    });
    const view = viewOf(below.state);
    expect(shape(view.root)).toBe("c(c(p1,p0),p2)");
    expect(view.panes).toEqual(viewOf(threePanes()).panes);
    expect(findSplitById(view.root, "s9")).toMatchObject({
      axis: "col",
      ratio: 0.5,
    });
  });

  it("docks across the whole bottom: two on top, one wide below", () => {
    const moved = move(threePanes(), "p2", { kind: "root", side: "bottom" });
    const view = viewOf(moved.state);
    expect(shape(view.root)).toBe("c(r(p0,p1),p2)");
    // The wide pane takes a strip, not half the Stage.
    expect(view.root).toMatchObject({ id: "s9", ratio: 0.65 });
    expect(view.activePaneId).toBe("p2");
    expect(moved.effects).toEqual([{ kind: "sync_url", view }]);

    const top = move(threePanes(), "p1", { kind: "root", side: "top" });
    expect(shape(viewOf(top.state).root)).toBe("c(p1,r(p0,p2))");
    expect(viewOf(top.state).root).toMatchObject({ ratio: 0.35 });
  });

  it("halves the Stage when docking one of two panes", () => {
    const pair = run(INITIAL_STAGE_STATE, {
      kind: "open_pair",
      first: card("a"),
      second: card("b"),
      paneIds: ["p0", "p1"],
      splitId: "s0",
      viewId: "v",
    }).state;
    const moved = move(pair, "p0", { kind: "root", side: "bottom" });
    expect(shape(viewOf(moved.state).root)).toBe("c(p1,p0)");
    expect(viewOf(moved.state).root).toMatchObject({ ratio: 0.5 });
  });

  it("leaves a pane that already runs along that edge alone", () => {
    const docked = move(threePanes(), "p2", {
      kind: "root",
      side: "bottom",
    }).state;
    const again = move(docked, "p2", { kind: "root", side: "bottom" });
    expect(again.state).toBe(docked);
    expect(again.effects).toEqual([]);
  });

  it("ignores a lone pane, itself, and panes that are not there", () => {
    const single = run(INITIAL_STAGE_STATE, openSingle()).state;
    expect(move(single, "p0", { kind: "root", side: "left" }).state).toBe(
      single,
    );
    const state = threePanes();
    for (const target of [
      { kind: "pane", paneId: "p0", zone: "left" },
      { kind: "pane", paneId: "missing", zone: "center" },
    ] as const) {
      const result = move(state, "p0", target);
      expect(result.state).toBe(state);
      expect(result.effects).toEqual([]);
    }
    expect(move(state, "missing", { kind: "root", side: "top" }).state).toBe(
      state,
    );
  });
});

describe("split_root", () => {
  it("docks a new pane along a whole edge at a strip's share", () => {
    const opened = threePanes();
    const result = run(opened, {
      kind: "split_root",
      side: "bottom",
      newSource: { kind: "flow" },
      newPaneId: "p3",
      splitId: "s9",
    });
    const view = viewOf(result.state);
    expect(shape(view.root)).toBe("c(r(p0,c(p1,p2)),p3)");
    expect(view.root).toMatchObject({ id: "s9", axis: "col", ratio: 0.65 });
    expect(view.panes.p3).toEqual({ id: "p3", source: { kind: "flow" } });
    expect(view.activePaneId).toBe("p3");
    expect(view.maximizedPaneId).toBeNull();
    expect(result.effects).toEqual([{ kind: "sync_url", view }]);

    const left = run(opened, {
      kind: "split_root",
      side: "left",
      newSource: card("x"),
      newPaneId: "p3",
      splitId: "s9",
      ratio: 0.95,
    });
    expect(shape(viewOf(left.state).root)).toBe("r(p3,r(p0,c(p1,p2)))");
    expect(viewOf(left.state).root).toMatchObject({ ratio: 0.8 });
  });

  it("refuses a pane past the ceiling, or with no Stage open", () => {
    let state = run(INITIAL_STAGE_STATE, openSingle("a", "p0")).state;
    for (let index = 1; index < 8; index += 1) {
      state = run(state, {
        kind: "split_root",
        side: "right",
        newSource: card(`c${index}`),
        newPaneId: `p${index}`,
        splitId: `s${index}`,
      }).state;
    }
    expect(listLeafPaneIds(viewOf(state).root)).toHaveLength(8);
    const refused = run(state, {
      kind: "split_root",
      side: "bottom",
      newSource: { kind: "flow" },
      newPaneId: "p8",
      splitId: "s8",
    });
    expect(refused.state).toBe(state);
    expect(refused.effects).toEqual([]);
    expect(
      run(INITIAL_STAGE_STATE, {
        kind: "split_root",
        side: "bottom",
        newSource: { kind: "flow" },
        newPaneId: "p0",
        splitId: "s0",
      }).state,
    ).toBe(INITIAL_STAGE_STATE);
  });
});

it("patches a live binding and keeps results only after its last map closes or is pruned", () => {
  const opened = run(INITIAL_STAGE_STATE, {
    kind: "open_pair",
    first: card("map"),
    second: { kind: "live-tool", nodeId: "lookup" },
    paneIds: ["map-1", "tool"],
    splitId: "s",
    viewId: "v",
  }).state;
  const patch = {
    graphId: "atlas",
    nodeId: null,
    targetMapPaneIds: ["map-1"],
    paused: true,
    queryNameColumn: "name",
    queryLonColumn: "x",
    queryLatColumn: "y",
    outputPort: "matches",
  };
  const changed = run(opened, {
    kind: "patch_live_tool_source",
    paneId: "tool",
    patch,
  }).state;
  expect(viewOf(changed).panes.tool?.source).toEqual({
    kind: "live-tool",
    ...patch,
  });
  const prune = {
    kind: "prune_missing",
    singleOutputs: new Set<string>(),
    knownNodeIds: new Set<string>(),
    knownCardIds: new Set<string>(),
  } as const;
  for (const action of [
    { kind: "close_pane", paneId: "map-1" } as const,
    prune,
    {
      ...prune,
      projectGraphs: [{ id: "atlas", name: "Atlas atlas", color: "#475569" }],
    },
  ]) {
    expect(viewOf(run(changed, action).state).panes.tool?.source).toEqual({
      kind: "live-tool",
      ...patch,
      targetMapPaneIds: [],
    });
  }
  expect(run(changed, { ...prune, projectGraphs: [] }).state.view).toBeNull();
  const valid = (nodeId: string) =>
    isSourceValid(
      { kind: "live-tool", graphId: "atlas", nodeId },
      new Set(["lookup"]),
      new Set(),
      [{ id: "atlas", name: "Atlas atlas", color: "#475569" }],
    );
  expect(valid("lookup")).toBe(true);
  expect(valid("deleted")).toBe(false);
});

it("retains lookup columns across map and mode changes until the tool changes", () => {
  const opened = run(INITIAL_STAGE_STATE, {
    kind: "open_single",
    source: { kind: "live-tool", nodeId: "geonames" },
    paneId: "tool",
    viewId: "v",
  }).state;
  const configured = run(opened, {
    kind: "set_pane_columns",
    paneId: "tool",
    visibleColumns: ["label", "lon"],
  }).state;
  const changed = run(configured, {
    kind: "patch_live_tool_source",
    paneId: "tool",
    patch: { targetMapPaneIds: [], paused: true },
  }).state;
  expect(viewOf(changed).panes.tool?.visibleColumns).toEqual(["label", "lon"]);
  const other = run(changed, {
    kind: "patch_live_tool_source",
    paneId: "tool",
    patch: { nodeId: "sgkp" },
  }).state;
  expect(viewOf(other).panes.tool?.visibleColumns).toBeUndefined();
});

/** A state with a sequence-review view open, like `openSequenceReview` builds. */
function reviewState(
  coordinator: {
    readonly itemIndex?: number;
    readonly compare?: string | null;
    readonly history?: string | null;
  } = {},
): StageState {
  return run(INITIAL_STAGE_STATE, {
    kind: "open_pair",
    first: { kind: "review-slot", role: "source" },
    second: { kind: "review-slot", role: "output" },
    paneIds: ["src", "out"],
    splitId: "s0",
    viewId: "review",
    coordinator: {
      kind: "sequence-review",
      nodeId: "n",
      port: "text",
      itemIndex: coordinator.itemIndex ?? 0,
      compare: coordinator.compare ?? null,
      history: coordinator.history ?? null,
    },
  }).state;
}

describe("set_review_index", () => {
  it("pages a sequence review forward and syncs the URL each time", () => {
    const state = reviewState();
    const first = run(state, { kind: "set_review_index", index: 2 });
    expect(viewOf(first.state).coordinator).toMatchObject({
      kind: "sequence-review",
      itemIndex: 2,
    });
    expect(first.effects).toEqual([
      { kind: "sync_url", view: viewOf(first.state) },
    ]);

    const second = run(first.state, { kind: "set_review_index", index: 5 });
    expect(viewOf(second.state).coordinator).toMatchObject({ itemIndex: 5 });
    expect(second.effects).toEqual([
      { kind: "sync_url", view: viewOf(second.state) },
    ]);
  });

  it("clamps a negative, fractional, NaN, or infinite index", () => {
    const state = reviewState({ itemIndex: 3 });
    for (const [index, expected] of [
      [-4, 0],
      [2.7, 2],
      [Number.NaN, 0],
      [Number.POSITIVE_INFINITY, 0],
      [Number.NEGATIVE_INFINITY, 0],
    ] as const) {
      const moved = run(state, { kind: "set_review_index", index });
      expect(viewOf(moved.state).coordinator).toMatchObject({
        itemIndex: expected,
      });
    }
  });

  it("no-ops when the index is unchanged", () => {
    const state = reviewState({ itemIndex: 2 });
    const same = run(state, { kind: "set_review_index", index: 2 });
    expect(same.state).toBe(state);
    expect(same.effects).toEqual([]);
  });

  it("no-ops when the coordinator is not a sequence review", () => {
    const plain = run(INITIAL_STAGE_STATE, openSingle()).state;
    const noCoordinator = run(plain, { kind: "set_review_index", index: 4 });
    expect(noCoordinator.state).toBe(plain);
    expect(noCoordinator.effects).toEqual([]);

    const queued = run(plain, {
      kind: "set_coordinator",
      coordinator: { kind: "decision-queue", nodeId: "n" },
    }).state;
    const other = run(queued, { kind: "set_review_index", index: 4 });
    expect(other.state).toBe(queued);
    expect(other.effects).toEqual([]);

    const closed = run(plain, { kind: "close_stage" }).state;
    const none = run(closed, { kind: "set_review_index", index: 4 });
    expect(none.state).toBe(closed);
    expect(none.effects).toEqual([]);
  });
});

describe("set_review_compare", () => {
  it("sets compare, clears history, and syncs the URL", () => {
    const state = reviewState({ history: "h1" });
    const set = run(state, {
      kind: "set_review_compare",
      compare: "previous",
    });
    expect(viewOf(set.state).coordinator).toMatchObject({
      compare: "previous",
      history: null,
    });
    expect(set.effects).toEqual([
      { kind: "sync_url", view: viewOf(set.state) },
    ]);
  });

  it("clears compare back to null", () => {
    const state = reviewState({ compare: "previous" });
    const cleared = run(state, { kind: "set_review_compare", compare: null });
    expect(viewOf(cleared.state).coordinator).toMatchObject({
      compare: null,
      history: null,
    });
    expect(cleared.effects).toEqual([
      { kind: "sync_url", view: viewOf(cleared.state) },
    ]);
  });

  it("no-ops when compare and history already match", () => {
    const state = reviewState();
    const same = run(state, { kind: "set_review_compare", compare: null });
    expect(same.state).toBe(state);
    expect(same.effects).toEqual([]);
  });

  it("no-ops when the coordinator is not a sequence review", () => {
    const plain = run(INITIAL_STAGE_STATE, openSingle()).state;
    const noCoordinator = run(plain, {
      kind: "set_review_compare",
      compare: "previous",
    });
    expect(noCoordinator.state).toBe(plain);
    expect(noCoordinator.effects).toEqual([]);

    const queued = run(plain, {
      kind: "set_coordinator",
      coordinator: { kind: "decision-queue", nodeId: "n" },
    }).state;
    const other = run(queued, {
      kind: "set_review_compare",
      compare: "previous",
    });
    expect(other.state).toBe(queued);
    expect(other.effects).toEqual([]);
  });
});

describe("dismiss_stage", () => {
  it("clears the open view and the remembered one, and dismisses the URL", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const closed = run(opened, { kind: "close_stage" }).state;
    expect(closed.lastView).not.toBeNull();
    const dismissed = run(closed, { kind: "dismiss_stage" });
    expect(dismissed.state).toEqual({ view: null, lastView: null });
    expect(dismissed.effects).toEqual([{ kind: "dismiss_url" }]);
  });

  it("clears an open view without remembering it", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const dismissed = run(opened, { kind: "dismiss_stage" });
    expect(dismissed.state).toEqual({ view: null, lastView: null });
    expect(dismissed.effects).toEqual([{ kind: "dismiss_url" }]);
  });

  it("emits dismiss_url even when nothing is open, and keeps the state", () => {
    const dismissed = run(INITIAL_STAGE_STATE, { kind: "dismiss_stage" });
    expect(dismissed.state).toBe(INITIAL_STAGE_STATE);
    expect(dismissed.effects).toEqual([{ kind: "dismiss_url" }]);
  });

  it("prevents reopen_last after a dismiss", () => {
    const opened = run(INITIAL_STAGE_STATE, openSingle()).state;
    const dismissed = run(opened, { kind: "dismiss_stage" }).state;
    const reopened = run(dismissed, { kind: "reopen_last" });
    expect(reopened.state).toBe(dismissed);
    expect(reopened.state.view).toBeNull();
    expect(reopened.effects).toEqual([]);
  });
});

it("takes a changed result column for a changed live binding", () => {
  const opened = run(INITIAL_STAGE_STATE, {
    kind: "open_pair",
    first: card("map"),
    second: { kind: "live-tool", nodeId: "lookup" },
    paneIds: ["map-1", "tool"],
    splitId: "s",
    viewId: "v",
  }).state;
  for (const column of [
    "outputIdColumn",
    "outputLabelColumn",
    "outputLonColumn",
    "outputLatColumn",
  ]) {
    const action = {
      kind: "patch_live_tool_source",
      paneId: "tool",
      patch: { [column]: "haslo" },
    } as const;
    const changed = run(opened, action).state;
    expect(viewOf(changed).panes.tool?.source).toMatchObject({
      [column]: "haslo",
    });
    expect(run(changed, action).state).toBe(changed);
  }
});

it("opens a saved area review as a single pane without mutating the saved view", () => {
  const saved = run(INITIAL_STAGE_STATE, {
    kind: "open_pair",
    first: { kind: "review-slot", role: "source" },
    second: { kind: "review-slot", role: "output" },
    paneIds: ["a", "b"],
    splitId: "split",
    viewId: "view",
    coordinator: {
      kind: "sequence-review",
      nodeId: "area",
      port: "window",
      itemIndex: 0,
      compare: null,
      history: null,
    },
  }).state;

  const result = run(saved, {
    kind: "prune_missing",
    knownNodeIds: new Set(["area"]),
    knownCardIds: new Set(),
    singleOutputs: new Set(["area:window"]),
  });

  expect(viewOf(saved).coordinator?.kind).toBe("sequence-review");
  expect(
    Object.values(viewOf(result.state).panes).map((p) => p.source),
  ).toEqual([{ kind: "output", nodeId: "area", port: "window" }]);
  expect(result.state.lastView).toBeNull();
});
