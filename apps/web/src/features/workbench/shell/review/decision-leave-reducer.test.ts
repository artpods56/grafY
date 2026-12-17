import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import {
  INITIAL_DECISION_LEAVE_STATE,
  decisionLeaveReducer,
  intentPreservesDecisions,
  type DecisionLeaveAction,
  type DecisionLeaveEffect,
  type DecisionLeaveState,
  type DecisionScope,
  type LeaveIntent,
} from "./decision-leave-reducer";

const scope: DecisionScope = { projectId: "p1", graphId: "g1", nodeId: "n1" };
const otherScope: DecisionScope = {
  projectId: "p1",
  graphId: "g1",
  nodeId: null,
};

function run(
  state: DecisionLeaveState,
  ...actions: DecisionLeaveAction[]
): { state: DecisionLeaveState; effects: readonly DecisionLeaveEffect[] } {
  return runEffectSequence(decisionLeaveReducer, state, actions);
}

function request(
  intent: LeaveIntent,
  unsavedCount = 2,
  at: DecisionScope = scope,
  requestId = "req-1",
): DecisionLeaveAction {
  return { kind: "request", requestId, intent, unsavedCount, scope: at };
}

const decisionSource = { kind: "decision-queue", nodeId: "n1" } as const;

/** One of every variant, so the guard cannot forget a new intent kind. */
const EVERY_INTENT: readonly LeaveIntent[] = [
  { kind: "closeStage" },
  { kind: "openGraph", graphId: "g2" },
  { kind: "openGraphInCanvas", graphId: "g2" },
  { kind: "addGraph" },
  { kind: "duplicateGraph", graphId: "g1" },
  { kind: "deleteGraph", graphId: "g1" },
  { kind: "openCall", nodeId: "n2", calleeGraphId: "g2" },
  { kind: "backFromCall" },
  { kind: "navigate", href: "/workspaces/w/projects/p2" },
  { kind: "showStep", nodeId: "n2" },
  { kind: "showFileUse", graphId: "g2" },
  { kind: "openSources", sources: [{ kind: "flow" }] },
  { kind: "openReview", nodeId: "n2", port: "out" },
  { kind: "openDecisionQueue", nodeId: "n2" },
  {
    kind: "startTableReview",
    source: { kind: "card", cardId: "c1" },
    artifact: {
      artifact_id: "art-1",
      artifact_type: "table.data",
      schema_version: 1,
    },
  },
  { kind: "openSavedView", viewId: "v1", keepsDecisionQueue: false },
  { kind: "resetSavedView", viewId: "v1", keepsDecisionQueue: false },
  { kind: "deleteSavedView", viewId: "v1", isActive: true },
  { kind: "duplicateSavedView", viewId: "v1", keepsDecisionQueue: false },
  { kind: "openBlankView" },
  { kind: "closePane", paneId: "pane-1", isDecisionPane: true },
  {
    kind: "replacePane",
    paneId: "pane-1",
    source: { kind: "flow" },
    isDecisionPane: true,
  },
  { kind: "followView", sessionId: "s1" },
  { kind: "adoptStageUrl", requestId: "r1", targetQueueNodeId: null },
];

