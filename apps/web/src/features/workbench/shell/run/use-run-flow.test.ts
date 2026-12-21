// @vitest-environment jsdom

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import type { NodeSpec, SavedGraphOrigin } from "@/lib/api";
import {
  createWorkflowNodeData,
  type WorkflowNode,
} from "../../authoring/types";
import type { RoomInstanceState } from "../../collaboration";
import { renderHook } from "../../test/renderHook";
import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../../test-fixtures";
import { useRunFlow, type RunFlowInput } from "./use-run-flow";
import { useRunLaunch } from "./useRunLaunch";

const document = artifactPortFixture({ name: "document", direction: "input" });
const service = {
  name: "engine",
  service_contracts: [{ id: "ocr.document", version: 1 }],
} as const;

function step(id: string, options: Partial<NodeSpec> = {}): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(
      nodeSpecFixture({ operator_id: id, ...options }),
    ),
  };
}

function instance(
  node_id: string,
  state: RoomInstanceState["state"],
): RoomInstanceState {
  return {
    project_id: "project",
    graph_id: "main",
    call_path: [],
    map_index: null,
    node_id,
    state,
    fingerprint: "key",
    last_result_fingerprint: state === "fresh" ? "key" : null,
    error: null,
    error_code: state === "failed" ? "items_failed" : null,
  };
}

function input(nodeIds: string[] | null): RunFlowInput {
  return {
    activeGraph: nodeIds && { title: "Invoices", nodeIds },
    nodes: [
      step("source"),
      step("engine", {
        title: "OCR",
        outputs: [servicePortFixture({ ...service, direction: "output" })],
      }),
      step("read", {
        inputs: [
          document,
          servicePortFixture({ ...service, direction: "input" }),
        ],
      }),
      step("summary", { inputs: [document] }),
      step("other", { inputs: [document] }),
    ],
    edges: [
      {
        id: "in",
        source: "source",
        sourcePort: "out",
        target: "read",
        targetPort: "document",
      },
      {
        id: "ocr",
        source: "engine",
        sourcePort: "engine",
        target: "read",
        targetPort: "engine",
      },
      {
        id: "out",
        source: "read",
        sourcePort: "out",
        target: "summary",
        targetPort: "document",
      },
    ],
    instanceStates: {
      source: instance("source", "fresh"),
      read: instance("read", "stale"),
      summary: instance("summary", "stale"),
      other: instance("other", "failed"),
    },
    origins: [],
    savedNodes: null,
    nodeSecretStatuses: {},
    surfaceById: {
      source: {
        kind: "artifact",
        previewKind: "pdf",
        artifactTypeId: "pdf",
        typeLabel: "PDF",
        itemCount: 70,
      },
    },
    activeRuns: [],
    ownRunId: null,
    running: false,
    stopping: false,
    progressSnapshot: [],
    canStart: true,
    draft: false,
    canRunNow: true,
  };
}

function files(count: number) {
  const type = { artifact_type: "file.jpeg", schema_version: 1 };
  return {
    ...type,
    item_refs: Array.from({ length: count }, (_, index) => ({
      ...type,
      artifact_id: String(index),
      content_hash: null,
    })),
    ordered: true,
    index_key: "order_index",
  };
}

const group = {
  kind: "named",
  id: "frame",
  title: "Invoices",
  nodeIds: ["engine", "read", "summary"],
} as const;
const target = {
  definitionKey: "main",
  groupId: group.id,
  nodeIds: group.nodeIds,
};

function libraryBatch(
  count: number,
  mode: SavedGraphOrigin["collection_mode"] = "map",
): RunFlowInput {
  const base = input(["source"]);
  const origin: SavedGraphOrigin = {
    id: "images",
    to_node: "read",
    to_port: "document",
    to_plug: null,
    conversion_path: [],
    value: files(count),
    collection_mode: mode,
    source_card_ids: Array.from({ length: count }, () => "stack"),
  };
  return {
    ...base,
    edges: base.edges.filter((edge) => edge.id !== "in"),
    origins: [origin],
    surfaceById: {},
    canvas: { definitionKey: "main", groups: [group] },
  };
}

function launchHarness() {
  const actions = {
    runSelected: vi.fn(),
    runAll: vi.fn(),
    focusStep: vi.fn(),
    pickEngine: vi.fn(),
    closeDiscovery: vi.fn(),
  };
  function useHarness(props: RunFlowInput) {
    const flow = useRunFlow(props);
    const launch = useRunLaunch({
      definitionKey: props.canvas?.definitionKey ?? null,
      ...flow,
      ...actions,
      nodes: props.nodes,
      compact: false,
    });
    return { flow, launch };
  }
  return { actions, useHarness };
}

