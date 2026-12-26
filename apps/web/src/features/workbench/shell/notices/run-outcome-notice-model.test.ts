import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ArtifactRefSequence } from "@/lib/api";
import type { InstanceHistoryEntry } from "@/lib/api/contract";
import { describe, expect, it, vi } from "vitest";

import { COMPARE_PREVIOUS } from "../review/compare-model";
import type { ReviewableOutput } from "../review/reviewable";
import type { Notice } from "./notice-model";
import {
  assembleWorkbenchNotices,
  buildRunOutcomeNotice,
  resolveRunCanCompare,
  resolveRunDecisionTarget,
  resolveRunReviewTarget,
  type AssembleWorkbenchNoticesInput,
  type BuildRunOutcomeNoticeInput,
  type RunOutcomeNode,
  type RunOutcomeSnapshot,
  type RunTargetHistory,
} from "./run-outcome-notice-model";

const here = path.dirname(fileURLToPath(import.meta.url));

function outcome(
  status: RunOutcomeSnapshot["status"],
  documentMoved = false,
  progressSnapshot: readonly string[] = ["read"],
): RunOutcomeSnapshot {
  return {
    runId: "run-1",
    scopeGraphId: null,
    status,
    documentMoved,
    progressSnapshot,
  };
}

function step(id: string, title = id): RunOutcomeNode {
  return {
    id,
    data: {
      spec: {
        title,
        inputs: [{ name: "pages", title: "Pages" }],
      },
    },
  };
}

function output(nodeId: string, port: string): ReviewableOutput {
  return {
    nodeId,
    port,
    stepTitle: nodeId,
    outputTitle: port,
  };
}

function input(
  patch: Partial<BuildRunOutcomeNoticeInput> = {},
): BuildRunOutcomeNoticeInput {
  const base: BuildRunOutcomeNoticeInput = {
    runOutcome: outcome("succeeded"),
    runsInView: false,
    runStates: { read: { state: "fresh" } },
    nodes: [step("read", "Read document")],
    nodeInstanceStates: {},
    enginesOf: () => [],
    runDecisionTarget: null,
    runReviewTarget: null,
    runCanCompare: false,
    canStartRun: true,
    clearRunOutcome: vi.fn(),
    openDecisionQueue: vi.fn(),
    openReviewAt: vi.fn(),
    onRunAgain: vi.fn(),
    openAddKey: vi.fn(),
    openSettings: vi.fn(),
    pickEngineFor: vi.fn(),
    runWorkflow: vi.fn(),
    showStep: vi.fn(),
  };
  return Object.assign(base, patch);
}

function labels(notice: Notice | null): string[] {
  return (notice?.actions ?? []).map((action) => action.label);
}

function click(notice: Notice | null, label: string): void {
  const action = notice?.actions?.find((item) => item.label === label);
  if (!action) throw new Error(`missing action ${label}`);
  action.onClick();
}

function list(ids: string[]): ArtifactRefSequence {
  return {
    artifact_type: "scalar.text",
    schema_version: 1,
    index_key: "i",
    ordered: true,
    item_refs: ids.map((id) => ({
      artifact_id: id,
      artifact_type: "scalar.text",
      schema_version: 1,
    })),
    metadata: {},
  };
}

function historyEntry(
  id: string,
  overrides: Partial<InstanceHistoryEntry> = {},
): InstanceHistoryEntry {
  return {
    id,
    fingerprint: `fp-${id}`,
    recorded_at: "2026-12-04T14:02:00Z",
    run_id: null,
    started_by: null,
    settings: null,
    outputs: { text: list([id]) },
    current: false,
    ...overrides,
  };
}

const comparable: RunTargetHistory = {
  isLoading: false,
  data: {
    entries: [
      historyEntry("now", { current: true, fingerprint: "new" }),
      historyEntry("old", { current: false, fingerprint: "old" }),
    ],
  },
};

describe("resolveRunDecisionTarget", () => {
  it("returns null unless the run succeeded", () => {
    const decide = () => true;
    expect(resolveRunDecisionTarget(null, ["decide"], decide)).toBeNull();
    for (const status of [
      "failed",
      "cancelled",
      "interrupted",
      "running",
    ] as const) {
      expect(
        resolveRunDecisionTarget(outcome(status), ["decide"], decide),
      ).toBeNull();
    }
  });

  it("picks the last decision step in the progress snapshot", () => {
    const isDecision = (id: string) => id === "early" || id === "late";
    expect(
      resolveRunDecisionTarget(
        outcome("succeeded"),
        ["early", "mid", "late"],
        isDecision,
      ),
    ).toBe("late");
    expect(
      resolveRunDecisionTarget(
        outcome("succeeded"),
        ["early", "mid"],
        isDecision,
      ),
    ).toBe("early");
    expect(
      resolveRunDecisionTarget(outcome("succeeded"), ["mid"], isDecision),
    ).toBeNull();
    expect(
      resolveRunDecisionTarget(outcome("succeeded"), [], () => true),
    ).toBeNull();
  });
});

