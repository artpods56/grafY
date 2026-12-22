import { describe, expect, it } from "vitest";

import {
  initialOperatorEditorState,
  nextOperatorLodMode,
  OPERATOR_LOD_BATCH_SIZE,
  operatorEditorReducer,
  planOperatorLodBatch,
  stepOperatorLodRestore,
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
    [null, 0.319, "summary"],
    [null, 0.32, "full"],
    ["full", 0.319, "summary"],
    ["full", 0.32, "full"],
    ["summary", 0.32, "summary"],
    ["summary", 0.419, "summary"],
    ["summary", 0.42, "full"],
  ] as const)("from %s at zoom %s chooses %s", (current, zoom, expected) => {
    const mode = nextOperatorLodMode(current, zoom);

    expect(mode).toBe(expected);
  });
});

describe("stepOperatorLodRestore", () => {
  it("counts only new mounts against the frame budget", () => {
    const eligible = ["a", "b", "c", "d", "e", "f", "g"];
    const restored = new Set(["b"]);

    const first = stepOperatorLodRestore(
      eligible,
      restored,
      OPERATOR_LOD_BATCH_SIZE,
    );

    expect(first.nextRestoredIds).toEqual(new Set(["b", "a", "c", "d", "e"]));
    expect(first.remainingCount).toBe(2);
    expect(restored).toEqual(new Set(["b"]));

    const last = stepOperatorLodRestore(
      eligible,
      first.nextRestoredIds,
      OPERATOR_LOD_BATCH_SIZE,
    );

    expect(last.nextRestoredIds).toEqual(new Set(eligible));
    expect(last.remainingCount).toBe(0);
  });

  it("reuses the set when there is no work", () => {
    const restored = new Set(["a"]);

    const step = stepOperatorLodRestore(["a"], restored, 1);

    expect(step.nextRestoredIds).toBe(restored);
    expect(step.remainingCount).toBe(0);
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
const cards = [
  nearby,
  distant,
  active,
  visible,
  { ...nearby, id: "near2" },
  { ...visible, id: "visible2" },
  { ...nearby, id: "near3" },
];

describe("planOperatorLodBatch", () => {
  it("clears the queue in overview, leaving only immediate forms full", () => {
    const restoredIds = new Set(["visible", "near"]);

    const plan = planOperatorLodBatch({
      mode: "summary",
      viewMeasured: true,
      cards,
      restoredIds,
    });

    expect(plan.configModeFor("active")).toBe("full");
    expect(plan.configModeFor("visible")).toBe("summary");
    expect(plan.restoredIds.size).toBe(0);
    expect(plan.remainingCount).toBe(0);
  });

  it("keeps the empty set across overview pans", () => {
    const restoredIds = new Set<string>();

    const plan = planOperatorLodBatch({
      mode: "summary",
      viewMeasured: false,
      cards,
      restoredIds,
    });

    expect(plan.restoredIds).toBe(restoredIds);
    expect(plan.configModeFor("visible")).toBe("summary");
  });

  it("prioritizes visible forms and forgets distant and removed cards", () => {
    const restoredIds = new Set(["near", "far", "removed"]);

    const plan = planOperatorLodBatch({
      mode: "full",
      viewMeasured: true,
      cards,
      restoredIds,
    });

    expect(plan.restoredIds).toEqual(new Set(["near"]));
    expect(plan.configModeFor("far")).toBe("summary");
    expect(plan.configModeFor("active")).toBe("full");
    expect(plan.configModeFor("near")).toBe("full");
    expect(plan.configModeFor("visible")).toBe("summary");
    expect(plan.remainingCount).toBe(4);

    const step = stepOperatorLodRestore(
      plan.eligibleOrderedIds,
      plan.restoredIds,
      2,
    );

    expect(step.nextRestoredIds).toEqual(
      new Set(["near", "visible", "visible2"]),
    );
  });

  it("retains a newly selected nearby form without spending a frame slot", () => {
    const selected = cards.map((card) =>
      card.id === "near" ? { ...card, immediate: true } : card,
    );
    const restoredIds = new Set<string>();

    const plan = planOperatorLodBatch({
      mode: "full",
      viewMeasured: true,
      cards: selected,
      restoredIds,
    });

    expect(plan.configModeFor("near")).toBe("full");
    expect(plan.remainingCount).toBe(4);

    const next = planOperatorLodBatch({
      mode: "full",
      viewMeasured: true,
      cards,
      restoredIds: plan.restoredIds,
    });

    expect(next.restoredIds).toBe(plan.restoredIds);
    expect(next.configModeFor("near")).toBe("full");
  });

  it("shows all forms before measurement without filling the restore queue", () => {
    const restoredIds = new Set<string>();

    const plan = planOperatorLodBatch({
      mode: "full",
      viewMeasured: false,
      cards,
      restoredIds,
    });

    expect(cards.every(({ id }) => plan.configModeFor(id) === "full")).toBe(
      true,
    );
    expect(plan.restoredIds).toBe(restoredIds);
    expect(plan.remainingCount).toBe(0);
  });
});
