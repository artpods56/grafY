// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { act } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RunDetail } from "@/lib/api/contract";
import type { Run } from "@/lib/api";

import { button, cleanup, click, render } from "../../dialogs/test-render";
import type { RunsPanelContext } from "../panel-module";
import { RunsPanel } from "./RunsPanel";

const api = vi.hoisted(() => ({
  getRun: vi.fn(async (): Promise<RunDetail> => ({ ...run(), steps: [] })),
  listRuns: vi.fn(),
  getInstanceHistory: vi.fn(),
}));
vi.mock("@/lib/api/runs", () => api);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: "run-1",
    workspace_id: "w",
    project_id: "p",
    scope_graph_id: "local",
    targets: [{ node_id: "read", call_path: [] }],
    status: "succeeded",
    started_by: null,
    started_by_user_id: "me",
    created_at: "2026-12-04T11:58:00Z",
    finished_at: "2026-12-04T11:58:12Z",
    error: null,
    error_code: null,
    error_detail: null,
    ...overrides,
  };
}

async function mount(
  runs: readonly Run[],
  overrides: Partial<RunsPanelContext> = {},
  graphId: string | null = "local",
) {
  const ctx: RunsPanelContext = {
    revision: 0,
    live: true,
    offline: false,
    currentUserId: "me",
    graphNames: { local: "Inbox", other: "Archive" },
    canStart: true,
    canCancel: false,
    ownRunIds: new Set(),
    cancellingRunIds: new Set(),
    onStop: vi.fn(),
    onRun: vi.fn(),
    onRunAgain: vi.fn(),
    onFailureAction: vi.fn(),
    ...overrides,
  };
  api.listRuns.mockResolvedValue({ runs });
  await act(async () =>
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <RunsPanel
          workspaceId="w"
          projectId="p"
          graphId={graphId}
          nodeTitles={{ read: "Read document", write: "Write table" }}
          registry={null}
          canSave
          refreshToken={0}
          runs={ctx}
        />
      </SWRConfig>,
    ),
  );
  return ctx;
}