describe("resolveRunReviewTarget", () => {
  const outputs = [
    output("b", "text"),
    output("b", "table"),
    output("a", "text"),
  ];

  it("returns null unless the run succeeded", () => {
    expect(resolveRunReviewTarget(null, ["a"], outputs)).toBeNull();
    expect(
      resolveRunReviewTarget(outcome("failed"), ["a", "b"], outputs),
    ).toBeNull();
    expect(
      resolveRunReviewTarget(outcome("cancelled"), ["a"], outputs),
    ).toBeNull();
  });

  it("picks the last reviewable step in the snapshot and its first output", () => {
    expect(
      resolveRunReviewTarget(outcome("succeeded"), ["a", "b"], outputs),
    ).toEqual(output("a", "text"));
    expect(
      resolveRunReviewTarget(outcome("succeeded"), ["b"], outputs),
    ).toEqual(output("b", "text"));
    expect(
      resolveRunReviewTarget(outcome("succeeded"), ["missing"], outputs),
    ).toBeNull();
  });
});

describe("resolveRunCanCompare", () => {
  const target = output("read", "text");

  it("stays off while history is loading or absent, even with stale entries", () => {
    expect(resolveRunCanCompare(null, comparable)).toBe(false);
    expect(
      resolveRunCanCompare(target, { ...comparable, isLoading: true }),
    ).toBe(false);
    expect(resolveRunCanCompare(target, { isLoading: false })).toBe(false);
    expect(resolveRunCanCompare(target, { isLoading: false, data: null })).toBe(
      false,
    );
    expect(
      resolveRunCanCompare(target, { isLoading: false, data: { entries: [] } }),
    ).toBe(false);
  });

  it("is on once this step's history has an earlier output", () => {
    expect(resolveRunCanCompare(target, comparable)).toBe(true);
  });
});