describe("intentPreservesDecisions", () => {
  it("asks for every intent that takes the queue off the Stage", () => {
    for (const intent of EVERY_INTENT) {
      expect(
        intentPreservesDecisions(intent, scope),
        `${intent.kind} must be guarded`,
      ).toBe(false);
    }
  });

  it("bypasses the guard for queue-preserving view actions", () => {
    for (const kind of [
      "openSavedView",
      "resetSavedView",
      "duplicateSavedView",
    ] as const) {
      expect(
        intentPreservesDecisions(
          { kind, viewId: "v1", keepsDecisionQueue: true } as LeaveIntent,
          scope,
        ),
        kind,
      ).toBe(true);
    }
  });

  it("asks when deleting the active view but not an inactive one", () => {
    expect(
      intentPreservesDecisions(
        { kind: "deleteSavedView", viewId: "v1", isActive: true },
        scope,
      ),
    ).toBe(false);
    expect(
      intentPreservesDecisions(
        { kind: "deleteSavedView", viewId: "v1", isActive: false },
        scope,
      ),
    ).toBe(true);
  });

  it("asks about the decision pane, not an unrelated pane", () => {
    expect(
      intentPreservesDecisions(
        { kind: "closePane", paneId: "p", isDecisionPane: false },
        scope,
      ),
    ).toBe(true);
    expect(
      intentPreservesDecisions(
        {
          kind: "replacePane",
          paneId: "p",
          source: { kind: "decision-queue", nodeId: "n2" },
          isDecisionPane: false,
          keepsDecisionQueue: false,
        },
        scope,
      ),
    ).toBe(false);
    expect(
      intentPreservesDecisions(
        { kind: "adoptStageUrl", requestId: "r1", targetQueueNodeId: "n1" },
        scope,
      ),
    ).toBe(true);
    expect(
      intentPreservesDecisions(
        { kind: "adoptStageUrl", requestId: "r1", targetQueueNodeId: "n2" },
        scope,
      ),
    ).toBe(false);
    expect(
      intentPreservesDecisions(
        { kind: "closePane", paneId: "p", isDecisionPane: true },
        scope,
      ),
    ).toBe(false);
    expect(
      intentPreservesDecisions(
        {
          kind: "replacePane",
          paneId: "p",
          source: decisionSource,
          isDecisionPane: true,
        },
        scope,
      ),
    ).toBe(true);
    expect(
      intentPreservesDecisions(
        {
          kind: "replacePane",
          paneId: "p",
          source: { kind: "flow" },
          isDecisionPane: true,
        },
        scope,
      ),
    ).toBe(false);
    expect(
      intentPreservesDecisions(
        {
          kind: "replacePane",
          paneId: "p",
          source: { kind: "flow" },
          isDecisionPane: false,
        },
        scope,
      ),
    ).toBe(true);
  });

  it("reopening the same node's queue is not a leave", () => {
    expect(
      intentPreservesDecisions(
        { kind: "openDecisionQueue", nodeId: "n1" },
        scope,
      ),
    ).toBe(true);
    expect(
      intentPreservesDecisions(
        { kind: "openDecisionQueue", nodeId: "n2" },
        scope,
      ),
    ).toBe(false);
    expect(
      intentPreservesDecisions(
        { kind: "openDecisionQueue", nodeId: "n1" },
        otherScope,
      ),
    ).toBe(false);
  });
});

