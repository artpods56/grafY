import { describe, expect, it } from "vitest";

import {
  assignLanes,
  clockLabel,
  pipePoints,
  placeSteps,
  timeTicks,
  type TimedStep,
} from "./run-swimlane-model";

function step(
  id: string,
  needs: string[],
  times: Partial<TimedStep> = {},
): TimedStep {
  return {
    id,
    title: id,
    needs,
    startedAt: null,
    endedAt: null,
    expectedMs: 1000,
    ...times,
  };
}

describe("placeSteps", () => {
  it("starts a waiting step after its slowest input", () => {
    const steps = [
      step("a", [], { startedAt: 0, expectedMs: 3000 }),
      step("b", [], { startedAt: 0, expectedMs: 5000 }),
      step("c", ["a", "b"]),
    ];

    const placed = placeSteps(steps, 1000, false);

    expect(placed[2]).toMatchObject({
      status: "waiting",
      start: 5000,
      end: 6000,
    });
  });

  it("grows a step that overruns its last time", () => {
    const placed = placeSteps([step("a", [], { startedAt: 0 })], 4000, false);

    expect(placed[0]).toMatchObject({ status: "running", end: 4000 });
  });

  it("draws nothing after a step of unknown length", () => {
    const steps = [
      step("a", [], { startedAt: 0, expectedMs: null }),
      step("b", ["a"]),
      step("c", ["b"]),
    ];

    const placed = placeSteps(steps, 2000, false);

    expect(placed.map(({ id }) => id)).toEqual(["a"]);
  });

  it("leaves out steps a stopped Run never reached", () => {
    const steps = [
      step("a", [], { startedAt: 0, endedAt: 900, failed: true }),
      step("b", ["a"]),
    ];

    const placed = placeSteps(steps, 900, true);

    expect(placed.map(({ id, status }) => [id, status])).toEqual([
      ["a", "failed"],
    ]);
  });
});

it("shares a lane only between steps that depend on each other", () => {
  const lanes = assignLanes([
    step("load", []),
    step("read", ["load"]),
    step("labels", ["load"]),
    step("legend", ["labels"]),
    step("match", ["read", "legend"]),
  ]);

  expect(Object.fromEntries(lanes)).toEqual({
    load: 0,
    read: 0,
    labels: 1,
    legend: 1,
    match: 0,
  });
});

it("spaces time marks by the scale", () => {
  expect(timeTicks(0.015, 12_000)).toEqual([0, 5000, 10_000]);
  expect(clockLabel(65_000)).toBe("1:05");
});

it("turns a pipe in the gap before its target", () => {
  const from = { x: 90, y: 20 };

  expect(pipePoints(from, { x: 120, y: 20 }, 110, 10)).toHaveLength(2);
  expect(pipePoints(from, { x: 120, y: 60 }, 110, 10)).toEqual([
    from,
    { x: 105, y: 20 },
    { x: 105, y: 60 },
    { x: 120, y: 60 },
  ]);
});

it("does not forecast a skipped or cached step that never started", () => {
  const steps = [step("a", [], { endedAt: 150 })];

  const placed = placeSteps(steps, 200, false);

  expect(placed).toEqual([]);
});

it("marks milliseconds for short Runs", () => {
  const ticks = timeTicks(2, 120);

  expect(ticks).toEqual([0, 50, 100]);
});

it("avoids duplicate second labels in a zoomed live chart", () => {
  const labels = timeTicks(0.14, 3000, 56, 1).map(clockLabel);

  expect(labels).toEqual(["0:00", "0:01", "0:02", "0:03"]);
  expect(clockLabel(3665000)).toBe("1:01:05");
});
