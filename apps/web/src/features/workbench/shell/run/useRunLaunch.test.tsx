// @vitest-environment jsdom

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeSpec } from "@/lib/api";

import type { WorkflowNode } from "../../authoring/types";
import { renderHook } from "../../test/renderHook";
import { button, cleanup, click, render } from "../dialogs/test-render";
import { LargeRunDialog } from "./LargeRunDialog";
import type { PreflightBlock } from "./run-preflight";
import { useRunLaunch, type UseRunLaunchInput } from "./useRunLaunch";

afterEach(cleanup);

const MISSING_KEY_BLOCK: PreflightBlock = {
  nodeId: "step-1",
  kind: "missing_key",
  sentence: "OpenAI needs an API key.",
  fix: "step.addKey",
  engineNodeId: "engine-1",
  secretName: "OPENAI_API_KEY",
};

const ENGINE_SPEC: NodeSpec = {
  kind: "builtin",
  operator_id: "llm.provider",
  operator_version: 1,
  title: "OpenAI",
  role: "provider",
  inputs: [],
  outputs: [],
  config_schema: {},
  secret_inputs: [{ name: "OPENAI_API_KEY", title: "API key", required: true }],
} as unknown as NodeSpec;

const ENGINE_NODE: WorkflowNode = {
  id: "engine-1",
  type: "workflowNode",
  position: { x: 0, y: 0 },
  data: {
    spec: ENGINE_SPEC,
    config: {},
    inputPlugs: [],
    artifactTypeBindings: {},
  },
} as unknown as WorkflowNode;

function baseInput(
  overrides: Partial<UseRunLaunchInput> = {},
): UseRunLaunchInput {
  return {
    definitionKey: "original main",
    nodes: [ENGINE_NODE],
    keys: {
      "engine-1": { kind: "missing", secretName: "OPENAI_API_KEY" },
    },
    model: { enabled: true, kind: "run" },
    preflight: { blocked: [], ready: ["step-1"] },
    largeRun: null,
    compact: false,
    closeDiscovery: vi.fn(),
    runAll: vi.fn(),
    runGraph: vi.fn(),
    runSelected: vi.fn(),
    focusStep: vi.fn(),
    pickEngine: vi.fn(),
    ...overrides,
  };
}

