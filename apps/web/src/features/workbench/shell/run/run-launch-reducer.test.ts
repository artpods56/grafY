import { describe, expect, it } from "vitest";

import type { NodeSpec } from "@/lib/api";
import {
  runEffectReducer,
  runEffectSequence,
} from "@/lib/state/effect-reducer";

import {
  INITIAL_RUN_LAUNCH_STATE,
  runLaunchReducer,
  type RunLaunchAction,
  type RunLaunchEffect,
  type RunLaunchState,
} from "./run-launch-reducer";
import type { AddKeyTarget, LargeRun } from "./run-launch-types";
import type { PreflightBlock, PreflightFix } from "./run-preflight";

const LARGE_RUN: LargeRun = { count: 80, engine: "Mistral OCR" };

function nodeSpec(): NodeSpec {
  return {
    pack_slugs: [],
    task_slugs: [],
    role: "operator",
    operator_id: "test.operator",
    operator_version: 1,
    plugin_slug: "test",
    origin: "builtin",
    title: "Vision OCR",
    description: "Vision OCR",
    catalog_visible: true,
    runnable: true,
    config_schema: {},
    input_schema: {},
    output_schema: {},
    inputs: [],
    outputs: [],
  };
}

function addKeyTarget(): AddKeyTarget {
  return {
    engineNodeId: "engine-1",
    engineTitle: "Vision OCR",
    secretName: "api_key",
    spec: nodeSpec(),
  };
}

function block(overrides: Partial<PreflightBlock> = {}): PreflightBlock {
  return {
    nodeId: "step-1",
    kind: "missing_input",
    sentence: "Connect an input.",
    fix: "step.show",
    ...overrides,
  };
}

function requestRun(
  overrides: Partial<Extract<RunLaunchAction, { kind: "requestRun" }>> = {},
): Extract<RunLaunchAction, { kind: "requestRun" }> {
  return {
    kind: "requestRun",
    enabled: true,
    isRunKind: true,
    hasBlockers: false,
    largeRun: null,
    compact: false,
    ...overrides,
  };
}

function fix(
  fixKind: PreflightFix,
  overrides: Partial<Extract<RunLaunchAction, { kind: "fixBlocker" }>> = {},
): Extract<RunLaunchAction, { kind: "fixBlocker" }> {
  return {
    kind: "fixBlocker",
    block: block({ fix: fixKind }),
    fix: fixKind,
    resolvedAddKeyTarget: null,
    compact: false,
    ...overrides,
  };
}

function step(state: RunLaunchState, action: RunLaunchAction) {
  return runEffectReducer(runLaunchReducer, state, action);
}

