import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import {
  initialWorkbenchRunState,
  workbenchRunReducer,
  type WorkbenchRunAction,
  type WorkbenchRunState,
} from "./workbench-run-reducer";

function step(state: WorkbenchRunState, action: WorkbenchRunAction) {
  return runEffectReducer(workbenchRunReducer, state, action);
}

function sequence(...actions: WorkbenchRunAction[]) {
  return runEffectSequence(
    workbenchRunReducer,
    initialWorkbenchRunState(),
    actions,
  );
}

const requestCancel = {
  kind: "requestCancelRun",
  projectId: "project",
  runId: "run-1",
} satisfies WorkbenchRunAction;

const syncRunning = {
  kind: "syncExecution",
  running: true,
  runningScope: "selected",
  announcement: "Run queued",
} satisfies WorkbenchRunAction;

describe("workbenchRunReducer", () => {
  it("sets and replaces the transient error, preserving identity for the same message", () => {
    const first = step(initialWorkbenchRunState(), {
      kind: "setError",
      message: "First error",
    });
    expect(first.state.error).toBe("First error");
    expect(first.effects).toEqual([]);
    const same = step(first.state, {
      kind: "setError",
      message: "First error",
    });
    expect(same.state).toBe(first.state);
    expect(same.effects).toEqual([]);

    const second = step(same.state, {
      kind: "setError",
      message: "Second error",
    });
    expect(second.state.error).toBe("Second error");
    expect(
      step(second.state, { kind: "setError", message: null }).state.error,
    ).toBeNull();
  });

  it("clears both error channels even when the transient channel is empty", () => {
    const result = sequence(
      { kind: "setError", message: "Run failed" },
      { kind: "clearError" },
    );
    expect(result.state.error).toBeNull();
    expect(result.effects).toEqual([{ kind: "clearAuthoringError" }]);

    const again = step(result.state, { kind: "clearError" });
    expect(again.state).toBe(result.state);
    expect(again.effects).toEqual([{ kind: "clearAuthoringError" }]);
  });

  it("dismisses only the matching transient error and asks the host to match the authoring error", () => {
    const { state } = sequence({ kind: "setError", message: "Latest error" });
    const older = step(state, { kind: "dismissError", message: "Older error" });
    expect(older.state).toBe(state);
    expect(older.effects).toEqual([
      { kind: "clearAuthoringErrorIfMatches", message: "Older error" },
    ]);

    const latest = step(state, {
      kind: "dismissError",
      message: "Latest error",
    });
    expect(latest.state.error).toBeNull();
    expect(latest.effects).toEqual([
      { kind: "clearAuthoringErrorIfMatches", message: "Latest error" },
    ]);
  });

  it("requests the selected nodes while idle", () => {
    const idle = initialWorkbenchRunState();
    const requested = step(idle, {
      kind: "requestRun",
      scope: "selected",
      explicitNodeIds: ["node-1"],
    });
    expect(requested.state).toBe(idle);
    expect(requested.effects).toEqual([
      {
        kind: "startRunWorkflow",
        scope: "selected",
        explicitNodeIds: ["node-1"],
      },
    ]);

    expect(step(idle, { kind: "requestRun", scope: "all" }).effects).toEqual([
      { kind: "startRunWorkflow", scope: "all", explicitNodeIds: undefined },
    ]);
  });

  it("starts another Run with its own progress snapshot while running", () => {
    const { state } = sequence(syncRunning);

    const requested = step(state, {
      kind: "requestRun",
      scope: "selected",
      explicitNodeIds: ["node-2"],
      progressSnapshot: ["source", "node-2"],
    });

    expect(requested.state).toBe(state);
    expect(requested.effects).toEqual([
      {
        kind: "startRunWorkflow",
        scope: "selected",
        explicitNodeIds: ["node-2"],
        progressSnapshot: ["source", "node-2"],
      },
    ]);
  });

  it("synchronizes execution fields and preserves identity on a repeated snapshot", () => {
    const { state, effects } = sequence(
      { kind: "setError", message: "Run error" },
      syncRunning,
    );
    expect(state).toEqual({
      error: "Run error",
      errorNodeId: null,
      cancellingRunIds: [],
      running: true,
      runningScope: "selected",
      announcement: "Run queued",
    });
    expect(effects).toEqual([]);
    const repeated = step(state, syncRunning);
    expect(repeated.state).toBe(state);
    expect(repeated.effects).toEqual([]);

    const settled = step(state, {
      kind: "syncExecution",
      running: false,
      runningScope: null,
      announcement: "Run finished",
    });
    expect(settled.state).toMatchObject({
      running: false,
      runningScope: null,
      announcement: "Run finished",
    });
  });

  it("requires a project and ignores a second click on a run already cancelling", () => {
    const idle = initialWorkbenchRunState();
    const missingProject = step(idle, { ...requestCancel, projectId: null });
    expect(missingProject.state).toBe(idle);
    expect(missingProject.effects).toEqual([]);

    const requested = step(idle, requestCancel);
    expect(requested.state.cancellingRunIds).toEqual(["run-1"]);
    expect(requested.effects).toEqual([
      { kind: "cancelGraphRun", projectId: "project", runId: "run-1" },
    ]);

    const duplicate = step(requested.state, requestCancel);
    expect(duplicate.state).toBe(requested.state);
    expect(duplicate.effects).toEqual([]);
  });

  it("cancels two runs at once and clears only the run that finished", () => {
    const first = step(initialWorkbenchRunState(), requestCancel);
    const second = step(first.state, { ...requestCancel, runId: "run-2" });
    expect(second.state.cancellingRunIds).toEqual(["run-1", "run-2"]);
    expect(second.effects).toEqual([
      { kind: "cancelGraphRun", projectId: "project", runId: "run-2" },
    ]);

    const finished = step(second.state, {
      kind: "cancelRunSucceeded",
      runId: "run-1",
    });
    expect(finished.state.cancellingRunIds).toEqual(["run-2"]);
    expect(finished.state.error).toBeNull();
    expect(finished.effects).toEqual([]);

    const failed = step(finished.state, {
      kind: "cancelRunFailed",
      runId: "run-2",
      message: "Cancellation failed",
    });
    expect(failed.state.cancellingRunIds).toEqual([]);
    expect(failed.state.error).toBe("Cancellation failed");
    expect(
      step(failed.state, {
        kind: "cancelRunFailed",
        runId: "run-2",
        message: "Cancellation failed",
      }).state,
    ).toBe(failed.state);
  });

  it("accepts success only for a run that is cancelling and keeps the existing error", () => {
    const { state } = sequence(
      { kind: "setError", message: "Existing error" },
      requestCancel,
    );
    const stale = step(state, {
      kind: "cancelRunSucceeded",
      runId: "older-run",
    });
    expect(stale.state).toBe(state);
    expect(stale.effects).toEqual([]);

    const matched = step(state, { kind: "cancelRunSucceeded", runId: "run-1" });
    expect(matched.state.cancellingRunIds).toEqual([]);
    expect(matched.state.error).toBe("Existing error");
    expect(matched.effects).toEqual([]);
    expect(
      step(matched.state, { kind: "cancelRunSucceeded", runId: "run-1" }).state,
    ).toBe(matched.state);
  });

  it("records an error only when that run's cancellation fails", () => {
    const { state } = sequence(requestCancel, {
      ...requestCancel,
      runId: "run-2",
    });
    const failed = {
      kind: "cancelRunFailed",
      runId: "run-1",
      message: "Cancellation failed",
    } satisfies WorkbenchRunAction;
    const stale = step(state, { ...failed, runId: "older-run" });
    expect(stale.state).toBe(state);
    expect(stale.effects).toEqual([]);

    const matched = step(state, failed);
    expect(matched.state.cancellingRunIds).toEqual(["run-2"]);
    expect(matched.state.error).toBe("Cancellation failed");
    expect(matched.effects).toEqual([]);
    expect(step(matched.state, failed).state).toBe(matched.state);
  });

  it("resets project-specific state and preserves the execution snapshot", () => {
    const { state } = sequence(
      syncRunning,
      { kind: "setError", message: "Old project error" },
      requestCancel,
    );
    const reset = step(state, {
      kind: "resetForProject",
      projectId: "new-project",
    });
    expect(reset).toEqual(sequence(syncRunning));
    expect(
      step(reset.state, { kind: "resetForProject", projectId: null }).state,
    ).toBe(reset.state);
    expect(
      step(reset.state, {
        kind: "cancelRunFailed",
        runId: "run-1",
        message: "Late reply",
      }).state,
    ).toBe(reset.state);
  });
});