describe("buildRunOutcomeNotice", () => {
  it("ignores outcomes in view, moved, or absent", () => {
    expect(buildRunOutcomeNotice(input({ runsInView: true }))).toBeNull();
    expect(
      buildRunOutcomeNotice(
        input({
          runOutcome: outcome("succeeded", true),
        }),
      ),
    ).toBeNull();
    expect(buildRunOutcomeNotice(input({ runOutcome: null }))).toBeNull();
  });

  it("reviews decisions ahead of a review target", () => {
    const order: string[] = [];
    const clearRunOutcome = vi.fn(() => {
      order.push("clear");
    });
    const openDecisionQueue = vi.fn(() => {
      order.push("queue");
    });
    const openReviewAt = vi.fn();
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("succeeded", false, ["read", "decide"]),
        runStates: {
          read: { state: "fresh" },
          decide: { state: "fresh" },
        },
        runDecisionTarget: "decide",
        runReviewTarget: output("read", "text"),
        runCanCompare: true,
        clearRunOutcome,
        openDecisionQueue,
        openReviewAt,
      }),
    );
    expect(notice).toMatchObject({
      key: "run:run-1",
      channel: "run",
      kind: "success",
      title: "Run finished: 2 steps up to date.",
      dismissLabel: "Dismiss",
    });
    expect(labels(notice)).toEqual(["Review decisions"]);
    click(notice, "Review decisions");
    expect(order).toEqual(["clear", "queue"]);
    expect(openDecisionQueue).toHaveBeenCalledWith("decide");
    expect(openReviewAt).not.toHaveBeenCalled();
    notice?.onDismiss?.();
    expect(clearRunOutcome).toHaveBeenCalledTimes(2);
  });

  it("offers Review, and Compare when an earlier output exists", () => {
    const target = output("read", "text");
    const heldOpen = vi.fn();
    const heldClear = vi.fn();
    const withReview = buildRunOutcomeNotice(
      input({
        runReviewTarget: target,
        runCanCompare: false,
        clearRunOutcome: heldClear,
        openReviewAt: heldOpen,
      }),
    );
    expect(withReview?.title).toBe("Run finished: 1 step up to date.");
    expect(labels(withReview)).toEqual(["Review outputs"]);
    click(withReview, "Review outputs");
    expect(heldClear).toHaveBeenCalledOnce();
    expect(heldOpen).toHaveBeenCalledWith("read", "text");

    const order: string[] = [];
    const clearRunOutcome = vi.fn(() => {
      order.push("clear");
    });
    const openCompare = vi.fn(() => {
      order.push("open");
    });
    const withCompare = buildRunOutcomeNotice(
      input({
        runReviewTarget: target,
        runCanCompare: true,
        clearRunOutcome,
        openReviewAt: openCompare,
      }),
    );
    expect(labels(withCompare)).toEqual([
      "Review outputs",
      "Compare with the earlier output",
    ]);
    click(withCompare, "Compare with the earlier output");
    expect(order).toEqual(["clear", "open"]);
    expect(openCompare).toHaveBeenCalledWith("read", "text", {
      compare: COMPARE_PREVIOUS,
    });
  });

  it("counts only the finished snapshot while another step is running", () => {
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("succeeded", false, ["a", "b", "c"]),
        runStates: {
          a: { state: "fresh" },
          b: { state: "stale" },
          other: { state: "running" },
          unrelated: { state: "fresh" },
        },
      }),
    );
    expect(notice?.title).toBe("Run finished: 1 step up to date.");
    expect(notice?.actions).toBeUndefined();
  });

  it("says a cancelled run stopped", () => {
    const clearRunOutcome = vi.fn();
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("cancelled"),
        clearRunOutcome,
      }),
    );
    expect(notice).toMatchObject({
      kind: "info",
      title: "Stopped. Steps another run still needs keep going.",
      channel: "run",
    });
    expect(notice?.actions).toBeUndefined();
    notice?.onDismiss?.();
    expect(clearRunOutcome).toHaveBeenCalledOnce();
  });

  it("offers Run again after an interrupted run", () => {
    const order: string[] = [];
    const clearRunOutcome = vi.fn(() => {
      order.push("clear");
    });
    const onRunAgain = vi.fn(() => {
      order.push("run");
    });
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("interrupted"),
        clearRunOutcome,
        onRunAgain,
      }),
    );
    expect(notice).toMatchObject({
      kind: "error",
      title:
        "The server restarted during this run. Finished steps are kept; run again to finish the rest.",
    });
    expect(labels(notice)).toEqual(["Run again"]);
    click(notice, "Run again");
    expect(order).toEqual(["clear", "run"]);
  });

  it("runs an interrupted Graph again, not the whole canvas", () => {
    const onRunAgain = vi.fn();
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: { ...outcome("interrupted"), scopeGraphId: "invoices" },
        onRunAgain,
      }),
    );

    click(notice, "Run again");

    expect(onRunAgain).toHaveBeenCalledExactlyOnceWith("invoices");
  });

  it("adds a key for the failed step's engine, then Show step", () => {
    const openAddKey = vi.fn();
    const showStep = vi.fn();
    const clearRunOutcome = vi.fn();
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("failed"),
        runStates: { read: { state: "failed" } },
        nodeInstanceStates: {
          read: {
            state: "failed",
            error_code: "missing_key",
            error_detail: {},
          },
        },
        enginesOf: () => [{ id: "ocr", title: "Mistral OCR" }],
        openAddKey,
        showStep,
        clearRunOutcome,
      }),
    );
    expect(notice?.kind).toBe("error");
    expect(notice?.title).toBe(
      "Read document couldn't start: Mistral OCR needs an API key.",
    );
    expect(labels(notice)).toEqual(["Add key", "Show step"]);
    click(notice, "Add key");
    click(notice, "Show step");
    expect(openAddKey).toHaveBeenCalledWith("ocr");
    expect(showStep).toHaveBeenCalledWith("read");
    expect(clearRunOutcome).not.toHaveBeenCalled();
  });

  it("still shows a failed or interrupted Run when unrelated edits moved the document", () => {
    const failed = buildRunOutcomeNotice(
      input({
        runOutcome: { ...outcome("failed"), documentMoved: true },
        runStates: { read: { state: "failed" } },
        nodeInstanceStates: {
          read: { state: "failed", error_code: "boom", error_detail: {} },
        },
      }),
    );
    const interrupted = buildRunOutcomeNotice(
      input({
        runOutcome: { ...outcome("interrupted"), documentMoved: true },
      }),
    );
    const succeeded = buildRunOutcomeNotice(
      input({
        runOutcome: { ...outcome("succeeded"), documentMoved: true },
      }),
    );

    expect(failed?.kind).toBe("error");
    expect(interrupted?.kind).toBe("error");
    expect(succeeded).toBeNull();
  });

  it("offers Show step alone when Add key has no engine", () => {
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("failed"),
        runStates: { read: { state: "failed" } },
        nodeInstanceStates: {
          read: { state: "failed", error_code: "missing_key" },
        },
        enginesOf: () => [],
      }),
    );
    expect(labels(notice)).toEqual(["Show step"]);
  });

  it("opens the keys settings for a rejected key", () => {
    const openSettings = vi.fn();
    const showStep = vi.fn();
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("failed"),
        runStates: { read: { state: "failed" } },
        nodeInstanceStates: {
          read: {
            state: "failed",
            error_code: "key_rejected",
            error_detail: { key_label: "prod" },
          },
        },
        enginesOf: () => [{ id: "ocr", title: "Mistral OCR" }],
        openSettings,
        showStep,
      }),
    );
    expect(labels(notice)).toEqual(["Check key", "Show step"]);
    click(notice, "Check key");
    click(notice, "Show step");
    expect(openSettings).toHaveBeenCalledWith("keys");
    expect(showStep).toHaveBeenCalledWith("read");
  });

  it("picks an engine for a step that has none", () => {
    const pickEngineFor = vi.fn();
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("failed"),
        runStates: { read: { state: "failed" } },
        nodeInstanceStates: {
          read: { state: "failed", error_code: "missing_engine" },
        },
        pickEngineFor,
      }),
    );
    expect(notice?.title).toBe("Read document has no engine.");
    expect(labels(notice)).toEqual(["Pick an engine", "Show step"]);
    click(notice, "Pick an engine");
    expect(pickEngineFor).toHaveBeenCalledWith("read");
  });

  it("retries failed pages only when a run can start", () => {
    const failed = {
      runOutcome: outcome("failed"),
      runStates: { read: { state: "failed" as const } },
      nodeInstanceStates: {
        read: {
          state: "failed",
          error_code: "items_failed",
          error_detail: { count: 2, total: 4, first: 1 },
        },
      },
    };
    const runWorkflow = vi.fn();
    const allowed = buildRunOutcomeNotice(
      input({ ...failed, canStartRun: true, runWorkflow }),
    );
    expect(labels(allowed)).toEqual(["Retry failed pages", "Show step"]);
    click(allowed, "Retry failed pages");
    expect(runWorkflow).toHaveBeenCalledWith("selected", ["read"]);

    const blocked = buildRunOutcomeNotice(
      input({ ...failed, canStartRun: false, runWorkflow }),
    );
    expect(labels(blocked)).toEqual(["Show step"]);
    expect(runWorkflow).toHaveBeenCalledOnce();
  });

  it("does not offer actions for an unrelated failed step", () => {
    const showStep = vi.fn();
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("failed", false, ["other"]),
        runStates: { other: { state: "fresh" } },
        nodes: [step("other", "Other"), step("read", "Read document")],
        nodeInstanceStates: {
          read: { state: "failed", error_code: "internal" },
        },
        showStep,
      }),
    );
    expect(notice?.title).toBe("Run finished with 1 failed step.");
    expect(labels(notice)).toEqual([]);
  });

  it("prefers the first failed id in the snapshot", () => {
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("failed", false, ["first", "second"]),
        runStates: {
          first: { state: "failed" },
          second: { state: "failed" },
        },
        nodes: [step("first", "First"), step("second", "Second")],
        nodeInstanceStates: {
          first: { state: "failed", error_code: "missing_engine" },
          second: { state: "failed", error_code: "missing_engine" },
        },
      }),
    );
    expect(notice?.title).toBe("First has no engine.");
  });

  it("uses the generic failed sentence when no step failed", () => {
    const notice = buildRunOutcomeNotice(
      input({
        runOutcome: outcome("failed"),
        runStates: { read: { state: "fresh" } },
        nodeInstanceStates: { read: { state: "fresh" } },
      }),
    );
    expect(notice).toMatchObject({
      kind: "error",
      title: "Run finished with 1 failed step.",
      actions: [],
    });
  });
});

