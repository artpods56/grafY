// @vitest-environment jsdom

import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  NodeSpec,
  ProjectNodeSecrets,
  NodeSecretStatus,
  SavedGraphNode,
} from "@/lib/api";
import { createWorkflowNodeData } from "../authoring/types";
import type { WorkflowNode } from "./execution-plan";
import { deferred } from "../test/deferred";
import { renderHook } from "../test/renderHook";
import { useNodeSecrets, type NodeSecretGraph } from "./useNodeSecrets";

const api = vi.hoisted(() => ({
  getProjectNodeSecrets:
    vi.fn<typeof import("@/lib/api/projects").getProjectNodeSecrets>(),
}));

vi.mock("@/lib/api/projects", () => api);
const vaultApi = vi.hoisted(() => ({
  listCredentials:
    vi.fn<typeof import("@/lib/api/credentials").listCredentials>(),
  setSharedBinding:
    vi.fn<typeof import("@/lib/api/credentials").setSharedBinding>(),
}));
vi.mock("@/lib/api/credentials", () => vaultApi);

const workspaceId = "workspace-1";
/** A Project is addressed by a Project id — never by a Graph id. */
const projectId = "00000000-0000-4000-8000-000000000001";
const otherProjectId = "00000000-0000-4000-8000-000000000008";
/** The Graph inside that Project the node lives in. */
const graphId = "main";
const otherGraphId = "analysis";
const nodeId = "llm-1";
const secretName = "api_key";
const selection = {
  mode: "credential",
  credential_id: "workspace-key",
} as const;
const savedBaseUrl = "https://api.openai.com/v1";

function secretNodeSpec(): NodeSpec {
  return {
    pack_slugs: [],
    task_slugs: [],
    role: "operator",
    operator_id: "llm.openai.completion",
    operator_version: 1,
    plugin_slug: "external.llm",
    origin: "builtin",
    title: "OpenAI-compatible completion",
    description: "Completes a prompt through an OpenAI-compatible API.",
    catalog_visible: true,
    runnable: true,
    config_schema: {},
    input_schema: {},
    output_schema: {},
    inputs: [],
    outputs: [],
    secret_inputs: [
      {
        name: secretName,
        title: "API key",
        description: "OpenAI-compatible bearer credential.",
        config_dependencies: ["base_url"],
        provider_kind: "openai_compatible",
        supports_verification: true,
      },
    ],
  };
}

function workflowNode(baseUrl = savedBaseUrl, id = nodeId): WorkflowNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: {
      ...createWorkflowNodeData(secretNodeSpec()),
      config: { base_url: baseUrl },
    },
  };
}

function savedNode(baseUrl = savedBaseUrl, id = nodeId): SavedGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: "llm.openai.completion",
    operator_version: 1,
    position: { x: 0, y: 0 },
    config: { base_url: baseUrl },
    input_plugs: [],
    artifact_type_bindings: [],
  };
}

function graph(
  projectId: string,
  graphId: string,
  revision: number,
  baseUrl = savedBaseUrl,
  nodes: readonly SavedGraphNode[] = [savedNode(baseUrl)],
): NodeSecretGraph {
  return { id: projectId, graphId, revision, nodes };
}

function statusRow(id: string, configured: boolean): NodeSecretStatus {
  return {
    node_id: id,
    name: secretName,
    configured,
    deployment_default_available: false,
    effective_source: configured ? "shared_credential" : "none",
    provider_kind: "openai_compatible",
    shared_binding_mode: configured ? "credential" : "none",
    shared_credential_missing: false,
    supports_verification: true,
  };
}

function projectSecrets(
  activeGraph: NodeSecretGraph,
  configured: boolean,
  headSequence = activeGraph.revision,
): ProjectNodeSecrets {
  return {
    project_id: activeGraph.id,
    graph_id: activeGraph.graphId,
    head_sequence: headSequence,
    unresolved_nodes: [],
    secrets: [statusRow(nodeId, configured)],
  };
}

/**
 * What the API answers when `expected_head_sequence` names a head that is gone:
 * an ApiError carrying 409 and nothing else. A secret write raises no other
 * status for the head, so a test that means "the head moved" says it this way.
 */
function headMoved(): Error {
  return Object.assign(
    new Error("API error 409: collaboration head conflict"),
    {
      name: "ApiError",
      status: 409,
      detail: "collaboration head conflict",
    },
  );
}

beforeEach(() => {
  api.getProjectNodeSecrets.mockReset();
  vaultApi.setSharedBinding.mockReset();
  vaultApi.listCredentials.mockReset().mockResolvedValue([]);
});

