import { describe, expect, it } from "vitest";

import {
  runButtonModel,
  runProgress,
  workingItems,
  type RunButtonInput,
} from "./run-button-model";

const steps = [
  { id: "a", title: "Text input", isEngine: false },
  { id: "b", title: "Summary", isEngine: false },
  { id: "c", title: "Read document", isEngine: false },
  { id: "e", title: "Mistral OCR", isEngine: true },
];

function input(overrides: Partial<RunButtonInput> = {}): RunButtonInput {
  return {
    steps,
    states: {
      a: { state: "stale", lastResultFingerprint: null },
      b: { state: "stale", lastResultFingerprint: "r" },
      c: { state: "failed", lastResultFingerprint: "r" },
      e: { state: "stale", lastResultFingerprint: null },
    },
    preflight: { ready: ["a", "b", "c"], blocked: [] },
    ownRun: null,
    others: null,
    canStart: true,
    draft: false,
    saving: false,
    ...overrides,
  };
}

describe("runButtonModel", () => {
  it("counts stale and failed steps, never engines", () => {
    const model = runButtonModel(input());
    expect(model).toMatchObject({
      kind: "run",
      count: 3,
      label: "Run 3 steps",
      shortLabel: "Run 3",
      ariaLabel: "Run 3 steps",
      tone: "primary",
      enabled: true,
    });
    expect(model.ariaLabel).toMatch(/^Run \d+ steps?$/);
  });

  it("reads Up to date with nothing out of date", () => {
    const model = runButtonModel(
      input({
        states: { a: { state: "fresh", lastResultFingerprint: "r" } },
      }),
    );
    expect(model).toMatchObject({
      kind: "upToDate",
      label: "Up to date",
      tone: "secondary",
    });
  });

  it("keeps the label and carries the blockers for the amber dot", () => {
    const block = {
      nodeId: "c",
      kind: "missing_engine" as const,
      sentence: "Read document needs an engine.",
      fix: "step.pickEngine" as const,
    };
    const model = runButtonModel(
      input({ preflight: { ready: ["a", "b"], blocked: [block] } }),
    );
    expect(model.label).toBe("Run 3 steps");
    expect(model.blocked).toEqual([block]);
  });

  it("turns into Stop with progress while your Run is active", () => {
    const model = runButtonModel(
      input({
        ownRun: {
          runId: "run-1",
          progress: { done: 1, failed: 0, total: 3, items: null },
          stopping: false,
        },
      }),
    );
    expect(model).toMatchObject({
      kind: "stop",
      runId: "run-1",
      label: "Stop · 1 of 3 steps",
      shortLabel: "1/3",
      tone: "stop",
    });
  });

  it("names the one mapped step and its items while it works", () => {
    const model = runButtonModel(
      input({
        ownRun: {
          runId: "run-1",
          progress: {
            done: 0,
            failed: 0,
            total: 1,
            items: { step: "Read document", done: 57, total: 200 },
          },
          stopping: false,
        },
      }),
    );
    expect(model).toMatchObject({
      label: "Stop · Read document 57 of 200",
      shortLabel: "57/200",
    });
  });

  it("offers Retry failed pages only for a step whose pages failed", () => {
    expect(runButtonModel(input()).retryFailed).toEqual([]);
    const states = {
      ...input().states,
      c: {
        state: "failed" as const,
        lastResultFingerprint: "r",
        errorCode: "items_failed",
      },
    };
    expect(runButtonModel(input({ states })).retryFailed).toEqual(["c"]);
    expect(
      runButtonModel(input({ states, canStart: false })).retryFailed,
    ).toEqual([]);
  });

  it("is hidden for a viewer and disabled while saving or an empty draft", () => {
    expect(runButtonModel(input({ canStart: false })).kind).toBe("hidden");
    expect(runButtonModel(input({ saving: true }))).toMatchObject({
      kind: "disabled",
      enabled: false,
      reasonKey: "run.disabled.saving",
    });
    expect(
      runButtonModel(input({ draft: true, steps: [], saving: true })),
    ).toMatchObject({ kind: "disabled", reasonKey: "run.disabled.draft" });
  });

  it("names someone else's Run", () => {
    expect(
      runButtonModel(input({ others: { starter: "Anna", steps: 3, count: 1 } }))
        .othersLabel,
    ).toBe("Anna is running 3 steps");
  });
});

describe("runProgress", () => {
  it("counts the snapshot's up-to-date and failed steps", () => {
    expect(
      runProgress(["a", "b", "c"], {
        a: { state: "fresh", lastResultFingerprint: "r" },
        b: { state: "failed", lastResultFingerprint: "r" },
        c: { state: "running", lastResultFingerprint: null },
      }),
    ).toEqual({ done: 1, failed: 1, total: 3, items: null });
  });
});

describe("workingItems", () => {
  const counts: Record<string, { done: number; total: number }> = {
    b: { done: 4, total: 10 },
    c: { done: 57, total: 200 },
  };
  const itemsOf = (id: string) => counts[id] ?? null;

  it("names the one working step that counts items", () => {
    expect(
      workingItems(
        steps,
        {
          a: { state: "running", lastResultFingerprint: null },
          c: { state: "running", lastResultFingerprint: null },
        },
        ["a", "c"],
        itemsOf,
      ),
    ).toEqual({ step: "Read document", done: 57, total: 200 });
  });

  it("counts steps again when two mapped steps work at once", () => {
    expect(
      workingItems(
        steps,
        {
          b: { state: "running", lastResultFingerprint: null },
          c: { state: "running", lastResultFingerprint: null },
        },
        [],
        itemsOf,
      ),
    ).toBeNull();
  });

  it("ignores a count outside the Run's snapshot", () => {
    expect(
      workingItems(
        steps,
        { c: { state: "running", lastResultFingerprint: null } },
        ["a"],
        itemsOf,
      ),
    ).toBeNull();
  });
});
