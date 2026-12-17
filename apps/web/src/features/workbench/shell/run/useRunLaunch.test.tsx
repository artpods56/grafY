// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import type { NodeSpec } from "@/lib/api";

import type { WorkflowNode } from "../../authoring/types";
import { renderHook } from "../../test/renderHook";
import type { PreflightBlock } from "./run-preflight";
import { useRunLaunch, type UseRunLaunchInput } from "./useRunLaunch";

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
    runSelected: vi.fn(),
    focusStep: vi.fn(),
    pickEngine: vi.fn(),
    ...overrides,
  };
}

describe("useRunLaunch", () => {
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

    act(() => {
      hook.result.current.runReady();
    });
    expect(runSelected).toHaveBeenCalledWith(["step-1"]);
    expect(hook.result.current.state).toEqual({ kind: "idle" });
    await hook.unmount();
  });
});