describe("decisionLeaveReducer", () => {
  it("executes immediately when nothing is unsaved", () => {
    const intent: LeaveIntent = { kind: "closeStage" };
    const { state, effects } = run(
      INITIAL_DECISION_LEAVE_STATE,
      request(intent, 0),
    );
    expect(state).toBe(INITIAL_DECISION_LEAVE_STATE);
    expect(effects).toEqual([{ kind: "execute", intent }]);
  });

  it("executes immediately for a queue-preserving intent", () => {
    const intent: LeaveIntent = {
      kind: "closePane",
      paneId: "p",
      isDecisionPane: false,
    };
    const { effects } = run(INITIAL_DECISION_LEAVE_STATE, request(intent));
    expect(effects).toEqual([{ kind: "execute", intent }]);
  });

  it("asks and holds the intent when edits are unsaved", () => {
    const intent: LeaveIntent = { kind: "closeStage" };
    const { state, effects } = run(
      INITIAL_DECISION_LEAVE_STATE,
      request(intent),
    );
    expect(state).toEqual({
      kind: "confirming",
      requestId: "req-1",
      scope,
      count: 2,
      intent,
    });
    expect(effects).toEqual([]);
  });

  it("executes the held intent exactly once on confirm", () => {
    const intent: LeaveIntent = { kind: "navigate", href: "/x" };
    const armed = run(INITIAL_DECISION_LEAVE_STATE, request(intent)).state;
    const once = run(armed, { kind: "confirm" });
    expect(once.state).toBe(INITIAL_DECISION_LEAVE_STATE);
    expect(once.effects).toEqual([{ kind: "execute", intent }]);
    const twice = run(once.state, { kind: "confirm" });
    expect(twice.effects).toEqual([]);
  });

  it("confirms only the request the id names", () => {
    const armed = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({ kind: "closeStage" }),
    ).state;
    const stale = run(armed, { kind: "confirm", requestId: "req-old" });
    expect(stale.state).toBe(armed);
    expect(stale.effects).toEqual([]);
    const fresh = run(armed, { kind: "confirm", requestId: "req-1" });
    expect(fresh.effects).toHaveLength(1);
  });

  it("cancel drops the intent without executing", () => {
    const armed = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({ kind: "closeStage" }),
    ).state;
    const { state, effects } = run(armed, { kind: "cancel" });
    expect(state).toBe(INITIAL_DECISION_LEAVE_STATE);
    expect(effects).toEqual([]);
  });

  it("refuses to silently replace an active confirmation", () => {
    const first: LeaveIntent = { kind: "closeStage" };
    const armed = run(INITIAL_DECISION_LEAVE_STATE, request(first)).state;
    const { state, effects } = run(armed, request({ kind: "openBlankView" }));
    expect(state).toBe(armed);
    expect(effects).toEqual([]);
    const done = run(state, { kind: "confirm" });
    expect(done.effects).toEqual([{ kind: "execute", intent: first }]);
  });

  it("invalidates a confirmation when the scope moves", () => {
    const armed = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({ kind: "closeStage" }),
    ).state;
    expect(
      run(armed, { kind: "scopeChanged", scope: otherScope }).state,
    ).toEqual(INITIAL_DECISION_LEAVE_STATE);
    const same = run(armed, { kind: "scopeChanged", scope });
    expect(same.state).toBe(armed);
  });

  it("invalidates a confirmation when the queue closes", () => {
    const armed = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({ kind: "closeStage" }),
    ).state;
    const { state, effects } = run(armed, { kind: "queueClosed" });
    expect(state).toBe(INITIAL_DECISION_LEAVE_STATE);
    expect(effects).toEqual([]);
  });

  it("dismisses when the person saves or discards while confirming", () => {
    const armed = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({ kind: "closeStage" }),
    ).state;
    for (const reason of ["saved", "discarded"] as const) {
      const { state, effects } = run(armed, {
        kind: "unsavedCountChanged",
        count: 0,
        reason,
      });
      expect(state).toBe(INITIAL_DECISION_LEAVE_STATE);
      expect(effects).toEqual([]);
    }
  });

  it("a cleanup report of 0 does NOT dismiss the confirmation", () => {
    // DecisionQueueBridge reports 0 from its effect cleanup when the
    // subscription re-subscribes. That is not the person clearing the queue.
    const armed = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({ kind: "closeStage" }),
    ).state;
    const { state } = run(armed, {
      kind: "unsavedCountChanged",
      count: 0,
      reason: "cleanup",
    });
    expect(state).toBe(armed);
  });

  it("keeps the confirmation and follows the live count on a new edit", () => {
    const armed = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({ kind: "closeStage" }),
    ).state;
    if (armed.kind !== "confirming") throw new Error("expected confirming");
    const { state } = run(armed, {
      kind: "unsavedCountChanged",
      count: 5,
      reason: "edit",
    });
    expect(state).toEqual({ ...armed, count: 5 });
  });

  it("ignores count reports while idle", () => {
    const { state } = run(INITIAL_DECISION_LEAVE_STATE, {
      kind: "unsavedCountChanged",
      count: 3,
      reason: "edit",
    });
    expect(state).toBe(INITIAL_DECISION_LEAVE_STATE);
  });

  it("asks once for every guarded intent through the reducer, too", () => {
    for (const intent of EVERY_INTENT) {
      const single = runEffectReducer(
        decisionLeaveReducer,
        INITIAL_DECISION_LEAVE_STATE,
        request(intent),
      );
      expect(
        single.state.kind,
        `${intent.kind} must open the confirmation`,
      ).toBe("confirming");
      expect(single.effects).toEqual([]);
    }
  });

  it("asks when replacing the decision pane with a DIFFERENT decision queue, and keeps identity on same-count edit", () => {
    const replacingWithOther = run(
      INITIAL_DECISION_LEAVE_STATE,
      request({
        kind: "replacePane",
        paneId: "p1",
        source: { kind: "decision-queue", nodeId: "n-other" },
        isDecisionPane: true,
      }),
    );
    expect(replacingWithOther.state.kind).toBe("confirming");
    expect(replacingWithOther.effects).toEqual([]);

    const sameCount = run(replacingWithOther.state, {
      kind: "unsavedCountChanged",
      count: 2,
      reason: "edit",
    });
    expect(sameCount.state).toBe(replacingWithOther.state);
  });
});