function get(selector: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

describe("RunsPanel", () => {
  const read = {
    ordinal: 0,
    needs: [],
    node_id: "read",
    operator_id: "ocr",
    call_path: [],
    status: "succeeded",
    started_at: "2026-12-04T11:58:00Z",
    finished_at: "2026-12-04T11:58:08Z",
  } as const;
  const write = {
    ...read,
    ordinal: 1,
    needs: [0],
    node_id: "write",
    operator_id: "table",
    started_at: read.finished_at,
    finished_at: "2026-12-04T11:58:12Z",
  };
  const entry = {
    id: "saved",
    run_id: "run-1",
    current: true,
    outputs: {
      text: {
        artifact_type: "scalar.text",
        artifact_id: "sample",
        schema_version: 1,
      },
    },
    settings: { engines: [{ config: { model: "OCR Pro" } }] },
  };

  it("shows the recorded source and expands the complete list of names", async () => {
    const names = ["Kraków 1934.tif", "Tarnów 1935.tif", "Bochnia 1936.tif"];
    await mount([run({ source_names: names })]);

    const toggle = get("[data-run-toggle]");

    expect(toggle.textContent).toContain(names[0]);
    expect(toggle.textContent).toContain("+2");
    expect(toggle.textContent).not.toContain(names[1]);

    await act(async () => toggle.click());

    const list = get('ul[aria-label="Data used in this run"]');
    expect(Array.from(list.children, (item) => item.textContent)).toEqual(
      names,
    );

    await act(async () => toggle.click());

    expect(list.isConnected).toBe(false);
    expect(toggle.textContent).toContain(names[0]);
  });

  it.each([{ source_names: null }, { source_names: [] }])(
    "omits the source line for %j",
    async (fields) => {
      await mount([run(fields)]);

      const toggle = get("[data-run-toggle]");

      expect(toggle.textContent).not.toContain("From");
    },
  );

  it("opens a single output directly without a chart or exposed run ID", async () => {
    const finished = run();
    api.getRun.mockResolvedValueOnce({ ...finished, steps: [read] });
    api.getInstanceHistory.mockResolvedValue({ entries: [entry] });
    const ctx = await mount([finished], {
      historySteps: [{ nodeId: "read", reviewPort: "text" }],
      onOpenOutput: vi.fn(),
      onCompareWithNow: vi.fn(),
    });
    expect(api.getRun).not.toHaveBeenCalled();

    await act(async () => get("[data-run-toggle]").click());

    expect(api.getRun).toHaveBeenCalledWith("w", "p", finished.id);
    expect(
      document.querySelector('summary, details, [aria-label="Step timeline"]'),
    ).toBeNull();
    expect(document.body.textContent).not.toContain(finished.id);
    expect(document.body.textContent).toContain("Current output · OCR Pro");
    expect(document.body.textContent).not.toContain("Compare with now");

    click(button("Open output"));

    expect(ctx.onOpenOutput).toHaveBeenCalledExactlyOnceWith(
      "read",
      "text",
      "saved",
    );
  });

  it("reads only the selected step and compares its actual historical entry", async () => {
    api.getRun.mockResolvedValueOnce({ ...run(), steps: [read, write] });
    api.getInstanceHistory
      .mockResolvedValueOnce({ entries: [] })
      .mockResolvedValueOnce({
        entries: [
          { ...entry, id: "new", run_id: "run-2" },
          { ...entry, current: false },
        ],
      });
    const ctx = await mount([run()], {
      historySteps: [
        { nodeId: "read", reviewPort: "text" },
        { nodeId: "write", reviewPort: "table" },
      ],
      onCompareWithNow: vi.fn(),
      onShowStep: vi.fn(),
    });

    await act(async () => get("[data-run-toggle]").click());

    expect(get('[aria-label="Step timeline"]')).toBeTruthy();
    expect(api.getInstanceHistory).toHaveBeenCalledExactlyOnceWith("w", "p", {
      nodeId: "write",
    });
    expect(document.body.textContent).toContain(
      "No matching output in recent history.",
    );

    const first = get('[aria-label="Steps in this run"] button');
    await act(async () => first.click());

    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(api.getInstanceHistory).toHaveBeenLastCalledWith("w", "p", {
      nodeId: "read",
    });
    expect(document.body.textContent).toContain("Earlier output");

    click(button("Compare with now"));

    expect(ctx.onCompareWithNow).toHaveBeenCalledExactlyOnceWith(
      "read",
      "text",
      "saved",
    );
  });

  it("separates reused and skipped steps without searching their output history", async () => {
    api.getRun.mockResolvedValueOnce({
      ...run(),
      steps: [
        { ...read, status: "cached", started_at: null },
        { ...write, status: "skipped", started_at: null },
      ],
    });
    await mount([run()], {
      historySteps: [
        { nodeId: "read", reviewPort: "text" },
        { nodeId: "write", reviewPort: null },
      ],
    });

    await act(async () => get("[data-run-toggle]").click());

    expect(document.body.textContent).toContain("1 reused");
    expect(document.body.textContent).toContain("Skipped");
    expect(document.querySelector('[aria-label="Step timeline"]')).toBeNull();
    expect(api.getInstanceHistory).not.toHaveBeenCalled();
  });

  it("does not confuse a nested instance with a same-named canvas step", async () => {
    api.getRun.mockResolvedValueOnce({
      ...run(),
      steps: [
        { ...read, call_path: ["raw-caller-id"], operator_id: "internal.ocr" },
      ],
    });
    await mount([run({ targets: [] })], {
      historySteps: [{ nodeId: "read", reviewPort: "text" }],
      onShowStep: vi.fn(),
    });

    await act(async () => get("[data-run-toggle]").click());

    expect(document.body.textContent).toContain("Another graph / Step 1");
    expect(document.body.textContent).not.toMatch(
      /raw-caller-id|internal.ocr|Read document/,
    );
    expect(api.getInstanceHistory).not.toHaveBeenCalled();
    expect(document.querySelector('[aria-label="Show on canvas"]')).toBeNull();
  });

  it("copies the exact ID only on request and acknowledges the copy", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await mount([run()]);
    await act(async () => get("[data-run-toggle]").click());

    click(button("Technical details"));
    await act(async () => button("Copy run ID").click());

    expect(writeText).toHaveBeenCalledExactlyOnceWith("run-1");
    expect(document.body.textContent).toContain("Run ID copied");
  });

  it("offers a manual copy only when the clipboard is unavailable", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
    await mount([run()]);
    await act(async () => get("[data-run-toggle]").click());
    click(button("Technical details"));
    expect(document.body.textContent).not.toContain("run-1");

    await act(async () => button("Copy run ID").click());

    expect(document.body.textContent).toContain(
      "Copy the run ID manually. run-1",
    );
    expect(document.body.textContent).not.toContain("Run ID copied");
  });

  it("opens key settings for a rejected credential", async () => {
    const ctx = await mount([
      run({
        status: "failed",
        error_code: "key_rejected",
        error_detail: { step: { node_id: "read" } },
      }),
    ]);

    click(button("Check key"));

    expect(ctx.onFailureAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "step.checkKey" }),
    );
  });

  it("offers the feedback form for a run-level error", async () => {
    const ctx = await mount(
      [
        run({
          status: "failed",
          error_code: "internal",
          targets: [],
        }),
      ],
      { onFeedback: vi.fn() },
    );

    click(button("Send feedback"));

    expect(ctx.onFeedback).toHaveBeenCalledTimes(1);
  });

  it("opens a completed step while another one is running", async () => {
    const active = run({ status: "running", finished_at: null });
    api.getRun.mockResolvedValueOnce({
      ...active,
      steps: [read, { ...write, status: "running", finished_at: null }],
    });
    api.getInstanceHistory.mockResolvedValueOnce({ entries: [entry] });
    const ctx = await mount([active], {
      historySteps: [
        { nodeId: "read", reviewPort: "text" },
        { nodeId: "write", reviewPort: "table" },
      ],
      onOpenOutput: vi.fn(),
    });
    await act(async () => get("[data-run-toggle]").click());
    expect(api.getInstanceHistory).not.toHaveBeenCalled();

    await act(async () =>
      get('[aria-label="Steps in this run"] button').click(),
    );
    click(button("Open output"));

    expect(ctx.onOpenOutput).toHaveBeenCalledExactlyOnceWith(
      "read",
      "text",
      "saved",
    );
  });

  it("keeps a Run expanded as it moves from active to history", async () => {
    const active = run({ status: "running", finished_at: null });
    await mount([active]);
    click(get("[data-run-toggle]"));
    api.listRuns.mockResolvedValue({ runs: [run({ id: "other" }), run()] });

    await act(async () => get('button[aria-label="Refresh runs"]').click());

    const disclosures = [...document.querySelectorAll("[data-run-toggle]")];
    expect(
      disclosures.map((node) => node.getAttribute("aria-expanded")),
    ).toEqual(["false", "true"]);
  });

  it("keeps keyboard focus on the same Run disclosure when polling moves it into history", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const active = run({ status: "running", finished_at: null });
    await mount([active], { live: false });
    const disclosure = get("[data-run-toggle]");
    disclosure.focus();
    click(disclosure);
    api.listRuns.mockResolvedValue({ runs: [run({ id: "other" }), run()] });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });

    const moved = get(
      '[data-run-row]:nth-child(2) button[aria-expanded="true"]',
    );
    expect(document.activeElement).toBe(moved);
  });

  it("shows a stable item count and stops only the permitted run", async () => {
    const active = run({ status: "running", finished_at: null });
    const ctx = await mount([active, { ...active, id: "someone-else" }], {
      ownRunIds: new Set([active.id]),
      itemsByRun: new Map([
        [
          active.id,
          [{ nodeId: "read", step: "Read document", done: 4, total: 8 }],
        ],
      ]),
    });
    const row = get("[data-run-row]");
    expect(row.textContent).toContain("4 of 8 items");
    const progress = get("[data-run-items] [role=progressbar]");
    expect(progress.getAttribute("aria-label")).toBe("Read document");
    expect(progress.getAttribute("aria-valuenow")).toBe("4");
    expect(progress.getAttribute("aria-valuemax")).toBe("8");
    expect(
      document.querySelectorAll('button[aria-label^="Stop your run for "]'),
    ).toHaveLength(1);
    click(get('button[aria-label^="Stop your run for "]'));
    expect(ctx.onStop).toHaveBeenCalledWith(active.id);
  });

  it("stops each own Run independently and repeats a finished Run while both are active", async () => {
    const active = run({ status: "running", finished_at: null });
    const ctx = await mount(
      [
        active,
        { ...active, id: "run-2", scope_graph_id: "other" },
        run({ id: "done" }),
      ],
      { ownRunIds: new Set([active.id, "run-2"]) },
    );

    const stops = document.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Stop your run for "]',
    );
    expect(stops).toHaveLength(2);
    expect(stops[0]?.getAttribute("aria-label")).not.toBe(
      stops[1]?.getAttribute("aria-label"),
    );
    for (const stop of stops) click(stop);
    click(get('button[aria-label="Run again with current settings"]'));

    expect(ctx.onStop).toHaveBeenCalledTimes(2);
    expect(ctx.onStop).toHaveBeenCalledWith(active.id);
    expect(ctx.onStop).toHaveBeenCalledWith("run-2");
    expect(ctx.onRunAgain).toHaveBeenCalledExactlyOnceWith("local", ["read"]);
  });

  it("keeps simultaneous mapped steps and their counts separate", async () => {
    const active = run({ status: "running", finished_at: null });
    await mount([active], {
      itemsByRun: new Map([
        [
          active.id,
          [
            { nodeId: "read", step: "Read document", done: 1, total: 8 },
            { nodeId: "write", step: "Write table", done: 6, total: 7 },
          ],
        ],
      ]),
    });
    const items = [...document.querySelectorAll("[data-run-items]")];
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("1 of 8 items");
    expect(items[1]?.textContent).toContain("6 of 7 items");
    expect(
      items.map((item) =>
        item.querySelector('[role="progressbar"]')?.getAttribute("aria-label"),
      ),
    ).toEqual(["Read document", "Write table"]);
    expect(get("[data-run-row]").textContent).not.toContain("7/15");
  });

  it("withdraws Stop while cancellation is pending and avoids inventing a total", async () => {
    const active = run({ status: "running", finished_at: null });
    await mount([active], {
      canCancel: true,
      cancellingRunIds: new Set([active.id]),
    });
    expect(get("[data-run-row]").textContent).toContain("Stopping…");
    expect(get('button[aria-label="Stopping…"]').hasAttribute("disabled")).toBe(
      true,
    );
    expect(get("[role=progressbar]").hasAttribute("aria-valuenow")).toBe(false);
  });

  it("keeps the problem and its remedy in view, technical text behind disclosure", async () => {
    const ctx = await mount([
      run({
        status: "failed",
        error_code: "missing_input",
        error: "Technical stack output",
        error_detail: { port: "Scan", step: { node_id: "read" } },
      }),
    ]);
    const problem = get("[data-run-failure]");
    expect(problem.textContent).toContain("Read document needs “Scan”");
    expect(document.body.textContent).not.toContain("Technical stack output");
    click(button("Show step"));
    expect(ctx.onFailureAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "step.show",
        nodeId: "read",
      }),
    );
    const disclosure = get("[data-run-toggle]");
    click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("pre")).toBeNull();

    click(button("Technical details"));

    expect(get("pre").textContent).toBe("Technical stack output");
    click(disclosure);
    expect(document.querySelector("pre")).toBeNull();
  });

  it("retries failed pages while a different own Run is active", async () => {
    const ctx = await mount(
      [
        run({ id: "active", status: "running", finished_at: null }),
        run({
          status: "failed",
          error_code: "items_failed",
          error_detail: {
            count: 1,
            total: 8,
            first: 2,
            attempted: 8,
            step: { node_id: "read", call_path: [] },
          },
        }),
      ],
      { ownRunIds: new Set(["active"]) },
    );

    click(button("Retry failed pages"));

    expect(ctx.onFailureAction).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "run.retryFailed",
        nodeId: "read",
      }),
    );
  });

  it("does not map a nested failure onto a same-named local node", async () => {
    await mount([
      run({
        status: "failed",
        error_code: "items_failed",
        targets: [{ node_id: "read", call_path: ["called"] }],
        error_detail: {
          count: 1,
          total: 8,
          first: 2,
          attempted: 8,
          step: { node_id: "read", call_path: ["called"] },
        },
      }),
    ]);
    const problem = get("[data-run-failure]");
    expect(problem.textContent).toContain("7 pages are done");
    expect(problem.textContent).not.toContain("Read document");
    expect(problem.querySelector("button")).toBeNull();
    expect(
      document.querySelector(
        'button[aria-label="Run again with current settings"]',
      ),
    ).toBeNull();
  });

  it("keeps a call's credential remedy off the engine on the canvas", async () => {
    await mount([
      run({
        status: "failed",
        error_code: "missing_key",
        error_detail: {
          node_id: "write",
          step: { node_id: "read", call_path: ["called"] },
        },
      }),
    ]);
    const problem = get("[data-run-failure]");
    expect(problem.textContent).not.toContain("Write table");
    expect(problem.querySelector("button")).toBeNull();
  });

  it("offers one retry in place, of the whole canvas when that was asked for", async () => {
    const ctx = await mount([
      run({ status: "interrupted", scope_graph_id: null, targets: [] }),
    ]);
    expect(
      document.querySelector(
        'button[aria-label="Run again with current settings"]',
      ),
    ).toBeNull();
    click(button("Run again with current settings"));
    expect(ctx.onRunAgain).toHaveBeenCalledExactlyOnceWith(null, []);
  });

  it("repeats a Graph's Run on that Graph while another Graph is active", async () => {
    const ctx = await mount([run({ scope_graph_id: "other", targets: [] })], {
      canRepeatAll: false,
      canRepeatGraph: (graphId) => graphId === "other",
    });

    click(get('button[aria-label="Run again with current settings"]'));

    expect(ctx.onRunAgain).toHaveBeenCalledExactlyOnceWith("other", []);
  });

  it("lists every Run, and no Graph filter, while no Graph is active", async () => {
    await mount(
      [run({ scope_graph_id: null }), run({ id: "other" })],
      {},
      null,
    );

    const tabs = [...document.querySelectorAll('[role="tab"]')];

    expect(tabs).toHaveLength(0);
    expect(document.body.textContent).toContain("Runs");
    expect(get("[data-runs-footer]").textContent).toContain("2 runs");
    expect(api.listRuns).toHaveBeenCalledExactlyOnceWith("w", "p", {});
  });

  it("asks the server for the active Graph's Runs", async () => {
    await mount([run()]);

    await act(async () => button("This graph").click());

    expect(api.listRuns).toHaveBeenLastCalledWith("w", "p", {
      graphId: "local",
    });
  });

  it("keeps a working step history and offers retry when a sibling request fails", async () => {
    api.getInstanceHistory
      .mockResolvedValueOnce({
        entries: [
          {
            run_id: "run-1",
            id: "h",
            current: true,
            recorded_at: "2026-12-04T11:58:02Z",
          },
        ],
      })
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue({ entries: [] });
    await mount([run()], {
      historySteps: [
        { nodeId: "read", reviewPort: "text" },
        { nodeId: "write", reviewPort: null },
      ],
    });
    await act(async () => get("[data-run-toggle]").click());
    expect(get("[data-run-changed-step]").textContent).toContain(
      "Read document",
    );
    expect(document.body.textContent).toContain("Couldn't load some outputs");
    expect(document.body.textContent).not.toContain(
      "No matching output in recent history",
    );
    await act(async () => button("Try again").click());
    expect(document.body.textContent).not.toContain(
      "Couldn't load some outputs",
    );
    expect(document.body.textContent).toContain(
      "No matching output in recent history",
    );
  });

  it("only repeats a Run whose steps or Graph are still on the canvas", async () => {
    const ctx = await mount(
      [
        run(),
        run({ id: "all", scope_graph_id: null, targets: [] }),
        run({
          id: "nested",
          targets: [{ node_id: "read", call_path: ["called"] }],
        }),
        run({
          id: "deleted step",
          targets: [{ node_id: "gone", call_path: [] }],
        }),
        run({ id: "deleted graph", scope_graph_id: "gone", targets: [] }),
      ],
      { canRepeatAll: false },
    );
    expect(get("[data-runs-footer]").textContent).toContain("5 runs");
    const repeat = 'button[aria-label="Run again with current settings"]';
    expect(document.querySelectorAll(repeat)).toHaveLength(1);
    click(get(repeat));
    expect(ctx.onRunAgain).toHaveBeenCalledWith("local", ["read"]);
  });

  it("switches an open panel to All graphs when allGraphsRequest increments", async () => {
    const runs = [run(), run({ id: "foreign", scope_graph_id: "other" })];
    api.listRuns.mockResolvedValue({ runs });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const baseCtx: RunsPanelContext = {
      revision: 0,
      live: true,
      offline: false,
      currentUserId: "me",
      graphNames: { local: "Inbox", other: "Archive" },
      canStart: true,
      canCancel: false,
      ownRunIds: new Set(),
      allGraphsRequest: 0,
      cancellingRunIds: new Set(),
      onStop: vi.fn(),
      onRun: vi.fn(),
      onRunAgain: vi.fn(),
      onFailureAction: vi.fn(),
    };
    const cache = new Map();
    const view = (ctx: RunsPanelContext) => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        <RunsPanel
          workspaceId="w"
          projectId="p"
          graphId="local"
          nodeTitles={{ read: "Read document", write: "Write table" }}
          registry={null}
          canSave
          refreshToken={0}
          runs={ctx}
        />
      </SWRConfig>
    );

    try {
      await act(async () => root.render(view(baseCtx)));
      await act(async () => button("This graph").click());
      expect(get("[data-runs-footer]").textContent).toContain("1 run");

      await act(async () =>
        root.render(view({ ...baseCtx, allGraphsRequest: 1 })),
      );
      expect(get("[data-runs-footer]").textContent).toContain("2 runs");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
