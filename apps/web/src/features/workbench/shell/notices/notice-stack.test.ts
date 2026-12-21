import { describe, expect, it } from "vitest";
import { reduceNoticeStack } from "./notice-stack";

describe("notice stack", () => {
  it("gives a changed notice its new duration without restarting other visible notices", () => {
    const run = { id: "run", revision: "a:0", duration: 4000, visible: true };
    const undo = {
      id: "undo",
      revision: "b:0",
      duration: 10_000,
      visible: true,
    };
    const previous = reduceNoticeStack(new Map(), {
      now: 0,
      slots: [run, undo],
    });

    const next = reduceNoticeStack(previous, {
      now: 2000,
      slots: [{ ...run, duration: 8000, revision: "a:1" }, undo],
    });

    expect(next.get("run")).toMatchObject({
      state: "running",
      deadline: 10_000,
    });
    expect(next.get("undo")).toMatchObject({
      state: "running",
      deadline: 10_000,
    });
  });

  it("forgets a queued notice when its source withdraws it", () => {
    const slot = {
      id: "undo",
      revision: "b:0",
      duration: 10_000,
      visible: false,
    };
    const previous = reduceNoticeStack(new Map(), { now: 0, slots: [slot] });

    const next = reduceNoticeStack(previous, { now: 1000, slots: [] });

    expect(next.size).toBe(0);
  });
});