describe("active graph run plan", () => {
  it.each([49, 50, 130])(
    "uses persisted mapped origin lengths for %i files, including unmounted source cards",
    async (count) => {
      const props = libraryBatch(count);
      const hook = await renderHook(useRunFlow, props);
      const expected = count >= 50 ? { engine: "OCR", count } : null;
      expect(hook.result.current.largeRun).toBeNull();
      expect(hook.result.current.allRun.largeRun).toEqual(expected);
      expect(hook.result.current.planForGraph(target)?.largeRun).toEqual(
        expected,
      );
      await hook.rerender({ ...props, activeGraph: group });
      expect(hook.result.current.largeRun).toEqual(expected);
      expect(hook.result.current.planForGraph(target)?.preflight).toEqual(
        hook.result.current.preflight,
      );
    },
  );

  it("does not charge a direct list as one operation per item", async () => {
    const hook = await renderHook(useRunFlow, libraryBatch(85, "direct"));
    expect(hook.result.current.planForGraph(target)?.largeRun).toBeNull();
    expect(hook.result.current.allRun.largeRun).toBeNull();
  });

  it("reads a mapped upstream port's actual stored sequence without a mounted preview", async () => {
    const props = input(["read"]);
    const value = files(62);
    const run = {
      node_id: "source",
      status: "succeeded" as const,
      created_at: null,
      error: null,
      result_fingerprint: "result",
      outputs: [
        {
          port: "out",
          kind: "sequence" as const,
          value,
          artifacts: value.item_refs,
        },
      ],
    };
    const mapped: RunFlowInput = {
      ...props,
      surfaceById: {},
      nodes: props.nodes.map((node) =>
        node.id === "source" ? { ...node, data: { ...node.data, run } } : node,
      ),
      edges: props.edges.map((edge) =>
        edge.id === "in"
          ? { ...edge, data: { enabled: true, collectionMode: "map" } }
          : edge,
      ),
    };
    const hook = await renderHook(useRunFlow, mapped);
    expect(hook.result.current.largeRun).toEqual({ engine: "OCR", count: 62 });
    await hook.rerender({
      ...mapped,
      edges: mapped.edges.map((edge) =>
        edge.id === "in"
          ? { ...edge, data: { enabled: true, collectionMode: "direct" } }
          : edge,
      ),
    });
    expect(hook.result.current.largeRun).toBeNull();
  });

  it("checks an inactive graph's missing engine without borrowing the active or global plan", async () => {
    const props = libraryBatch(70);
    const { useHarness, actions } = launchHarness();
    const hook = await renderHook(useHarness, {
      ...props,
      edges: props.edges.filter((edge) => edge.id !== "ocr"),
    });
    act(() => hook.result.current.launch.startGraph(target));
    const { launch, flow } = hook.result.current;
    expect(flow.targetNodeIds).toEqual(["source"]);
    expect(launch.state.kind).toBe("preflight");
    expect(launch.preflight.ready).toEqual([]);
    expect(launch.preflight.blocked).toMatchObject([
      { nodeId: "read", kind: "missing_engine" },
      { nodeId: "summary", kind: "upstream" },
    ]);
    act(() =>
      launch.fixBlocker(launch.preflight.blocked[0]!, "step.pickEngine"),
    );
    expect(actions.pickEngine).toHaveBeenCalledExactlyOnceWith(
      "read",
      "engine",
    );
    expect(actions.runSelected).not.toHaveBeenCalled();
    expect(actions.runAll).not.toHaveBeenCalled();
  });

  it("keeps the explicit graph through preflight and batch confirmation when the selection changes", async () => {
    const expanded = { ...group, nodeIds: [...group.nodeIds, "other"] };
    const props = {
      ...libraryBatch(50),
      canvas: { definitionKey: "main", groups: [expanded] },
    };
    const { useHarness, actions } = launchHarness();
    const hook = await renderHook(useHarness, props);
    act(() =>
      hook.result.current.launch.startGraph({
        ...target,
        nodeIds: expanded.nodeIds,
      }),
    );
    expect(hook.result.current.launch.state.kind).toBe("preflight");
    expect(hook.result.current.launch.preflight.ready).toEqual([
      "read",
      "summary",
    ]);
    act(() => hook.result.current.launch.runReady());
    expect(hook.result.current.launch.state).toMatchObject({
      kind: "confirmLargeRun",
      run: { engine: "OCR", count: 50 },
    });
    expect(actions.runSelected).not.toHaveBeenCalled();
    await hook.rerender({ ...props, activeGraph: null });
    act(() => hook.result.current.launch.confirmLargeRun());
    expect(actions.runSelected).toHaveBeenCalledExactlyOnceWith([
      "read",
      "summary",
    ]);
    expect(actions.runAll).not.toHaveBeenCalled();
  });

  it("keeps a pending graph confirmation when a shortcut requests another scope", async () => {
    const { useHarness, actions } = launchHarness();
    const hook = await renderHook(useHarness, libraryBatch(50));
    act(() => hook.result.current.launch.startGraph(target));
    const pending = hook.result.current.launch.state;
    expect(pending.kind).toBe("confirmLargeRun");
    act(() => hook.result.current.launch.startRunFlow());
    act(() => hook.result.current.launch.startRunAll());
    expect(hook.result.current.launch.state).toBe(pending);
    expect(actions.runSelected).not.toHaveBeenCalled();
    expect(actions.runAll).not.toHaveBeenCalled();
    act(() => hook.result.current.launch.confirmLargeRun());
    expect(actions.runSelected).toHaveBeenCalledExactlyOnceWith([
      "read",
      "summary",
    ]);
  });

  it("cannot reuse a stale zone action or confirmation after changing definitions, members or cost", async () => {
    const props = libraryBatch(50);
    const { useHarness, actions } = launchHarness();
    const hook = await renderHook(useHarness, props);
    const start = hook.result.current.launch.startGraph;
    for (const change of [
      { canvas: { definitionKey: "copy", groups: [group] } },
      { canvas: { definitionKey: "main", groups: [] } },
      {
        canvas: {
          definitionKey: "main",
          groups: [{ ...group, nodeIds: ["engine", "read", "other"] }],
        },
      },
      { nodes: props.nodes.filter((node) => node.id !== "summary") },
      { canStart: false },
      { canRunNow: false },
      libraryBatch(100),
    ]) {
      await hook.rerender(props);
      act(() => start(target));
      expect(hook.result.current.launch.state.kind).toBe("confirmLargeRun");
      const confirm = hook.result.current.launch.confirmLargeRun;
      await hook.rerender({ ...props, ...change });
      act(() => confirm());
      expect(hook.result.current.launch.state.kind).toBe("idle");
    }
    await hook.rerender({
      ...props,
      canvas: { definitionKey: "main", groups: [] },
    });
    act(() => start(target));
    expect(hook.result.current.launch.state.kind).toBe("idle");
    expect(actions.runSelected).not.toHaveBeenCalled();
    expect(actions.runAll).not.toHaveBeenCalled();
  });

  it("targets operators in canvas order and keeps unrelated blockers and retries in the full plan", async () => {
    const { result } = await renderHook(
      useRunFlow,
      input(["summary", "engine", "read", "unknown"]),
    );
    expect(result.current.targetNodeIds).toEqual(["read", "summary"]);
    expect(result.current.model).toMatchObject({
      kind: "run",
      label: "Run Invoices",
      count: 2,
      retryFailed: ["other"],
    });
    expect(result.current.preflight).toEqual({
      ready: ["read", "summary"],
      blocked: [],
    });
    expect(result.current.largeRun).toEqual({ engine: "OCR", count: 70 });
    expect(result.current.allRun.preflight.blocked).toMatchObject([
      { nodeId: "other" },
    ]);
    expect(result.current.allRun.model.label).toBe("Run 3 steps");
  });

  it("keeps an explicit fresh graph runnable without requesting a batch elsewhere", async () => {
    const hook = await renderHook(useRunFlow, input(["source"]));
    expect(hook.result.current.model).toMatchObject({
      kind: "run",
      enabled: true,
      count: 0,
    });
    expect(hook.result.current.targetNodeIds).toEqual(["source"]);
    expect(hook.result.current.largeRun).toBeNull();
    expect(hook.result.current.allRun.largeRun).toEqual({
      engine: "OCR",
      count: 70,
    });
    await hook.rerender(input(null));
    expect(hook.result.current.targetNodeIds).toBeNull();
    expect(hook.result.current.model).toBe(hook.result.current.allRun.model);
    expect(hook.result.current.preflight).toBe(
      hook.result.current.allRun.preflight,
    );
  });

  it("checks external dependencies, without treating them as standalone ready targets", async () => {
    const props = input(["summary"]);
    const hook = await renderHook(useRunFlow, props);
    expect(hook.result.current.targetNodeIds).toEqual(["summary"]);
    expect(hook.result.current.preflight.ready).toEqual(["summary"]);
    expect(hook.result.current.largeRun).toEqual({ engine: "OCR", count: 70 });
    await hook.rerender({
      ...props,
      edges: props.edges.filter((edge) => edge.id !== "ocr"),
    });
    expect(hook.result.current.preflight.ready).toEqual([]);
    expect(hook.result.current.preflight.blocked).toMatchObject([
      { nodeId: "read", kind: "missing_engine" },
      { nodeId: "summary", kind: "upstream" },
    ]);
  });

  it("never widens an empty group, bypasses capability checks or hides Stop behind scope changes", async () => {
    const props = input(["engine", "note"]);
    const hook = await renderHook(useRunFlow, props);
    expect(hook.result.current.model).toMatchObject({
      kind: "disabled",
      enabled: false,
      reasonKey: "run.disabled.noGraphSteps",
    });
    expect(hook.result.current.targetNodeIds).toEqual([]);
    await hook.rerender({ ...input(["read"]), canStart: false });
    expect(hook.result.current.model.kind).toBe("hidden");
    await hook.rerender({ ...input(["read"]), canRunNow: false });
    expect(hook.result.current.model.reasonKey).toBe("run.disabled.saving");
    await hook.rerender({
      ...props,
      running: true,
      progressSnapshot: ["read"],
    });
    expect(hook.result.current.model).toMatchObject({
      kind: "stop",
      enabled: true,
    });
  });
});