describe("runLaunchReducer", () => {
  describe("requestRun", () => {
    it("never interprets an empty explicit scope as running the entire graph", () => {
      const empty = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({ targetNodeIds: [] }),
      );
      expect(empty.effects).toEqual([]);
      const selected = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({ targetNodeIds: ["read", "filter"] }),
      );
      expect(selected.effects).toEqual([
        { kind: "runSelected", nodeIds: ["read", "filter"] },
      ]);
    });

    it("does nothing when Run is disabled", () => {
      const open: RunLaunchState = { kind: "preflight" };
      const result = step(
        open,
        requestRun({
          enabled: false,
          hasBlockers: true,
          largeRun: LARGE_RUN,
          compact: true,
        }),
      );
      expect(result.state).toBe(open);
      expect(result.effects).toEqual([]);
    });

    it("does nothing when the button is not a run", () => {
      const result = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({
          isRunKind: false,
          hasBlockers: true,
          largeRun: LARGE_RUN,
          compact: true,
        }),
      );
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual([]);
    });

    it("opens Before you run when something is blocked", () => {
      const desktop = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({ hasBlockers: true, largeRun: LARGE_RUN }),
      );
      expect(desktop.state).toEqual({ kind: "preflight" });
      expect(desktop.effects).toEqual([]);

      const compact = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({
          hasBlockers: true,
          largeRun: LARGE_RUN,
          compact: true,
        }),
      );
      expect(compact.state).toEqual({ kind: "preflight" });
      expect(compact.effects).toEqual<RunLaunchEffect[]>([
        { kind: "closeDiscovery" },
      ]);
    });

    it("asks before a large run", () => {
      const desktop = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({ largeRun: LARGE_RUN }),
      );
      expect(desktop.state).toEqual({
        kind: "confirmLargeRun",
        run: LARGE_RUN,
      });
      if (desktop.state.kind === "confirmLargeRun") {
        expect(desktop.state.run).toBe(LARGE_RUN);
      }
      expect(desktop.effects).toEqual([]);

      const unknown: LargeRun = { count: null, engine: "Mistral OCR" };
      const compact = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({ largeRun: unknown, compact: true }),
      );
      expect(compact.state).toEqual({
        kind: "confirmLargeRun",
        run: unknown,
      });
      expect(compact.effects).toEqual<RunLaunchEffect[]>([
        { kind: "closeDiscovery" },
      ]);
    });

    it("runs immediately when nothing blocks and the run is not large", () => {
      const idle = step(INITIAL_RUN_LAUNCH_STATE, requestRun());
      expect(idle.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(idle.effects).toEqual<RunLaunchEffect[]>([{ kind: "runAll" }]);

      const open = step({ kind: "preflight" }, requestRun());
      expect(open.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(open.effects).toEqual<RunLaunchEffect[]>([{ kind: "runAll" }]);
    });

    it("runs a whole Graph as that Graph, not as a list of its steps", () => {
      const result = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({ graphId: "invoices", targetNodeIds: ["read", "sum"] }),
      );

      expect(result.effects).toEqual<RunLaunchEffect[]>([
        { kind: "runGraph", graphId: "invoices" },
      ]);
    });
  });

  describe("requestRunReady", () => {
    it("does not submit a different group's ready steps from an open preflight", () => {
      const opened = step(
        INITIAL_RUN_LAUNCH_STATE,
        requestRun({ targetNodeIds: ["read", "filter"], hasBlockers: true }),
      );
      const changed = step(opened.state, {
        kind: "requestRunReady",
        targetNodeIds: ["other"],
        readyNodeIds: ["other"],
      });
      expect(changed.state.kind).toBe("idle");
      expect(changed.effects).toEqual([]);
    });

    it("runs the ready steps and closes the dialog", () => {
      const readyNodeIds = ["step-a", "step-b"];
      const result = step(
        { kind: "preflight" },
        { kind: "requestRunReady", readyNodeIds },
      );
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual<RunLaunchEffect[]>([
        { kind: "runSelected", nodeIds: ["step-a", "step-b"] },
      ]);
      const effect = result.effects[0];
      if (effect?.kind !== "runSelected") {
        throw new Error("expected runSelected");
      }
      expect(effect.nodeIds).not.toBe(readyNodeIds);
    });

    it("names the ready steps of a blocked Graph, never the whole Graph", () => {
      const scope = { graphId: "invoices", targetNodeIds: ["read", "sum"] };

      const result = step(
        { kind: "preflight", ...scope },
        { kind: "requestRunReady", ...scope, readyNodeIds: ["read"] },
      );

      expect(result.effects).toEqual<RunLaunchEffect[]>([
        { kind: "runSelected", nodeIds: ["read"] },
      ]);
    });

    it("closes the dialog without a run when nothing is ready", () => {
      const result = step(
        { kind: "preflight" },
        { kind: "requestRunReady", readyNodeIds: [] },
      );
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual([]);
    });
  });

  describe("fixBlocker", () => {
    const preflight: RunLaunchState = { kind: "preflight" };

    it("opens Add key when the blocker names an engine and a target", () => {
      const target = addKeyTarget();
      const desktop = step(
        preflight,
        fix("step.addKey", {
          block: block({
            kind: "missing_key",
            fix: "step.addKey",
            engineNodeId: "engine-1",
            secretName: "api_key",
          }),
          resolvedAddKeyTarget: target,
        }),
      );
      expect(desktop.state).toEqual({ kind: "addKey", target });
      if (desktop.state.kind === "addKey") {
        expect(desktop.state.target).toBe(target);
      }
      expect(desktop.effects).toEqual([]);

      const compact = step(
        preflight,
        fix("step.addKey", {
          block: block({
            kind: "missing_key",
            fix: "step.addKey",
            engineNodeId: "engine-1",
          }),
          resolvedAddKeyTarget: target,
          compact: true,
        }),
      );
      expect(compact.state).toEqual({ kind: "addKey", target });
      expect(compact.effects).toEqual<RunLaunchEffect[]>([
        { kind: "closeDiscovery" },
      ]);
    });

    it("closes when Add key has no resolved target", () => {
      const result = step(
        preflight,
        fix("step.addKey", {
          block: block({
            kind: "missing_key",
            fix: "step.addKey",
            engineNodeId: "engine-1",
          }),
          resolvedAddKeyTarget: null,
          compact: true,
        }),
      );
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual([]);
    });

    it("picks an engine, with the empty port when the blocker names one", () => {
      const withPort = step(
        preflight,
        fix("step.pickEngine", {
          block: block({
            kind: "missing_engine",
            fix: "step.pickEngine",
            portName: "engine",
          }),
        }),
      );
      expect(withPort.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(withPort.effects).toEqual<RunLaunchEffect[]>([
        { kind: "pickEngine", nodeId: "step-1", port: "engine" },
      ]);

      const withoutPort = step(
        preflight,
        fix("step.pickEngine", {
          block: block({
            kind: "missing_engine",
            fix: "step.pickEngine",
          }),
          compact: true,
        }),
      );
      expect(withoutPort.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(withoutPort.effects).toEqual<RunLaunchEffect[]>([
        { kind: "pickEngine", nodeId: "step-1" },
      ]);
    });

    it("focuses the step for show", () => {
      const result = step(
        preflight,
        fix("step.show", {
          block: block({ nodeId: "step-9", fix: "step.show" }),
        }),
      );
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual<RunLaunchEffect[]>([
        { kind: "focusStep", nodeId: "step-9" },
      ]);
    });
  });

  describe("confirmLargeRun", () => {
    const confirming: RunLaunchState = {
      kind: "confirmLargeRun",
      run: LARGE_RUN,
    };

    it("runs and closes when the confirm can still run", () => {
      const result = step(confirming, {
        kind: "confirmLargeRun",
        canRun: true,
      });
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual<RunLaunchEffect[]>([{ kind: "runAll" }]);
    });

    it("closes without a run when the confirm can no longer run", () => {
      const result = step(confirming, {
        kind: "confirmLargeRun",
        canRun: false,
      });
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual([]);
    });

    it("does nothing from idle", () => {
      const result = step(INITIAL_RUN_LAUNCH_STATE, {
        kind: "confirmLargeRun",
        canRun: true,
      });
      expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(result.effects).toEqual([]);
    });
  });

  describe("requestAddKey", () => {
    it("opens Add key from outside a launch, and from Before you run", () => {
      const target = addKeyTarget();
      const standalone = step(INITIAL_RUN_LAUNCH_STATE, {
        kind: "requestAddKey",
        target,
        compact: false,
      });
      expect(standalone.state).toEqual({ kind: "addKey", target });
      expect(standalone.effects).toEqual([]);

      const fromPreflight = step(
        { kind: "preflight" },
        { kind: "requestAddKey", target, compact: true },
      );
      expect(fromPreflight.state).toEqual({ kind: "addKey", target });
      expect(fromPreflight.effects).toEqual<RunLaunchEffect[]>([
        { kind: "closeDiscovery" },
      ]);
    });
  });

  describe("dismiss", () => {
    it("returns idle and keeps the initial state when already idle", () => {
      const alreadyIdle = step(INITIAL_RUN_LAUNCH_STATE, { kind: "dismiss" });
      expect(alreadyIdle.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(alreadyIdle.effects).toEqual([]);

      const otherIdle: RunLaunchState = { kind: "idle" };
      const preserved = step(otherIdle, { kind: "dismiss" });
      expect(preserved.state).toBe(otherIdle);

      const closed = step(
        { kind: "confirmLargeRun", run: LARGE_RUN },
        { kind: "dismiss" },
      );
      expect(closed.state).toBe(INITIAL_RUN_LAUNCH_STATE);
      expect(closed.effects).toEqual([]);
    });
  });

  it("walks Before you run, then Add key, then dismiss", () => {
    const target = addKeyTarget();
    const result = runEffectSequence(
      runLaunchReducer,
      INITIAL_RUN_LAUNCH_STATE,
      [
        requestRun({ hasBlockers: true, compact: true }),
        { kind: "requestAddKey", target, compact: false },
        { kind: "dismiss" },
      ],
    );
    expect(result.state).toBe(INITIAL_RUN_LAUNCH_STATE);
    expect(result.effects).toEqual<RunLaunchEffect[]>([
      { kind: "closeDiscovery" },
    ]);
  });
});
