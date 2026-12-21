import { describe, expect, it } from "vitest";

import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import {
  INITIAL_DECISION_REFRESH_STATE,
  decisionRefreshReducer,
  resolveLiveDecisionRefreshTargets,
  type DecisionRefreshAction,
  type DecisionRefreshEffect,
  type DecisionRefreshEnvironment,
  type DecisionRefreshState,
} from "./decision-refresh-reducer";

function env(
  overrides: Partial<DecisionRefreshEnvironment> = {},
): DecisionRefreshEnvironment {
  return {
    projectId: "p1",
    graphId: "g1",
    activeQueueNodeId: "n1",
    headRoomEpoch: "epoch-1",
    headSequence: 10,
    headDecisionsArtifactId: "art-1",
    hasPendingCommands: false,
    canRunSavedGraph: true,
    refreshBusy: false,
    downstreamAllCheap: true,
    downstreamTargets: ["b", "c"],
    ...overrides,
  };
}

type ConfirmedFields = Omit<
  Extract<DecisionRefreshAction, { kind: "commitConfirmed" }>,
  "env"
>;

function confirmed(
  overrides: Partial<ConfirmedFields> & {
    env?: Partial<DecisionRefreshEnvironment>;
  } = {},
): DecisionRefreshAction {
  const { env: envOverrides, ...rest } = overrides;
  return {
    kind: "commitConfirmed",
    operationId: "op-1",
    projectId: "p1",
    graphId: "g1",
    nodeId: "n1",
    artifactId: "art-1",
    confirmedRoomEpoch: "epoch-1",
    confirmedSequence: 10,
    targets: ["b", "c"],
    env: env(envOverrides),
    ...rest,
  };
}

function run(
  state: DecisionRefreshState,
  ...actions: DecisionRefreshAction[]
): {
  state: DecisionRefreshState;
  effects: readonly DecisionRefreshEffect[];
} {
  return runEffectSequence(decisionRefreshReducer, state, actions);
}

const effect = (
  nodeIds: readonly string[],
  overrides: Partial<DecisionRefreshEffect> = {},
): DecisionRefreshEffect => ({
  kind: "runSelected",
  operationId: "op-1",
  projectId: "p1",
  graphId: "g1",
  nodeId: "n1",
  artifactId: "art-1",
  confirmedRoomEpoch: "epoch-1",
  confirmedSequence: 10,
  nodeIds,
  ...overrides,
});

