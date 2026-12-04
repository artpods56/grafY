// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { testContext } from "../commands/command-test-context";
import { spyCommands } from "../compact/compact-test-commands";
import { cleanup, click, render } from "../dialogs/test-render";
import { runButtonModel, type RunButtonInput } from "./run-button-model";
import { RunButton } from "./RunButton";

afterEach(cleanup);

const base: RunButtonInput = {
  steps: [{ id: "a", title: "Text input", isEngine: false }],
  states: { a: { state: "stale", lastResultFingerprint: null } },
  preflight: { ready: ["a"], blocked: [] },
  ownRun: null,
  others: null,
  canStart: true,
  draft: false,
  saving: false,
};

function renderButton(input: RunButtonInput, compact = false) {
  const onRun = vi.fn();
  const onStop = vi.fn();
  const { commands } = spyCommands(testContext());
  render(
    <RunButton
      model={runButtonModel(input)}
      compact={compact}
      commands={commands}
      onRun={onRun}
      onStop={onStop}
      onShowStep={vi.fn()}
      onShowRuns={vi.fn()}
    />,
  );
  return { onRun, onStop };
}

describe("RunButton", () => {
  it("is named with the full label at every tier, and runs", () => {
    const { onRun } = renderButton(base);
    const button = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Run 1 step"]',
    );
    expect(button?.textContent).toContain("Run 1 step");
    click(button as HTMLButtonElement);
    expect(onRun).toHaveBeenCalled();
    expect(
      document.querySelector('button[aria-label="More run options"]'),
    ).not.toBeNull();
  });

  it("shows the short text on a phone with the full accessible name", () => {
    renderButton(base, true);
    const button = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Run 1 step"]',
    );
    expect(button?.textContent).toContain("Run 1");
    expect(button?.textContent).not.toContain("step");
  });

  it("draws the amber dot when some steps can't run yet", () => {
    renderButton({
      ...base,
      preflight: {
        ready: [],
        blocked: [
          {
            nodeId: "a",
            kind: "missing_engine",
            sentence: "Text input needs an engine.",
            fix: "step.pickEngine",
          },
        ],
      },
    });
    expect(document.querySelector("[data-run-blocked]")).not.toBeNull();
  });

  it("stops your Run", () => {
    const { onStop } = renderButton({
      ...base,
      ownRun: {
        progress: { done: 0, failed: 0, total: 1, items: null },
        stopping: false,
      },
    });
    const stop = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Stop · 0 of 1 steps"]',
    );
    click(stop as HTMLButtonElement);
    expect(onStop).toHaveBeenCalled();
  });

  it("is absent for a viewer", () => {
    renderButton({ ...base, canStart: false });
    expect(document.querySelector("button")).toBeNull();
  });
});
