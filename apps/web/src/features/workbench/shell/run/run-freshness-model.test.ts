import { describe, expect, it } from "vitest";

import {
  runButtonModel,
  type RunButtonInput,
  type RunInstanceFacts,
} from "./run-button-model";
import {
  freshnessLabel,
  isExpensiveStep,
  pruneSaved,
  recordSaved,
  runFreshness,
  staleReason,
  staleReasonText,
  type RunFreshnessInput,
  type SavedCause,
} from "./run-freshness-model";

const steps = [
  { id: "decide", title: "Review decisions", isEngine: false },
  { id: "features", title: "Features", isEngine: false },
  { id: "extract", title: "Extract places", isEngine: false },
  { id: "map", title: "Map layer", isEngine: false },
  { id: "engine", title: "Mistral", isEngine: true },
];

const stale = (fingerprint: string | null = "r"): RunInstanceFacts => ({
  state: "stale",
  lastResultFingerprint: fingerprint,
});
const fresh: RunInstanceFacts = { state: "fresh", lastResultFingerprint: "r" };

function runInput(
  states: Record<string, RunInstanceFacts>,
  overrides: Partial<RunButtonInput> = {},
): RunButtonInput {
  return {
    steps,
    states,
    preflight: { ready: [], blocked: [] },
    ownRun: null,
    others: null,
    canStart: true,
    draft: false,
    saving: false,
    ...overrides,
  };
}

function input(
  states: Record<string, RunInstanceFacts>,
  overrides: Partial<RunFreshnessInput> = {},
  run: Partial<RunButtonInput> = {},
): RunFreshnessInput {
  return {
    run: runButtonModel(runInput(states, run)),
    steps,
    states,
    expensive: new Set(["extract"]),
    panes: [],
    saved: new Map(),
    ...overrides,
  };
}

describe("isExpensiveStep", () => {
  it("is a step that needs an engine wired in", () => {
    expect(isExpensiveStep([{ kind: "service", required: true }])).toBe(true);
    expect(isExpensiveStep([{ kind: "service", required: false }])).toBe(false);
    expect(isExpensiveStep([{ kind: "artifact", required: true }])).toBe(false);
  });

  it("is a step that calls out over HTTP, with no engine to wire", () => {
    // `gis.geonames.lookup@1` takes artifacts; `gis.wfs.import` takes nothing.
    const artifactsOnly = [{ kind: "artifact", required: true }];
    expect(isExpensiveStep(artifactsOnly, { hasHttpEgress: true })).toBe(true);
    expect(isExpensiveStep([], { hasHttpEgress: true })).toBe(true);
    expect(isExpensiveStep(artifactsOnly, { hasHttpEgress: false })).toBe(
      false,
    );
    expect(isExpensiveStep([], {})).toBe(false);
  });

  it("still counts an engine when the step itself does not call out", () => {
    expect(
      isExpensiveStep([{ kind: "service", required: true }], {
        hasHttpEgress: false,
      }),
    ).toBe(true);
  });
});