describe("decisionRefreshReducer", () => {
  it("launches immediately when the head and the room are already ready", () => {
    const { state, effects } = run(INITIAL_DECISION_REFRESH_STATE, confirmed());
    expect(state).toEqual(INITIAL_DECISION_REFRESH_STATE);
    expect(effects).toEqual([effect(["b", "c"])]);
  });

  it("fires once for a local draft with no confirmed sequence", () => {
    const { effects } = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({
        confirmedRoomEpoch: null,
        confirmedSequence: null,
        env: { headRoomEpoch: null, headSequence: null },
      }),
    );
    expect(effects).toEqual([
      effect(["b", "c"], {
        confirmedRoomEpoch: null,
        confirmedSequence: null,
      }),
    ]);
  });

  it("waits while the room still has pending commands", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { hasPendingCommands: true } }),
    );
    expect(armed.state.kind).toBe("waiting");
    expect(armed.effects).toEqual([]);

    const fired = run(armed.state, {
      kind: "environmentChanged",
      env: env({ hasPendingCommands: false }),
    });
    expect(fired.effects).toEqual([effect(["b", "c"])]);
    expect(fired.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
  });

  it("waits while the refresh targets are busy", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    );
    expect(armed.state.kind).toBe("waiting");
    const fired = run(armed.state, {
      kind: "environmentChanged",
      env: env({ refreshBusy: false }),
    });
    expect(fired.effects).toEqual([effect(["b", "c"])]);
  });

  it("waits until the head sequence reaches the confirmed sequence", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ confirmedSequence: 12, env: { headSequence: 10 } }),
    );
    expect(armed.state.kind).toBe("waiting");

    const still = run(armed.state, {
      kind: "environmentChanged",
      env: env({ headSequence: 11 }),
    });
    expect(still.state.kind).toBe("waiting");
    expect(still.effects).toEqual([]);

    const fired = run(still.state, {
      kind: "environmentChanged",
      env: env({ headSequence: 12 }),
    });
    expect(fired.effects).toEqual([
      effect(["b", "c"], { confirmedSequence: 12 }),
    ]);
  });

  it("waits until the head carries the committed decisions artifact", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { headDecisionsArtifactId: "art-old" } }),
    );
    expect(armed.state.kind).toBe("waiting");

    const fired = run(armed.state, {
      kind: "environmentChanged",
      env: env({ headDecisionsArtifactId: "art-1" }),
    });
    expect(fired.effects).toEqual([effect(["b", "c"])]);
  });

  it("also waits while the graph cannot run yet", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { canRunSavedGraph: false } }),
    );
    expect(armed.state.kind).toBe("waiting");
    const fired = run(armed.state, {
      kind: "environmentChanged",
      env: env({ canRunSavedGraph: true }),
    });
    expect(fired.effects).toEqual([effect(["b", "c"])]);
  });

  it("fires exactly once: a later environmentChanged does not re-run", () => {
    const { state, effects } = run(INITIAL_DECISION_REFRESH_STATE, confirmed());
    expect(effects).toHaveLength(1);
    const again = run(state, { kind: "environmentChanged", env: env() });
    expect(again.effects).toEqual([]);
    expect(again.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
  });

  it("runs the current validated cheap targets, not the ones armed at commit", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    ).state;
    const fired = run(armed, {
      kind: "environmentChanged",
      env: env({ refreshBusy: false, downstreamTargets: ["x"] }),
    });
    expect(fired.effects).toEqual([effect(["x"])]);
  });

  it("cancels on commitRejected for the pending operation", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    ).state;
    const { state, effects } = run(armed, {
      kind: "commitRejected",
      operationId: "op-1",
    });
    expect(state).toEqual(INITIAL_DECISION_REFRESH_STATE);
    expect(effects).toEqual([]);
  });

  it("leaves a different operation's request alone on commitRejected", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    ).state;
    const { state } = run(armed, {
      kind: "commitRejected",
      operationId: "op-other",
    });
    expect(state).toBe(armed);
  });

  it("cancels on queueClosed and on scopeChanged", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    ).state;
    expect(run(armed, { kind: "queueClosed" }).state).toEqual(
      INITIAL_DECISION_REFRESH_STATE,
    );
    const closed = run(armed, {
      kind: "scopeChanged",
      projectId: "p2",
      graphId: "g1",
    });
    expect(closed.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
    expect(closed.effects).toEqual([]);
  });

  it("invalidates when the environment moves the graph or the queue node", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    ).state;
    for (const next of [
      env({ refreshBusy: false, graphId: "g2" }),
      env({ refreshBusy: false, activeQueueNodeId: "other" }),
      env({ refreshBusy: false, activeQueueNodeId: null }),
    ]) {
      const moved = run(armed, { kind: "environmentChanged", env: next });
      expect(moved.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
      expect(moved.effects).toEqual([]);
    }
  });

  it("invalidates when downstream turns expensive or empty", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    ).state;
    const expensive = run(armed, {
      kind: "environmentChanged",
      env: env({ refreshBusy: false, downstreamAllCheap: false }),
    });
    expect(expensive.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
    const empty = run(armed, {
      kind: "environmentChanged",
      env: env({ refreshBusy: false, downstreamTargets: [] }),
    });
    expect(empty.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
    expect(empty.effects).toEqual([]);
  });

  it("never arms on a commit whose identity does not match the room", () => {
    for (const bad of [
      confirmed({ targets: [] }),
      confirmed({ projectId: "p2" }),
      confirmed({ graphId: "g2" }),
      confirmed({ nodeId: "n2" }),
      confirmed({ env: { downstreamAllCheap: false } }),
    ]) {
      const { state, effects } = run(INITIAL_DECISION_REFRESH_STATE, bad);
      expect(state).toEqual(INITIAL_DECISION_REFRESH_STATE);
      expect(effects).toEqual([]);
    }
  });

  it("a newer save replaces the earlier waiting request", () => {
    const first = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ operationId: "op-1", env: { refreshBusy: true } }),
    ).state;
    const replaced = run(first, confirmed({ operationId: "op-2" }));
    expect(replaced.effects).toEqual([
      effect(["b", "c"], { operationId: "op-2" }),
    ]);
    expect(replaced.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
  });

  it("ignores environment changes while idle", () => {
    const { state, effects } = run(INITIAL_DECISION_REFRESH_STATE, {
      kind: "environmentChanged",
      env: env(),
    });
    expect(state).toBe(INITIAL_DECISION_REFRESH_STATE);
    expect(effects).toEqual([]);
  });

  it("runEffectReducer collects effects in order across a sequence", () => {
    const single = runEffectReducer(
      decisionRefreshReducer,
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    );
    expect(single.state.kind).toBe("waiting");
    expect(single.effects).toEqual([]);
  });

  it("invalidates a waiting refresh if the room epoch resets before readiness", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({
        confirmedRoomEpoch: "epoch-1",
        confirmedSequence: 10,
        env: { refreshBusy: true, headRoomEpoch: "epoch-1", headSequence: 10 },
      }),
    ).state;
    const reset = run(armed, {
      kind: "environmentChanged",
      env: env({
        refreshBusy: false,
        headRoomEpoch: "epoch-2",
        headSequence: 10,
      }),
    });
    expect(reset.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
    expect(reset.effects).toEqual([]);
  });

  it("keeps state reference identity when environmentChanged stays waiting and ignores same-scope scopeChanged", () => {
    const armed = run(
      INITIAL_DECISION_REFRESH_STATE,
      confirmed({ env: { refreshBusy: true } }),
    ).state;
    const stillWaiting = run(armed, {
      kind: "environmentChanged",
      env: env({ refreshBusy: true, hasPendingCommands: true }),
    });
    expect(stillWaiting.state).toBe(armed);
    expect(stillWaiting.effects).toEqual([]);

    const sameScope = run(armed, {
      kind: "scopeChanged",
      projectId: "p1",
      graphId: "g1",
    });
    expect(sameScope.state).toBe(armed);

    const movedScope = run(armed, {
      kind: "scopeChanged",
      projectId: "p1",
      graphId: "g2",
    });
    expect(movedScope.state).toEqual(INITIAL_DECISION_REFRESH_STATE);
  });

  it("resolveLiveDecisionRefreshTargets re-validates effect identity and returns live targets", () => {
    const queued = effect(["b", "c"]);
    expect(
      resolveLiveDecisionRefreshTargets(
        queued,
        env({ downstreamTargets: ["b", "d"] }),
      ),
    ).toEqual(["b", "d"]);

    for (const stale of [
      env({ graphId: "g2" }),
      env({ projectId: "p2" }),
      env({ activeQueueNodeId: "n2" }),
      env({ headRoomEpoch: "epoch-2" }),
      env({ headSequence: 9 }),
      env({ headDecisionsArtifactId: "art-other" }),
      env({ downstreamAllCheap: false }),
      env({ downstreamTargets: [] }),
      env({ hasPendingCommands: true }),
      env({ refreshBusy: true }),
      env({ canRunSavedGraph: false }),
    ]) {
      expect(resolveLiveDecisionRefreshTargets(queued, stale)).toBeNull();
    }
  });
});