describe("useNodeSecrets", () => {
  it("shares the opening credential read but starts a fresh read after a write", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 1);
    api.getProjectNodeSecrets.mockResolvedValue(
      projectSecrets(activeGraph, false),
    );
    const pending = deferred<readonly []>();
    vaultApi.listCredentials.mockReturnValueOnce(pending.promise);
    const hook = await renderHook(
      () => useNodeSecrets(workspaceId, [node]),
      {},
    );

    await React.act(async () => {
      void hook.result.current.refreshCredentialRows();
      await hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]);
    });

    expect(vaultApi.listCredentials).toHaveBeenCalledTimes(1);

    await React.act(async () => {
      await hook.result.current.refreshCredentialRows();
    });

    expect(vaultApi.listCredentials).toHaveBeenCalledTimes(2);
    expect(hook.result.current.credentialRowsLoaded).toBe(true);
    pending.resolve([]);
  });

  it("keeps an unsupported node's secrets dormant and absent from client status", async () => {
    const node = workflowNode();
    node.data.compatibility = {
      status: "unsupported",
      issues: ["The operator is unavailable."],
      inputs: [],
      outputs: [],
      persistedNode: savedNode(),
    };
    const activeGraph = graph(projectId, graphId, 1);
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );

    let refreshed = false;
    await React.act(async () => {
      refreshed = await hook.result.current.refreshNodeSecretStatuses(
        activeGraph,
        [node],
      );
    });

    expect(refreshed).toBe(true);
    expect(api.getProjectNodeSecrets).not.toHaveBeenCalled();
    expect(hook.result.current.nodeSecretStatuses).toEqual({});
  });

  it("asks for the Project and the Graph as two distinct things", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 2);
    api.getProjectNodeSecrets.mockResolvedValue(
      projectSecrets(activeGraph, false),
    );
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );

    await React.act(async () => {
      await expect(
        hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]),
      ).resolves.toBe(true);
    });

    expect(api.getProjectNodeSecrets).toHaveBeenCalledWith(
      workspaceId,
      projectId,
      graphId,
      undefined,
    );
  });

  it("keeps the newest refresh when an older graph request finishes last", async () => {
    const node = workflowNode();
    // Both Graphs live in one Project: the Project id alone cannot tell them
    // apart, so the Graph is what makes an older response stale.
    const olderGraph = graph(projectId, otherGraphId, 1);
    const newerGraph = graph(projectId, graphId, 3);
    const olderResponse = deferred<ProjectNodeSecrets>();
    const newerResponse = deferred<ProjectNodeSecrets>();
    api.getProjectNodeSecrets
      .mockReturnValueOnce(olderResponse.promise)
      .mockReturnValueOnce(newerResponse.promise);
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );

    let olderRefresh!: Promise<boolean>;
    await React.act(() => {
      olderRefresh = hook.result.current.refreshNodeSecretStatuses(olderGraph, [
        node,
      ]);
    });
    let newerRefresh!: Promise<boolean>;
    await React.act(() => {
      newerRefresh = hook.result.current.refreshNodeSecretStatuses(newerGraph, [
        node,
      ]);
    });

    let newerRefreshed = false;
    await React.act(async () => {
      newerResponse.resolve(projectSecrets(newerGraph, true));
      newerRefreshed = await newerRefresh;
    });
    expect(newerRefreshed).toBe(true);
    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: { [secretName]: { state: "configured" } },
    });

    let olderRefreshed = true;
    await React.act(async () => {
      olderResponse.resolve(projectSecrets(olderGraph, false));
      olderRefreshed = await olderRefresh;
    });
    expect(olderRefreshed).toBe(false);
    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: { [secretName]: { state: "configured" } },
    });
  });

  it("does not apply a listing that names a different Graph than it was asked for", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 4);
    api.getProjectNodeSecrets.mockResolvedValue(
      projectSecrets(graph(projectId, otherGraphId, 4), true),
    );
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );

    await React.act(async () => {
      await expect(
        hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]),
      ).resolves.toBe(false);
    });

    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: {
        [secretName]: {
          state: "error",
          message: "Secret status could not be loaded.",
        },
      },
    });
  });

  it("does not apply a listing that names a different Project than it was asked for", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 4);
    api.getProjectNodeSecrets.mockResolvedValue(
      projectSecrets(graph(otherProjectId, graphId, 4), true),
    );
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );

    await React.act(async () => {
      await expect(
        hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]),
      ).resolves.toBe(false);
    });

    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: {
        [secretName]: {
          state: "error",
          message: "Secret status could not be loaded.",
        },
      },
    });
  });

  it("does not restore statuses after the active graph is cleared", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 2);
    const response = deferred<ProjectNodeSecrets>();
    api.getProjectNodeSecrets.mockReturnValue(response.promise);
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );

    let refresh!: Promise<boolean>;
    await React.act(() => {
      refresh = hook.result.current.refreshNodeSecretStatuses(activeGraph, [
        node,
      ]);
    });
    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: { [secretName]: { state: "loading" } },
    });

    await React.act(() => {
      hook.result.current.clearGraphSecretStatuses();
    });
    response.resolve(projectSecrets(activeGraph, true));

    await expect(refresh).resolves.toBe(false);
    expect(hook.result.current.nodeSecretStatuses).toEqual({});
  });

  it("does not repopulate a forgotten node when a refresh finishes", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 5);
    const response = deferred<ProjectNodeSecrets>();
    api.getProjectNodeSecrets.mockReturnValue(response.promise);
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );

    let refresh!: Promise<boolean>;
    await React.act(() => {
      refresh = hook.result.current.refreshNodeSecretStatuses(activeGraph, [
        node,
      ]);
    });
    await React.act(() => {
      hook.result.current.forgetNodeSecretStatuses(nodeId);
    });

    await React.act(async () => {
      response.resolve(projectSecrets(activeGraph, true));
      await expect(refresh).resolves.toBe(true);
    });
    expect(hook.result.current.nodeSecretStatuses).toEqual({});
  });

  it("refreshes unrelated nodes while preserving a concurrent secret write", async () => {
    const otherNodeId = "llm-2";
    const firstNode = workflowNode();
    const otherNode = workflowNode(savedBaseUrl, otherNodeId);
    const activeGraph = graph(projectId, graphId, 6, savedBaseUrl, [
      savedNode(),
      savedNode(savedBaseUrl, otherNodeId),
    ]);
    const refreshResponse = deferred<ProjectNodeSecrets>();
    const applyResponse = deferred<NodeSecretStatus>();
    api.getProjectNodeSecrets
      .mockResolvedValueOnce({
        project_id: activeGraph.id,
        graph_id: activeGraph.graphId,
        head_sequence: activeGraph.revision,
        unresolved_nodes: [],
        secrets: [statusRow(nodeId, false), statusRow(otherNodeId, false)],
      })
      .mockReturnValueOnce(refreshResponse.promise);
    vaultApi.setSharedBinding.mockReturnValue(applyResponse.promise);
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [firstNode, otherNode] },
    );

    await React.act(async () => {
      await hook.result.current.refreshNodeSecretStatuses(activeGraph, [
        firstNode,
        otherNode,
      ]);
    });
    let applying!: Promise<void>;
    await React.act(() => {
      applying = hook.result.current.selectCredential(
        nodeId,
        secretName,
        selection,
      );
    });
    const nextUrl = "https://provider.example/v2";
    const acceptedGraph = graph(projectId, graphId, 7, savedBaseUrl, [
      savedNode(),
      savedNode(nextUrl, otherNodeId),
    ]);
    let refresh!: Promise<boolean>;
    await React.act(() => {
      refresh = hook.result.current.refreshNodeSecretStatuses(acceptedGraph, [
        firstNode,
        workflowNode(nextUrl, otherNodeId),
      ]);
    });
    expect(
      hook.result.current.nodeSecretStatuses[nodeId]?.[secretName]?.state,
    ).toBe("loading");
    expect(
      hook.result.current.nodeSecretStatuses[otherNodeId]?.[secretName]?.state,
    ).toBe("loading");

    await React.act(async () => {
      applyResponse.resolve(statusRow(nodeId, true));
      await applying;
    });
    expect(
      hook.result.current.nodeSecretStatuses[nodeId]?.[secretName]?.state,
    ).toBe("configured");
    expect(
      hook.result.current.nodeSecretStatuses[otherNodeId]?.[secretName]?.state,
    ).toBe("loading");

    let refreshed = false;
    await React.act(async () => {
      refreshResponse.resolve({
        project_id: activeGraph.id,
        graph_id: activeGraph.graphId,
        head_sequence: activeGraph.revision,
        unresolved_nodes: [],
        secrets: [statusRow(nodeId, false), statusRow(otherNodeId, true)],
      });
      refreshed = await refresh;
    });
    expect(refreshed).toBe(true);
    expect(
      hook.result.current.nodeSecretStatuses[nodeId]?.[secretName]?.state,
    ).toBe("configured");
    expect(
      hook.result.current.nodeSecretStatuses[otherNodeId]?.[secretName]?.state,
    ).toBe("configured");
  });

  it("fails closed when a secret dependency no longer matches the saved node", async () => {
    const node = workflowNode("https://openrouter.ai/api/v1");
    const activeGraph = graph(projectId, graphId, 4);
    api.getProjectNodeSecrets.mockResolvedValue(
      projectSecrets(activeGraph, true),
    );
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );
    await React.act(async () => {
      await hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]);
    });

    await expect(
      hook.result.current.selectCredential(nodeId, secretName, selection),
    ).rejects.toThrow("Save this node");

    expect(vaultApi.setSharedBinding).not.toHaveBeenCalled();
    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: { [secretName]: { state: "configured" } },
    });
  });

  it("binds a credential whose head moved between the listing and the write", async () => {
    const node = workflowNode();
    // The canvas was opened at head 4. One accepted batch — this tab dragging a
    // node, a peer editing the same Project — moves the head to 7 without a
    // checkpoint, so the listing this token came from is the only thing that is
    // stale, and the write has to be re-addressed at 7 rather than refused.
    const activeGraph = graph(projectId, graphId, 4);
    api.getProjectNodeSecrets
      .mockResolvedValueOnce(projectSecrets(activeGraph, false))
      .mockResolvedValueOnce(projectSecrets(activeGraph, false, 7));
    vaultApi.setSharedBinding
      .mockRejectedValueOnce(headMoved())
      .mockResolvedValueOnce(statusRow(nodeId, true));
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );
    await React.act(async () => {
      await hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]);
    });

    await React.act(async () => {
      await hook.result.current.selectCredential(nodeId, secretName, selection);
    });

    expect(vaultApi.setSharedBinding).toHaveBeenNthCalledWith(
      1,
      { workspaceId, projectId, graphId, nodeId, name: secretName },
      { ...selection, expected_head_sequence: 4 },
    );
    expect(vaultApi.setSharedBinding).toHaveBeenNthCalledWith(
      2,
      { workspaceId, projectId, graphId, nodeId, name: secretName },
      { ...selection, expected_head_sequence: 7 },
    );
    // The retry's token came from a listing the server answered at 7 — the only
    // source this hook will take a head from.
    expect(api.getProjectNodeSecrets).toHaveBeenCalledTimes(2);
    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: { [secretName]: { state: "configured" } },
    });
  });

  it("re-reads the listing for no other failure than a head conflict", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 4);
    api.getProjectNodeSecrets.mockResolvedValue(
      projectSecrets(activeGraph, false),
    );
    vaultApi.setSharedBinding.mockRejectedValue(
      Object.assign(new Error("API error 503: node secret store unavailable"), {
        name: "ApiError",
        status: 503,
      }),
    );
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );
    await React.act(async () => {
      await hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]);
    });

    await expect(
      hook.result.current.selectCredential(nodeId, secretName, selection),
    ).rejects.toThrow("node secret store unavailable");

    expect(vaultApi.setSharedBinding).toHaveBeenCalledTimes(1);
    expect(api.getProjectNodeSecrets).toHaveBeenCalledTimes(1);
    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: {
        [secretName]: {
          state: "unconfigured",
        },
      },
    });
  });

  it("writes no binding when no listing has told it the head to guard", async () => {
    const node = workflowNode();
    const activeGraph = graph(projectId, graphId, 3);
    api.getProjectNodeSecrets.mockRejectedValue(new Error("offline"));
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );
    await React.act(async () => {
      await expect(
        hook.result.current.refreshNodeSecretStatuses(activeGraph, [node]),
      ).resolves.toBe(false);
    });
    expect(hook.result.current.nodeSecretStatuses).toMatchObject({
      [nodeId]: {
        [secretName]: {
          state: "error",
          message: "Secret status could not be loaded.",
        },
      },
    });

    // A Project head starts at 0 and the API accepts 0, so a write with no
    // listing behind it would overwrite the live document rather than fail.
    await expect(
      hook.result.current.selectCredential(nodeId, secretName, selection),
    ).rejects.toThrow("Save this node");
    await expect(
      hook.result.current.selectCredential(nodeId, secretName, {
        mode: "none",
      }),
    ).rejects.toThrow("Save this node");

    expect(vaultApi.setSharedBinding).not.toHaveBeenCalled();
  });

  it("does not carry one Graph's head into another Graph of the same Project", async () => {
    const node = workflowNode();
    const openedGraph = graph(projectId, graphId, 5);
    const switchingGraph = graph(projectId, otherGraphId, 5);
    const switchResponse = deferred<ProjectNodeSecrets>();
    api.getProjectNodeSecrets
      .mockResolvedValueOnce(projectSecrets(openedGraph, true))
      .mockReturnValueOnce(switchResponse.promise);
    const hook = await renderHook(
      ({ nodes }: { nodes: readonly WorkflowNode[] }) =>
        useNodeSecrets(workspaceId, nodes),
      { nodes: [node] },
    );
    await React.act(async () => {
      await hook.result.current.refreshNodeSecretStatuses(openedGraph, [node]);
    });
    await React.act(() => {
      void hook.result.current.refreshNodeSecretStatuses(switchingGraph, [
        node,
      ]);
    });

    await expect(
      hook.result.current.selectCredential(nodeId, secretName, {
        mode: "none",
      }),
    ).rejects.toThrow("Save this node");

    expect(vaultApi.setSharedBinding).not.toHaveBeenCalled();
    switchResponse.resolve(projectSecrets(switchingGraph, false));
  });
});