describe("runFreshness", () => {
  it("reads Up to date with nothing out of date", () => {
    const model = runFreshness(input({ decide: fresh, map: fresh }));
    expect(model).toMatchObject({
      kind: "upToDate",
      label: "Up to date",
      steps: [],
    });
  });

  it("names the open pane that is out of date, then counts the others", () => {
    const model = runFreshness(
      input(
        { decide: fresh, features: stale(), extract: stale(), map: stale() },
        {
          panes: [
            { nodeId: "decide", title: "Review decisions" },
            { nodeId: "map", title: "Map" },
          ],
        },
      ),
    );
    expect(model.kind).toBe("run");
    expect(model.label).toBe("Map and 2 other outputs out of date");
    expect(model.actionLabel).toBe("Update");
    expect(model.actionAriaLabel).toBe(
      "Update: run the graph's 3 out-of-date steps",
    );
  });

  it("names the first step in canvas order when no pane shows one", () => {
    expect(runFreshness(input({ features: stale(), map: stale() })).label).toBe(
      "Features and 1 other output out of date",
    );
    expect(runFreshness(input({ map: stale() })).label).toBe(
      "Map layer out of date",
    );
  });

  it("lists what Update recomputes, marking the steps that call an engine", () => {
    const saved = new Map<string, SavedCause>([["extract", "decisions"]]);
    const model = runFreshness(
      input(
        {
          features: stale(),
          extract: stale(),
          map: { state: "failed", lastResultFingerprint: "r" },
          engine: stale(),
        },
        { saved },
      ),
    );
    expect(model.steps).toEqual([
      {
        id: "features",
        title: "Features",
        expensive: false,
        reason: "changed",
      },
      {
        id: "extract",
        title: "Extract places",
        expensive: true,
        reason: "decisions",
      },
      { id: "map", title: "Map layer", expensive: false, reason: "failed" },
    ]);
  });

  it("keeps Stop's progress words while your Run is active", () => {
    const model = runFreshness(
      input(
        { map: stale() },
        {},
        {
          ownRun: {
            runId: "run-1",
            progress: { done: 0, failed: 0, total: 1, items: null },
            stopping: false,
          },
        },
      ),
    );
    expect(model).toMatchObject({ kind: "stop", label: "Stop · 0 of 1 steps" });
  });

  it("names what waits while the Project saves, and keeps Run for an empty draft", () => {
    expect(
      runFreshness(input({ map: stale() }, {}, { saving: true })),
    ).toMatchObject({ kind: "disabled", label: "Map layer out of date" });
    expect(
      runFreshness(
        input({}, { steps: [] }, { steps: [], draft: true, saving: true }),
      ),
    ).toMatchObject({ kind: "disabled", label: "Run" });
  });
});

describe("staleReason", () => {
  it("says why a result is out of date", () => {
    expect(staleReason(fresh, "decisions")).toBeNull();
    expect(staleReason(stale(), "decisions")).toBe("decisions");
    expect(staleReason(stale(), "corrections")).toBe("corrections");
    expect(staleReason(stale(), undefined)).toBe("changed");
    expect(staleReason(stale(null), "decisions")).toBe("notRun");
    expect(
      staleReason({ state: "failed", lastResultFingerprint: "r" }, undefined),
    ).toBe("failed");
  });

  it("reads as a header sentence", () => {
    expect(staleReasonText("decisions")).toBe(
      "Out of date: from before your saved decisions",
    );
    expect(staleReasonText("failed")).toBeNull();
    expect(staleReasonText(null)).toBeNull();
  });
});

describe("saved causes", () => {
  it("records a save over the steps it touches", () => {
    const first = recordSaved(new Map(), ["a", "b"], "decisions");
    const second = recordSaved(first, ["b"], "corrections");
    expect([...second]).toEqual([
      ["a", "decisions"],
      ["b", "corrections"],
    ]);
    expect(recordSaved(second, [], "decisions")).toBe(second);
  });

  it("forgets a step once it is being recomputed", () => {
    const saved = new Map<string, SavedCause>([
      ["a", "decisions"],
      ["b", "decisions"],
    ]);
    expect(pruneSaved(saved, { a: stale(), b: fresh })).toBe(saved);
    expect([
      ...pruneSaved(saved, {
        a: { state: "running", lastResultFingerprint: "r" },
        b: stale(),
      }),
    ]).toEqual([["b", "decisions"]]);
  });
});

describe("freshnessLabel", () => {
  it("prefers the first stale pane in pane order", () => {
    expect(
      freshnessLabel(
        [
          { id: "a", title: "A", expensive: false, reason: "changed" },
          { id: "b", title: "B", expensive: false, reason: "changed" },
        ],
        [
          { nodeId: "x", title: "Other" },
          { nodeId: "b", title: "Table" },
          { nodeId: "a", title: "Map" },
        ],
      ),
    ).toBe("Table and 1 other output out of date");
  });
});

it("marks a networked lookup expensive even without a service port", () => {
  const spec = {
    operator_id: "gis.geonames.lookup@1",
    has_http_egress: true,
    inputs: [],
  };
  const id = spec.operator_id;
  const lookup = [{ id, title: "GeoNames", isEngine: false }];
  const expensive = new Set(
    isExpensiveStep(spec.inputs, { hasHttpEgress: spec.has_http_egress })
      ? [id]
      : [],
  );
  expect(
    runFreshness(
      input({ [id]: stale() }, { steps: lookup, expensive }, { steps: lookup }),
    ).steps,
  ).toMatchObject([{ id, expensive: true }]);
});