describe("useRunLaunch", () => {
  it("submits only the active group's targets, even when its confirmation closes synchronously", () => {
    const input = baseInput({
      targetNodeIds: ["read", "publish"],
      largeRun: { count: 80, engine: "OCR" },
    });
    function Harness() {
      const launch = useRunLaunch(input);
      return (
        <>
          <button onClick={launch.startRunFlow}>Run graph</button>
          <LargeRunDialog
            run={
              launch.state.kind === "confirmLargeRun" ? launch.state.run : null
            }
            onConfirm={launch.confirmLargeRun}
            onOpenChange={(open) => {
              if (!open) launch.dismiss();
            }}
          />
        </>
      );
    }
    render(<Harness />);
    click(button("Run graph"));
    expect(input.runSelected).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Process 80 items with OCR?");
    click(button("Run"));
    expect(input.runSelected).toHaveBeenCalledExactlyOnceWith([
      "read",
      "publish",
    ]);
    expect(input.runAll).not.toHaveBeenCalled();
  });

  it("keeps a whole-canvas repeat distinct from a graph, including its own preflight and cost", async () => {
    const input = baseInput({
      targetNodeIds: ["local"],
      allRun: {
        model: { kind: "run", enabled: true },
        preflight: { blocked: [MISSING_KEY_BLOCK], ready: ["local", "batch"] },
        largeRun: { count: 80, engine: "OCR" },
      },
    });
    const hook = await renderHook(useRunLaunch, input);
    act(() => hook.result.current.startRunFlow());
    expect(input.runSelected).toHaveBeenCalledExactlyOnceWith(["local"]);
    act(() => hook.result.current.startRunAll());
    expect(hook.result.current.state.kind).toBe("preflight");
    expect(hook.result.current.preflight).toBe(input.allRun?.preflight);
    act(() => hook.result.current.runReady());
    expect(hook.result.current.state.kind).toBe("confirmLargeRun");
    expect(input.runSelected).toHaveBeenCalledOnce();
    act(() => hook.result.current.confirmLargeRun());
    expect(input.runSelected).toHaveBeenLastCalledWith(["local", "batch"]);
    expect(input.runAll).not.toHaveBeenCalled();
  });

  it("cannot confirm a different graph, all steps or a changed batch using an earlier confirmation", async () => {
    const input = baseInput({
      targetNodeIds: ["read"],
      largeRun: { count: 80, engine: "OCR" },
    });
    const hook = await renderHook(useRunLaunch, input);
    for (const change of [
      { targetNodeIds: ["other"] },
      { targetNodeIds: null },
      { largeRun: { count: 120, engine: "OCR" } },
      { model: { kind: "disabled", enabled: false } },
      { preflight: { blocked: [MISSING_KEY_BLOCK], ready: [] } },
    ]) {
      await hook.rerender(input);
      act(() => hook.result.current.startRunFlow());
      await hook.rerender({ ...input, ...change });
      act(() => hook.result.current.confirmLargeRun());
      expect(hook.result.current.state.kind).toBe("idle");
    }
    expect(input.runSelected).not.toHaveBeenCalled();
    expect(input.runAll).not.toHaveBeenCalled();
  });

  it("opens preflight when blocked, transitions cleanly to addKey on fixBlocker, and closes discovery on compact", async () => {
    const closeDiscovery = vi.fn();
    const hook = await renderHook(
      useRunLaunch,
      baseInput({
        compact: true,
        closeDiscovery,
        preflight: {
          blocked: [MISSING_KEY_BLOCK],
          ready: ["step-2"],
        },
      }),
    );

    act(() => {
      hook.result.current.startRunFlow();
    });
    expect(hook.result.current.state).toEqual({ kind: "preflight" });
    expect(closeDiscovery).toHaveBeenCalledTimes(1);

    act(() => {
      hook.result.current.fixBlocker(MISSING_KEY_BLOCK, "step.addKey");
    });
    expect(hook.result.current.state).toEqual({
      kind: "addKey",
      target: {
        engineNodeId: "engine-1",
        engineTitle: "OpenAI",
        secretName: "OPENAI_API_KEY",
        spec: ENGINE_SPEC,
      },
    });
    expect(closeDiscovery).toHaveBeenCalledTimes(2);

    act(() => {
      hook.result.current.dismiss();
    });
    expect(hook.result.current.state).toEqual({ kind: "idle" });
    await hook.unmount();
  });

  it("drops a pending header approval when a copied project reuses every target id", async () => {
    const input = baseInput({
      targetNodeIds: ["read"],
      largeRun: { count: 80, engine: "OCR" },
    });
    const hook = await renderHook(useRunLaunch, input);
    act(() => hook.result.current.startRunFlow());
    expect(hook.result.current.state.kind).toBe("confirmLargeRun");
    const confirm = hook.result.current.confirmLargeRun;
    await hook.rerender({ ...input, definitionKey: "other main" });
    expect(hook.result.current.state.kind).toBe("idle");
    act(confirm);
    expect(input.runSelected).not.toHaveBeenCalled();
    expect(input.runAll).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it("gates large-run confirmation and invokes runAll on confirm", async () => {
    const runAll = vi.fn();
    const hook = await renderHook(
      useRunLaunch,
      baseInput({
        largeRun: { count: 120, engine: "OpenAI" },
        runAll,
      }),
    );

    act(() => {
      hook.result.current.startRunFlow();
    });
    expect(hook.result.current.state).toEqual({
      kind: "confirmLargeRun",
      run: { count: 120, engine: "OpenAI" },
    });
    expect(runAll).not.toHaveBeenCalled();

    act(() => {
      hook.result.current.confirmLargeRun();
    });
    expect(runAll).toHaveBeenCalledTimes(1);
    expect(hook.result.current.state).toEqual({ kind: "idle" });
    await hook.unmount();
  });

  it("resolves fallback secret name from engine spec in openAddKey and runs ready steps", async () => {
    const runSelected = vi.fn();
    const hook = await renderHook(
      useRunLaunch,
      baseInput({
        keys: { "engine-1": { kind: "configured" } },
        preflight: { blocked: [MISSING_KEY_BLOCK], ready: ["step-1"] },
        runSelected,
      }),
    );

    act(() => {
      hook.result.current.openAddKey("engine-1");
    });
    expect(hook.result.current.state).toMatchObject({
      kind: "addKey",
      target: { engineNodeId: "engine-1", secretName: "OPENAI_API_KEY" },
    });

    act(() => hook.result.current.dismiss());
    act(() => hook.result.current.startRunFlow());
    act(() => {
      hook.result.current.runReady();
    });
    expect(runSelected).toHaveBeenCalledWith(["step-1"]);
    expect(hook.result.current.state).toEqual({ kind: "idle" });
    await hook.unmount();
  });
});
