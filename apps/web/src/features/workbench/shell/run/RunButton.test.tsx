// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { testContext } from "../commands/command-test-context";
import { spyCommands } from "../compact/compact-test-commands";
import { button, cleanup, click, render } from "../dialogs/test-render";
import { runButtonModel, type RunButtonInput } from "./run-button-model";
import { runFreshness, type FreshnessPane } from "./run-freshness-model";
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

function renderButton(
  input: RunButtonInput,
  compact = false,
  view: { panes: readonly FreshnessPane[] } | null = null,
) {
  const onRun = vi.fn();
  const onRunAll = vi.fn();
  const onStop = vi.fn();
  const { commands } = spyCommands(testContext());
  const model = runButtonModel(input);
  const freshness = view
    ? runFreshness({
        run: model,
        steps: input.steps,
        states: input.states,
        expensive: new Set(["b"]),
        panes: view.panes,
        saved: new Map(),
      })
    : null;
  render(
    <RunButton
      model={model}
      freshness={freshness}
      compact={compact}
      commands={commands}
      onRun={onRun}
      allRunModel={runButtonModel({ ...input, graph: null })}
      onRunAll={onRunAll}
      onStop={onStop}
      onShowStep={vi.fn()}
      onShowRuns={vi.fn()}
    />,
  );
  return { onRun, onStop, onRunAll };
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

  it("names the graph and keeps a distinct whole-canvas action in the menu", () => {
    const { onRun, onRunAll } = renderButton({
      ...base,
      graph: { title: "Invoices", targets: new Set(["a"]) },
    });
    const scoped = button("Run Invoices");
    expect(scoped.getAttribute("aria-label")).toBe("Run Invoices");
    expect(scoped.title).toBe("Run Invoices");
    click(scoped);
    expect(onRun).toHaveBeenCalledOnce();
    click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="More run options"]',
      )!,
    );
    const all = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("Run all out-of-date steps"));
    expect(all).toBeTruthy();
    click(all!);
    expect(onRunAll).toHaveBeenCalledOnce();
  });

  it("names the scoped run on compact screens and lets the user stop it directly", () => {
    const graph = { title: "Invoices", targets: new Set(["a"]) };
    renderButton({ ...base, graph }, true);
    expect(button("Run").getAttribute("aria-label")).toBe("Run Invoices");
    cleanup();
    const { onStop } = renderButton(
      {
        ...base,
        graph,
        ownRun: {
          runId: "run-1",
          progress: { done: 0, failed: 0, total: 1, items: null },
          stopping: false,
        },
      },
      true,
    );
    click(button("Stop"));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("warns when some steps can't run yet", () => {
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
        runId: "run-1",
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

  it("is absent for a viewer in a View too", () => {
    renderButton({ ...base, canStart: false }, false, { panes: [] });
    expect(document.querySelector("button")).toBeNull();
  });
});

describe("RunButton in a View", () => {
  const view: RunButtonInput = {
    ...base,
    steps: [
      { id: "a", title: "Text input", isEngine: false },
      { id: "b", title: "Extract places", isEngine: false },
    ],
    states: {
      a: { state: "stale", lastResultFingerprint: "r" },
      b: { state: "stale", lastResultFingerprint: "r" },
    },
  };

  it("names what is out of date and updates it at secondary weight", () => {
    renderButton(view);
    const canvasRun = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Run 2 steps"]',
    )?.className;
    cleanup();
    const { onRun } = renderButton(view, false, {
      panes: [{ nodeId: "b", title: "Map" }],
    });
    const status = document.querySelector('[data-run-freshness="stale"]');
    expect(status?.textContent).toBe("Map and 1 other output out of date");
    const update = document.querySelector<HTMLButtonElement>(
      "button[data-run-update]",
    );
    expect(update?.textContent).toContain("Update");
    expect(update?.getAttribute("aria-label")).toBe(
      "Update: run the graph's 2 out-of-date steps",
    );
    // No black Run in a View: the review's own action stays the one primary.
    expect(document.body.innerHTML).not.toMatch(/Run 2 steps/);
    expect(canvasRun).toBeTruthy();
    expect(update?.className).not.toBe(canvasRun);
    click(update as HTMLButtonElement);
    expect(onRun).toHaveBeenCalled();
  });

  it("lists the steps Update recomputes and marks the expensive one", () => {
    renderButton(view, false, { panes: [] });
    click(
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="More run options"]',
      ) as HTMLButtonElement,
    );
    const rows = [...document.querySelectorAll("[data-run-step]")];
    expect(rows.map((row) => row.getAttribute("data-run-step"))).toEqual([
      "a",
      "b",
    ]);
    expect(
      document.querySelector('[data-run-step="b"] [data-run-expensive]')
        ?.textContent,
    ).toBe("Calls an engine");
    expect(
      document.querySelector('[data-run-step="a"] [data-run-expensive]'),
    ).toBeNull();
    expect(document.body.textContent).toContain(
      "Run graph: all out-of-date steps",
    );
  });

  it("is quiet when everything is up to date", () => {
    renderButton(
      {
        ...view,
        states: { a: { state: "fresh", lastResultFingerprint: "r" } },
      },
      false,
      { panes: [] },
    );
    const fresh = document.querySelector('[data-run-freshness="fresh"]');
    expect(fresh?.textContent).toBe("Up to date");
    expect(document.querySelector("[data-run-update]")).toBeNull();
  });

  it("keeps the full status as the phone's accessible name", () => {
    renderButton(view, true, { panes: [] });
    const update = document.querySelector<HTMLButtonElement>(
      "button[data-run-update]",
    );
    expect(update?.getAttribute("aria-label")).toBe(
      "Text input and 1 other output out of date. Update: run the graph's 2 out-of-date steps",
    );
    expect(update?.textContent).toBe("Update");
  });
});

it.each([true, false])(
  "provides a focusable reason for a disabled run (compact %s)",
  (compact) => {
    renderButton({ ...base, saving: true }, compact);
    const reason = document.querySelector<HTMLElement>(
      '[role="group"][aria-label="Waiting to save…"]',
    )!;

    reason.focus();

    expect(document.activeElement).toBe(reason);
    expect(
      reason.querySelector("button")?.getAttribute("aria-description"),
    ).toBe("Waiting to save…");
  },
);
