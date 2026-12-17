// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { renderHook } from "../../test/renderHook";
import type { LeaveIntent } from "./decision-leave-reducer";
import {
  useDecisionLeave,
  type UseDecisionLeaveInput,
} from "./useDecisionLeave";

describe("useDecisionLeave", () => {
  function baseInput(
    overrides: Partial<UseDecisionLeaveInput> = {},
  ): UseDecisionLeaveInput {
    return {
      scope: { projectId: "p1", graphId: "g1", nodeId: "n1" },
      onExecute: vi.fn(),
      ...overrides,
    };
  }

  it("executes immediately when clean, asks when dirty, and executes once on confirm", async () => {
    const onExecute = vi.fn();
    const hook = await renderHook(useDecisionLeave, baseInput({ onExecute }));

    act(() => {
      hook.result.current.request({ kind: "closeStage" });
    });
    expect(onExecute).toHaveBeenCalledTimes(1);
    expect(onExecute).toHaveBeenLastCalledWith({ kind: "closeStage" });

    act(() => {
      hook.result.current.reportUnsavedCount(3, "live");
      hook.result.current.request({ kind: "openGraph", graphId: "g2" });
    });
    expect(onExecute).toHaveBeenCalledTimes(1);
    expect(hook.result.current.state).toMatchObject({
      kind: "confirming",
      count: 3,
      intent: { kind: "openGraph", graphId: "g2" },
    });

    // A cleanup-0 report while confirming must NOT dismiss the prompt.
    act(() => {
      hook.result.current.reportUnsavedCount(0, "cleanup");
    });
    expect(hook.result.current.state.kind).toBe("confirming");

    // A second request cannot overwrite the open prompt.
    act(() => {
      hook.result.current.request({ kind: "closeStage" });
    });
    expect(hook.result.current.state).toMatchObject({
      kind: "confirming",
      intent: { kind: "openGraph", graphId: "g2" },
    });

    act(() => {
      hook.result.current.confirm();
      hook.result.current.confirm();
    });
    expect(onExecute).toHaveBeenCalledTimes(2);
    expect(onExecute).toHaveBeenLastCalledWith({
      kind: "openGraph",
      graphId: "g2",
    });
    expect(hook.result.current.state).toEqual({ kind: "idle" });
    await hook.unmount();
  });

  it("invalidates a pending confirmation when scope changes or the queue closes", async () => {
    const onExecute = vi.fn();
    const initial = baseInput({ onExecute });
    const hook = await renderHook(useDecisionLeave, initial);

    act(() => {
      hook.result.current.reportUnsavedCount(2, "live");
      hook.result.current.request({
        kind: "showFileUse",
        graphId: "g2",
        nodeId: "target-1",
      });
    });
    expect(hook.result.current.state.kind).toBe("confirming");

    await hook.rerender({
      ...initial,
      scope: { projectId: "p1", graphId: "g2", nodeId: "n1" },
    });
    expect(hook.result.current.state).toEqual({ kind: "idle" });
    expect(onExecute).not.toHaveBeenCalled();

    // Re-arm and close queue.
    act(() => {
      hook.result.current.reportUnsavedCount(1, "live");
      hook.result.current.request({ kind: "closeStage" });
    });
    expect(hook.result.current.state.kind).toBe("confirming");

    await hook.rerender({
      ...initial,
      scope: { projectId: "p1", graphId: "g2", nodeId: null },
    });
    expect(hook.result.current.state).toEqual({ kind: "idle" });
    expect(hook.result.current.unsavedCount).toBe(0);
    await hook.unmount();
  });

  it("bypasses confirmation for intents that preserve the active decision queue", async () => {
    const executed: LeaveIntent[] = [];
    const hook = await renderHook(
      useDecisionLeave,
      baseInput({ onExecute: (intent) => executed.push(intent) }),
    );

    act(() => {
      hook.result.current.reportUnsavedCount(4, "live");
      hook.result.current.request({
        kind: "openSavedView",
        viewId: "v1",
        keepsDecisionQueue: true,
      });
      hook.result.current.request({
        kind: "closePane",
        paneId: "companion",
        isDecisionPane: false,
      });
    });

    expect(hook.result.current.state).toEqual({ kind: "idle" });
    expect(executed).toEqual([
      { kind: "openSavedView", viewId: "v1", keepsDecisionQueue: true },
      { kind: "closePane", paneId: "companion", isDecisionPane: false },
    ]);
    await hook.unmount();
  });
});