describe("assembleWorkbenchNotices", () => {
  function assembled(
    patch: Partial<AssembleWorkbenchNoticesInput> = {},
  ): Notice[] {
    const base: AssembleWorkbenchNoticesInput = {
      cardActivity: null,
      dismissLinkedView: vi.fn(),
      standingIssues: [],
      runNotice: null,
      engineConnectNotice: null,
      undoEngineConnect: vi.fn(),
      dismissEngineConnectNotice: vi.fn(),
      cleanupToast: null,
      undoCleanup: vi.fn(),
      dismissCleanupToast: vi.fn(),
      deleteNotices: [],
      undoDelete: vi.fn(),
      dismissDelete: vi.fn(),
    };
    return assembleWorkbenchNotices(Object.assign(base, patch));
  }

  it("orders linked view, standing issues, the run, then each Undo", () => {
    const standing: Notice = {
      key: "authoring:registry",
      channel: "authoring",
      kind: "error",
      title: "Couldn't load the steps",
    };
    const run: Notice = {
      key: "run:run-1",
      channel: "run",
      kind: "success",
      title: "Run finished: 1 step up to date.",
    };
    const undoEngineConnect = vi.fn();
    const dismissEngineConnectNotice = vi.fn();
    const undoCleanup = vi.fn();
    const dismissCleanupToast = vi.fn();
    const undoDelete = vi.fn();
    const dismissDelete = vi.fn();
    const notices = assembled({
      cardActivity: {
        state: "warning",
        title: "Lookup slowed",
        message: "The map query is slow.",
        retry: vi.fn(),
      },
      standingIssues: [standing],
      runNotice: run,
      engineConnectNotice: { lead: "Connected the engine.", undoNodeId: "eng" },
      undoEngineConnect,
      dismissEngineConnectNotice,
      cleanupToast: { key: "tidy", lead: "Tidied the canvas." },
      undoCleanup,
      dismissCleanupToast,
      deleteNotices: [{ key: "del", lead: "Deleted the step." }],
      undoDelete,
      dismissDelete,
    });
    expect(notices.map((notice) => notice.title)).toEqual([
      "Lookup slowed",
      "Couldn't load the steps",
      "Run finished: 1 step up to date.",
      "Connected the engine.",
      "Tidied the canvas.",
      "Deleted the step.",
    ]);
    expect(notices.map((notice) => notice.undo)).toEqual([
      undefined,
      undefined,
      undefined,
      "engineConnect",
      "tidyUp",
      "delete",
    ]);
    notices[3]?.actions?.[0]?.onClick();
    notices[3]?.onDismiss?.();
    notices[4]?.actions?.[0]?.onClick();
    notices[4]?.onDismiss?.();
    notices[5]?.actions?.[0]?.onClick();
    notices[5]?.onDismiss?.();
    expect(undoEngineConnect).toHaveBeenCalledOnce();
    expect(dismissEngineConnectNotice).toHaveBeenCalledOnce();
    expect(undoCleanup).toHaveBeenCalledOnce();
    expect(dismissCleanupToast).toHaveBeenCalledOnce();
    expect(undoDelete).toHaveBeenCalledWith("del");
    expect(dismissDelete).toHaveBeenCalledWith("del");
  });

  it("dismisses a linked view only for a warning or an error", () => {
    const dismissLinkedView = vi.fn();
    for (const state of ["warning", "error"] as const) {
      const [notice] = assembled({
        cardActivity: { state, title: "Lookup", message: "Failed." },
        dismissLinkedView,
      });
      expect(notice?.onDismiss).toBe(dismissLinkedView);
    }
    for (const state of ["success", "working"] as const) {
      const [notice] = assembled({
        cardActivity: { state, title: "Lookup", message: "Done." },
        dismissLinkedView,
      });
      expect(notice?.onDismiss).toBeUndefined();
    }
  });

  it("omits slots that are empty and keeps the rest in order", () => {
    const notices = assembled({
      standingIssues: [
        {
          key: "run:err",
          channel: "run",
          kind: "error",
          title: "Couldn't start.",
        },
      ],
      deleteNotices: [{ key: "del", lead: "Deleted." }],
    });
    expect(notices.map((notice) => notice.title)).toEqual([
      "Couldn't start.",
      "Deleted.",
    ]);
  });
});

describe("run outcome notice model", () => {
  it("imports no UI framework", () => {
    const source = readFileSync(
      path.join(here, "run-outcome-notice-model.ts"),
      "utf8",
    );
    expect(source).not.toMatch(
      /(?:from|import)\s*\(?\s*["'](?:react|react-dom|next)(?:\/[^"']*)?["']/,
    );
  });
});

it.each([
  ["succeeded", false],
  ["succeeded", true],
  ["failed", false],
  ["failed", true],
] as const)(
  "handles a quiet area run that %s (documentMoved=%s)",
  (status, documentMoved) => {
    const runOutcome = { ...outcome(status, documentMoved), quiet: true };

    const notice = buildRunOutcomeNotice(input({ runOutcome }));

    expect(notice === null).toBe(status === "succeeded");
  },
);
