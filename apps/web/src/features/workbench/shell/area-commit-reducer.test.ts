import { it, expect } from "vitest";
import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";
import {
  areaCommitReducer,
  type AreaCommitEnvironment,
} from "./area-commit-reducer";

const target = {
  projectId: "project",
  graphId: "main",
  nodeId: "area",
  config: { width: 42 },
  run: true,
};
const saving = { kind: "saving", id: "a", target } as const;
const env: AreaCommitEnvironment = {
  projectId: "project",
  graphId: "main",
  headRoomEpoch: "room",
  headSequence: 5,
  headConfig: { width: 42, page: 0, unrelated: true },
  hasPendingCommands: false,
  canStartRun: true,
  canRunSavedGraph: true,
  runBusy: false,
  nodeState: "stale",
  inputCurrent: true,
};
const settled = {
  kind: "settled",
  id: "a",
  result: {
    kind: "confirmed",
    roomEpoch: "room",
    graphId: "main",
    commandId: "cmd",
    sequence: 5,
    headSequence: 5,
  },
  env,
} as const;
const check = { kind: "check", id: "a", env } as const;

it("does not mistake an empty queue for a receipt", () => {
  const result = runEffectReducer(areaCommitReducer, saving, check);

  expect(result).toEqual({ state: saving, effects: [] });
});
it.each([
  { headSequence: 4, headConfig: null },
  { hasPendingCommands: true },
  { runBusy: true },
])("waits for %o and launches only once", (blocker) => {
  const waiting = runEffectReducer(areaCommitReducer, saving, {
    ...settled,
    env: { ...env, ...blocker },
  });

  expect(waiting.state.kind).toBe("waiting");
  expect(waiting.effects).toEqual([]);

  const result = runEffectSequence(areaCommitReducer, waiting.state, [
    check,
    { ...check, env: { ...env, runBusy: true } },
    check,
    check,
  ]);

  expect(result.effects).toEqual([{ kind: "run", id: "a", target }]);
  expect(result.state.kind).toBe("idle");
});
it.each([
  { projectId: "other" },
  { graphId: "other" },
  { headRoomEpoch: "other" },
  { headConfig: null },
  { headConfig: { width: 43 } },
  { inputCurrent: false },
])("drops a superseded save on %o", (change) => {
  const result = runEffectReducer(areaCommitReducer, saving, {
    ...settled,
    env: { ...env, ...change },
  });

  expect(result).toEqual({ state: { kind: "idle" }, effects: [] });
});
it.each([{ canStartRun: false }, { canRunSavedGraph: false }])(
  "explains a saved area without a run for %o",
  (change) => {
    const result = runEffectSequence(areaCommitReducer, saving, [
      { ...settled, env: { ...env, ...change } },
      check,
    ]);

    expect(result.effects).toEqual([
      { kind: "notice", notice: "savedWithoutRun" },
    ]);
    expect(result.state.kind).toBe("idle");
  },
);
it("only runs the latest save, ignoring late replies", () => {
  const last = { ...target, nodeId: "second" };
  const result = runEffectSequence(areaCommitReducer, saving, [
    { kind: "start", id: "b", target: last },
    settled,
    { kind: "rejected", id: "a", message: "late" },
    { ...settled, id: "b" },
  ]);

  expect(result.effects).toEqual([{ kind: "run", id: "b", target: last }]);
  expect(result.state.kind).toBe("launched");
});
it("reports a rejected save without a launch", () => {
  const result = runEffectSequence(areaCommitReducer, saving, [
    { kind: "rejected", id: "a", message: "offline" },
    check,
  ]);

  expect(result.effects).toEqual([{ kind: "error", message: "offline" }]);
  expect(result.state.kind).toBe("idle");
});
it.each(["fresh", "stale"] as const)(
  "checks the current head for a no-op on a %s node",
  (nodeState) => {
    const result = runEffectReducer(areaCommitReducer, saving, {
      ...settled,
      result: { kind: "noop" },
      env: { ...env, nodeState },
    });

    expect(result.effects).toHaveLength(nodeState === "fresh" ? 0 : 1);
  },
);
it("keeps local changes without launching", () => {
  const result = runEffectReducer(areaCommitReducer, saving, {
    ...settled,
    result: { kind: "local", graphId: "main" },
  });

  expect(result).toEqual({ state: { kind: "idle" }, effects: [] });
});
it("does not launch for a retained input", () => {
  const result = runEffectReducer(
    areaCommitReducer,
    { ...saving, target: { ...target, run: false } },
    settled,
  );

  expect(result).toEqual({ state: { kind: "idle" }, effects: [] });
});
it("clears the launch status when the instance starts", () => {
  const result = runEffectSequence(areaCommitReducer, saving, [
    settled,
    { ...check, env: { ...env, nodeState: "running", runBusy: true } },
  ]);

  expect(result.state.kind).toBe("idle");
});
