// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { button, cleanup, click, render } from "../dialogs/test-render";
import { ActiveRunPill } from "./ActiveRunPill";
import { runButtonModel, type RunButtonInput } from "./run-button-model";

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

describe("ActiveRunPill", () => {
  it("renders nothing at rest when idle or up to date", () => {
    render(
      <ActiveRunPill
        model={runButtonModel(base)}
        onStop={vi.fn()}
        onShowRuns={vi.fn()}
      />,
    );
    expect(document.querySelector("[data-active-run]")).toBeNull();
    expect(document.body.textContent).toBe("");
  });

  it("renders a transient progress pill with Stop only while running", () => {
    const onStop = vi.fn();
    render(
      <ActiveRunPill
        model={runButtonModel({
          ...base,
          ownRun: {
            progress: { done: 1, failed: 0, total: 3, items: null },
            stopping: false,
          },
        })}
        onStop={onStop}
        onShowRuns={vi.fn()}
      />,
    );
    const pill = document.querySelector("[data-active-run]");
    expect(pill?.textContent).toContain("1 of 3 steps");
    click(button("Stop"));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("shows another member's active run link and opens Runs", () => {
    const onShowRuns = vi.fn();
    render(
      <ActiveRunPill
        model={runButtonModel({
          ...base,
          others: { name: "Anna", count: 2 },
        })}
        onStop={vi.fn()}
        onShowRuns={onShowRuns}
      />,
    );
    expect(document.querySelector("[data-active-run]")).toBeNull();
    click(button("Anna is running 2 steps"));
    expect(onShowRuns).toHaveBeenCalledOnce();
  });
});
