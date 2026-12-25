// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { act } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Run } from "@/lib/api";

import { button, cleanup, click, render } from "../../dialogs/test-render";
import type { RunsPanelContext } from "../panel-module";
import { RunsPanel } from "./RunsPanel";

const api = vi.hoisted(() => ({
  listRuns: vi.fn(),
  getInstanceHistory: vi.fn(),
}));
vi.mock("@/lib/api/runs", () => api);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
  it("keeps a Run expanded as it moves from active to history", async () => {
    const active = run({ status: "running", finished_at: null });
    await mount([active]);
    click(get("[data-run-row] button[aria-expanded]"));
    api.listRuns.mockResolvedValue({ runs: [run({ id: "other" }), run()] });

    await act(async () => get('button[aria-label="Refresh runs"]').click());

    const disclosures = [
      ...document.querySelectorAll("[data-run-row] button[aria-expanded]"),
    ];
    expect(
      disclosures.map((node) => node.getAttribute("aria-expanded")),
    ).toEqual(["false", "true"]);
  });

  it("keeps keyboard focus on the same Run disclosure when polling moves it into history", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const active = run({ status: "running", finished_at: null });
    await mount([active], { live: false });
    const disclosure = get("[data-run-row] button[aria-expanded]");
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

  it("shows a stable page count and stops only the permitted run", async () => {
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
    expect(row.textContent).toContain("Working 4/8");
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
    click(get('button[aria-label="Run these steps again"]'));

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
    expect(items[0]?.textContent).toContain("1/8");
    expect(items[1]?.textContent).toContain("6/7");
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
    const disclosure = get("[data-run-row] button[aria-expanded]");
    click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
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
      document.querySelector('button[aria-label="Run these steps again"]'),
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
      document.querySelector('button[aria-label="Run these steps again"]'),
    ).toBeNull();
    click(button("Run again"));
    expect(ctx.onRunAgain).toHaveBeenCalledExactlyOnceWith(null, []);
  });

  it("repeats a Graph's Run on that Graph while another Graph is active", async () => {
    const ctx = await mount([run({ scope_graph_id: "other", targets: [] })], {
      canRepeatAll: false,
      canRepeatGraph: (graphId) => graphId === "other",
    });

    click(get('button[aria-label="Run these steps again"]'));

    expect(ctx.onRunAgain).toHaveBeenCalledExactlyOnceWith("other", []);
  });

  it("lists every Run, and no Graph filter, while no Graph is active", async () => {
    await mount(
      [run({ scope_graph_id: null }), run({ id: "other" })],
      {},
      null,
    );

    const tabs = [...document.querySelectorAll('[role="tab"]')];

    expect(tabs.map((tab) => tab.textContent)).toEqual(["All graphs"]);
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
    await act(async () => get("[data-run-changed]").click());
    expect(get("[data-run-changed-step]").textContent).toContain(
      "Read document",
    );
    expect(document.body.textContent).toContain("Couldn't read what changed");
    expect(document.body.textContent).not.toContain("No step's output changed");
    await act(async () => button("Try again").click());
    expect(document.body.textContent).not.toContain(
      "Couldn't read what changed",
    );
    expect(document.body.textContent).toContain("No step's output changed");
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
    const repeat = 'button[aria-label="Run these steps again"]';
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
