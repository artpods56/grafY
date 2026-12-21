// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { button, cleanup, click, render } from "../dialogs/test-render";
import { RunStrip } from "./RunStrip";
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

  it("keeps the line in steps while the strip names mapped items", () => {
    const model = runButtonModel({
      ...base,
      ownRun: {
        runId: "mapped",
        stopping: false,
        progress: {
          done: 3,
          failed: 0,
          total: 4,
          items: { step: "Read", done: 1, total: 100 },
        },
      },
    });

    render(
      <RunStrip
        model={model}
        workingStep={null}
        onStop={vi.fn()}
        onShowRuns={vi.fn()}
      />,
    );

    const line = document.querySelector('[role="progressbar"]');
    expect(line?.getAttribute("aria-valuenow")).toBe("3");
    expect(line?.getAttribute("aria-valuemax")).toBe("4");
    expect(line?.getAttribute("aria-valuetext")).toBe("3 of 4 steps");
    expect(document.body.textContent).toContain("Read · 1 of 100");
  });

  it("renders a transient progress pill with Stop only while running", () => {
    const onStop = vi.fn();
    render(
      <ActiveRunPill
        model={runButtonModel({
          ...base,
          ownRun: {
            runId: "run-1",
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
    expect(onStop).toHaveBeenCalledExactlyOnceWith("run-1");
  });

  it.each([ActiveRunPill, RunStrip])(
    "routes compact Stop and the other Runs link independently",
    (Component) => {
      const onStop = vi.fn();
      const onShowRuns = vi.fn();
      const model = runButtonModel({
        ...base,
        ownRun: {
          runId: "r2",
          targetName: "Invoices",
          stopping: false,
          progress: { done: 0, failed: 0, total: 2, items: null },
        },
        others: { count: 1 },
      });
      render(
        <Component
          model={model}
          compact
          workingStep={null}
          onStop={onStop}
          onShowRuns={onShowRuns}
        />,
      );

      const stop = button("Stop");
      const others = button("+1");
      click(others);
      click(stop);

      expect(stop.getAttribute("aria-label")).toBe(
        "Stop your run for Invoices",
      );
      expect(others.getAttribute("aria-label")).toBe("1 other run");
      expect(onShowRuns).toHaveBeenCalledOnce();
      expect(onStop).toHaveBeenCalledExactlyOnceWith("r2");
    },
  );

  it("shows another member's active run link and opens Runs", () => {
    const onShowRuns = vi.fn();
    render(
      <ActiveRunPill
        model={runButtonModel({
          ...base,
          others: { starter: "Anna", steps: 2, count: 1 },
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
