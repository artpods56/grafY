import { describe, expect, it } from "vitest";

import {
  initialOperatorEditorState,
  isSmallOperatorScene,
  nextOperatorLodMode,
  OPERATOR_LOD_BATCH_SIZE,
  OPERATOR_LOD_COLLAPSE_BATCH_SIZE,
  OPERATOR_LOD_SMALL_SCENE_LIMIT,
  operatorEditorReducer,
  planOperatorLodTarget,
  stepOperatorLodTransition,
  touchWarmCard,
  type OperatorLodCardInput,
} from "./operator-lod";

describe("operatorEditorReducer", () => {
  it("allows collapse only after the last pending field commits or unmounts", () => {
    const first = operatorEditorReducer(initialOperatorEditorState("full"), {
      type: "draft",
      id: "title",
      dirty: true,
    });
    const both = operatorEditorReducer(first, {
      type: "draft",
      id: "notes",
      dirty: true,
    });

    const pending = operatorEditorReducer(both, {
      type: "draft",
      id: "title",
      dirty: false,
    });
    const held = operatorEditorReducer(pending, { type: "collapse" });

    expect(held.phase).toBe("full");

    const committed = operatorEditorReducer(held, {
      type: "draft",
      id: "notes",
      dirty: false,
    });
    const released = operatorEditorReducer(committed, { type: "collapse" });

    expect(released.phase).toBe("summary");
  });
});

describe("nextOperatorLodMode", () => {
  it.each([
    [null, false, 0.719, "summary"],
    [null, false, 0.72, "full"],
    ["full", false, 0.719, "summary"],
    ["full", false, 0.72, "full"],
    ["summary", false, 0.779, "summary"],
    ["summary", false, 0.78, "full"],
    [null, true, 0.379, "summary"],
    [null, true, 0.38, "full"],
    ["summary", true, 0.459, "summary"],
    ["summary", true, 0.46, "full"],
  ] as const)(
    "from %s (small=%s) at zoom %s chooses %s",
    (current, smallScene, zoom, expected) => {
      const mode = nextOperatorLodMode(current, zoom, smallScene);

      expect(mode).toBe(expected);
    },
  );
});

describe("touchWarmCard", () => {
  it("moves revisited cards to the newest slot and evicts the oldest past the limit", () => {
    const initial = ["a", "b", "c"];

    const bumped = touchWarmCard(initial, "a", 3);
    const evicted = touchWarmCard(bumped, "d", 3);

    expect(bumped).toEqual(["b", "c", "a"]);
    expect(evicted).toEqual(["c", "a", "d"]);
  });
});

const visible: OperatorLodCardInput = {
  id: "visible",
  inViewport: true,
  nearViewport: true,
  immediate: false,
};
const nearby = { ...visible, id: "near", inViewport: false };
const distant = { ...nearby, id: "far", nearViewport: false };
const active = { ...distant, id: "active", immediate: true };
const largeCards: OperatorLodCardInput[] = [
  nearby,
  distant,
  active,
  visible,
  { ...nearby, id: "near2" },
  { ...visible, id: "visible2" },
  { ...visible, id: "visible3" },
  { ...visible, id: "visible4" },
];

describe("planOperatorLodTarget", () => {
  it("keeps large scenes in summary before measurement instead of mounting every card", () => {
    expect(isSmallOperatorScene(largeCards.length)).toBe(false);

    const plan = planOperatorLodTarget({
      mode: "full",
      passive: false,
      viewMeasured: false,
      cards: largeCards,
      warmedIds: [],
    });

    expect(plan.desiredOrderedIds).toEqual(["active"]);
    expect(plan.immediateIds).toEqual(new Set(["active"]));
  });

  it("mounts small scenes directly at reading zoom before and after measurement", () => {
    const small = largeCards.slice(0, OPERATOR_LOD_SMALL_SCENE_LIMIT);

    const unmeasured = planOperatorLodTarget({
      mode: "full",
      passive: false,
      viewMeasured: false,
      cards: small,
      warmedIds: [],
    });
    const measured = planOperatorLodTarget({
      mode: "full",
      passive: false,
      viewMeasured: true,
      cards: small,
      warmedIds: [],
    });

    expect(unmeasured.immediateIds.size).toBe(small.length);
    expect(measured.immediateIds.has("visible")).toBe(true);
    expect(measured.immediateIds.has("far")).toBe(false);
  });

  it("targets only visible cards at close-up zoom plus warmed and selected cards at reading zoom", () => {
    const plan = planOperatorLodTarget({
      mode: "full",
      passive: false,
      viewMeasured: true,
      cards: largeCards,
      warmedIds: ["near"],
    });

    expect(plan.immediateIds).toEqual(new Set(["active", "near"]));
    expect(plan.desiredOrderedIds).toEqual([
      "active",
      "near",
      "visible",
      "visible2",
      "visible3",
      "visible4",
    ]);
    expect(plan.desiredSet.has("near2")).toBe(false);
    expect(plan.desiredSet.has("far")).toBe(false);
  });

  it("drops immediate and warmed targets below reading zoom", () => {
    const plan = planOperatorLodTarget({
      mode: "summary",
      passive: true,
      viewMeasured: true,
      cards: largeCards,
      warmedIds: ["near"],
    });

    expect(plan.desiredOrderedIds).toEqual([]);
    expect(plan.immediateIds.size).toBe(0);
  });
});

describe("stepOperatorLodTransition", () => {
  it("budgets both additions and removals while applying immediate cards and deletions right away", () => {
    const activeIds = new Set([
      "a",
      "b",
      "c",
      "d",
      "e",
      "old1",
      "old2",
      "old3",
      "old4",
    ]);
    const currentIds = new Set(["old1", "old2", "old3", "old4", "deleted"]);
    const desiredOrderedIds = ["a", "b", "c", "d", "e"];
    const desiredSet = new Set(desiredOrderedIds);
    const immediateIds = new Set(["a"]);

    const first = stepOperatorLodTransition({
      currentIds,
      activeIds,
      immediateIds,
      desiredOrderedIds,
      desiredSet,
      addBudget: OPERATOR_LOD_BATCH_SIZE,
      removeBudget: OPERATOR_LOD_COLLAPSE_BATCH_SIZE,
    });

    expect(first.nextIds.has("deleted")).toBe(false);
    expect(first.nextIds.has("a")).toBe(true);
    expect(first.nextIds.has("b")).toBe(true);
    expect(first.nextIds.has("c")).toBe(true);
    expect(first.nextIds.has("d")).toBe(false);
    expect(
      ["old1", "old2", "old3", "old4"].filter((id) => first.nextIds.has(id)),
    ).toHaveLength(1);
    expect(first.remainingWork).toBe(3);

    const second = stepOperatorLodTransition({
      currentIds: first.nextIds,
      activeIds,
      immediateIds,
      desiredOrderedIds,
      desiredSet,
      addBudget: OPERATOR_LOD_BATCH_SIZE,
      removeBudget: OPERATOR_LOD_COLLAPSE_BATCH_SIZE,
    });

    expect(second.nextIds).toEqual(desiredSet);
    expect(second.remainingWork).toBe(0);
  });

  it("reuses the current set when there is no work", () => {
    const current = new Set(["a"]);

    const step = stepOperatorLodTransition({
      currentIds: current,
      activeIds: current,
      immediateIds: new Set(),
      desiredOrderedIds: ["a"],
      desiredSet: current,
      addBudget: 2,
      removeBudget: 3,
    });

    expect(step.nextIds).toBe(current);
    expect(step.changed).toEqual([]);
    expect(step.remainingWork).toBe(0);
  });
});
