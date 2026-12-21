// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, render } from "../dialogs/test-render";
import { runButtonModel, type RunButtonInput } from "../run/run-button-model";
import { runFreshness } from "../run/run-freshness-model";
import { StageFreshnessBar } from "./StageFreshnessBar";

afterEach(cleanup);

const staleInput: RunButtonInput = {
  steps: [
    { id: "a", title: "Text input", isEngine: false },
    { id: "b", title: "Extract places", isEngine: false },
  ],
  states: {
    a: { state: "stale", lastResultFingerprint: "r" },
    b: { state: "stale", lastResultFingerprint: "r" },
  },
  preflight: { ready: ["a", "b"], blocked: [] },
  ownRun: null,
  others: null,
  canStart: true,
  draft: false,
  saving: false,
};

describe("StageFreshnessBar", () => {
  it("shows what is out of date with a local Update button inside Stage", () => {
    const onUpdate = vi.fn();
    const runModel = runButtonModel(staleInput);
    const freshness = runFreshness({
      run: runModel,
      steps: staleInput.steps,
      states: staleInput.states,
      expensive: new Set(["b"]),
      panes: [{ nodeId: "b", title: "Map" }],
      saved: new Map(),
    });
    render(
      <StageFreshnessBar
        runModel={runModel}
        freshness={freshness}
        onUpdate={onUpdate}
      />,
    );
    const bar = document.querySelector('[data-stage-freshness="stale"]');
    expect(bar?.textContent).toContain("Map and 1 other output out of date");
    const update = document.querySelector<HTMLButtonElement>(
      "button[data-run-update]",
    );
    expect(update?.textContent).toBe("Update");
    click(update!);
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it("keeps Update available for stale steps beside a working step", () => {
    const onUpdate = vi.fn();
    const states = {
      ...staleInput.states,
      a: { state: "running" as const, lastResultFingerprint: null },
    };
    const runModel = runButtonModel({
      ...staleInput,
      states,
      others: { count: 1 },
    });
    const freshness = runFreshness({
      run: runModel,
      steps: staleInput.steps,
      states,
      expensive: new Set(),
      panes: [],
      saved: new Map(),
    });
    render(
      <StageFreshnessBar
        runModel={runModel}
        freshness={freshness}
        onUpdate={onUpdate}
      />,
    );

    click(document.querySelector<HTMLButtonElement>("[data-run-update]")!);

    expect(freshness.steps.map((step) => step.id)).toEqual(["b"]);
    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it("stays silent when everything is up to date", () => {
    const freshModel = runButtonModel({
      ...staleInput,
      states: {
        a: { state: "fresh", lastResultFingerprint: "r" },
        b: { state: "fresh", lastResultFingerprint: "r" },
      },
    });
    const fresh = runFreshness({
      run: freshModel,
      steps: staleInput.steps,
      states: {
        a: { state: "fresh", lastResultFingerprint: "r" },
        b: { state: "fresh", lastResultFingerprint: "r" },
      },
      expensive: new Set(),
      panes: [],
      saved: new Map(),
    });
    render(
      <StageFreshnessBar
        runModel={freshModel}
        freshness={fresh}
        onUpdate={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-stage-freshness]")).toBeNull();
  });
});
