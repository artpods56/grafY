// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CollaborativeHead,
  NodeRegistry,
  NodeSpec,
  CanvasDocument,
  SavedGraphSummary,
} from "@/lib/api";
import {
  authoredGraphDocument,
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "../authoring/graph-document";
import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import { deferred } from "../test/deferred";
import { renderHook } from "../test/renderHook";
import type { AutosaveHold, SaveOutcome } from "./graph-autosave-reducer";
import { NEW_GRAPH_NAME } from "./saved-graph-dirtiness";
import { useGraphAutosave } from "./useGraphAutosave";
import { useSavedGraphLifecycle } from "./useSavedGraphLifecycle";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
}));

const savedGraphQuery = vi.hoisted(() => ({
  mutate: vi.fn(),
}));

const graphSummaryRefresh = vi.hoisted(() => vi.fn());

/**
 * The Project endpoints the lifecycle touches. The canvas is the Project's one
 * document, so opening reads the Project head, a first save writes the whole
 * document, and deleting retires the Project.
 */
const api = vi.hoisted(() => ({
  createProject: vi.fn(),
  deleteProject: vi.fn(),
  getCollaborativeHead: vi.fn(),
  submitProjectCommand: vi.fn(),
  checkpointProject: vi.fn(),
  listProjectInstances: vi.fn(),
  getInstanceResult: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

vi.mock("@/hooks/use-api", () => ({
  useWorkspaceProjects: () => ({
    data: { projects: [] },
    error: undefined,
    isLoading: false,
    isValidating: false,
    mutate: savedGraphQuery.mutate,
  }),
  useProjectSummaryRefresh: () => graphSummaryRefresh,
}));

vi.mock("@/lib/api/projects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/projects")>()),
  createProject: api.createProject,
  deleteProject: api.deleteProject,
  getCollaborativeHead: api.getCollaborativeHead,
  submitProjectCommand: api.submitProjectCommand,
  checkpointProject: api.checkpointProject,
}));
vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  listProjectInstances: api.listProjectInstances,
  getInstanceResult: api.getInstanceResult,
}));

// The route, the room, and the head are all addressed by Project.
const GRAPH_A_ID = "00000000-0000-4000-8000-00000000000a";
const GRAPH_B_ID = "00000000-0000-4000-8000-00000000000b";
const PROJECT_ID = GRAPH_A_ID;

const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  artifact_types: [],
  artifact_conversions: [],
  nodes: [],
};

/** One stored Project, as its head is built from it. */
interface StoredProject {
  readonly id: string;
  readonly revision: number;
  readonly name: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly document: CanvasDocument;
}

function savedGraph(id: string, name: string, revision = 1): StoredProject {
  return {
    id,
    revision,
    name,
    created_at: "2026-07-17T12:00:00Z",
    updated_at: "2026-07-17T12:00:00Z",
    document: emptyCanvasDocument(),
  };
}

/** A canvas under this name with nothing on it. */
function blankCanvas(name: string): AuthoredGraphDocument {
  return authoredGraphDocument({ name, document: emptyCanvasDocument() });
}

const ROOM_EPOCH = "00000000-0000-4000-8000-0000000000ee";

function savedGraphSummary(graph: StoredProject): SavedGraphSummary {
  return {
    id: graph.id,
    revision: graph.revision,
    name: graph.name,
    graph_count: graph.document.graphs.length,
    node_count: graph.document.nodes.length,
    edge_count: graph.document.edges.length,
    updated_at: graph.updated_at,
    draft_pending: false,
  };
}

/** The head of a stored Project. */
function projectHead(
  graph: StoredProject,
  overrides: {
    collaborationSequence?: number;
    checkpointSequence?: number;
    name?: string;
    updatedAt?: string;
    roomEpoch?: string;
  } = {},
): CollaborativeHead {
  const collaborationSequence =
    overrides.collaborationSequence ?? graph.revision;
  const checkpointSequence = overrides.checkpointSequence ?? graph.revision;
  return {
    project_id: graph.id,
    name: overrides.name ?? graph.name,
    room_epoch: overrides.roomEpoch ?? ROOM_EPOCH,
    collaboration_sequence: collaborationSequence,
    checkpoint_sequence: checkpointSequence,
    checkpoint_revision: checkpointSequence,
    updated_at: overrides.updatedAt ?? graph.updated_at,
    document: graph.document,
  };
}

/** The open path: a Project whose head holds this canvas. */
function stubOpen(graph: StoredProject): void {
  api.getCollaborativeHead.mockImplementation((_workspaceId, projectId) =>
    Promise.resolve(
      projectHead(
        projectId === graph.id
          ? graph
          : savedGraph(projectId, `Project ${projectId}`),
      ),
    ),
  );
}

/** A first save copies the authored draft into a newly created Project. */
function stubCreate(projectId: string, graph: StoredProject) {
  api.createProject.mockResolvedValue({
    id: projectId,
    name: graph.name,
    created_at: graph.created_at,
    updated_at: graph.updated_at,
  });
  const previousHeadRead = api.getCollaborativeHead.getMockImplementation();
  api.getCollaborativeHead.mockImplementation(
    (workspaceId: string, requestedProjectId: string) =>
      requestedProjectId === projectId || !previousHeadRead
        ? Promise.resolve(projectHead(graph))
        : previousHeadRead(workspaceId, requestedProjectId),
  );
}

function submittedDocuments(): CanvasDocument[] {
  return api.createProject.mock.calls.map((call) => call[1].document);
}

type LifecycleOptions = Parameters<typeof useSavedGraphLifecycle>[0];

const NO_HOLDS: ReadonlySet<AutosaveHold> = new Set();
const PERSISTENCE: ReadonlySet<AutosaveHold> = new Set(["persistence"]);

interface LifecycleCallbacks {
  replaceDocument: ReturnType<typeof vi.fn>;
  refreshNodeSecretStatuses: LifecycleOptions["refreshNodeSecretStatuses"];
  clearGraphSecretStatuses: ReturnType<typeof vi.fn>;
  clearPendingConnectionRoute: ReturnType<typeof vi.fn>;
  clearRunError: ReturnType<typeof vi.fn>;
  closeNodeLibrary: ReturnType<typeof vi.fn>;
  requestCanvasRefit: ReturnType<typeof vi.fn>;
  refreshNodeRegistry: ReturnType<typeof vi.fn>;
}

function lifecycleOptions(
  initialGraphId: string | null,
  refreshNodeSecretStatuses: LifecycleOptions["refreshNodeSecretStatuses"] = vi
    .fn()
    .mockResolvedValue(true),
  initialDocument: LifecycleOptions["document"] = blankCanvas(
    "Untitled workflow",
  ),
): { options: LifecycleOptions; callbacks: LifecycleCallbacks } {
  const document = { ...initialDocument };
  const callbacks = {
    replaceDocument: vi.fn((nextDocument: LifecycleOptions["document"]) => {
      Object.assign(document, nextDocument);
    }),
    refreshNodeSecretStatuses,
    clearGraphSecretStatuses: vi.fn(),
    clearPendingConnectionRoute: vi.fn(),
    clearRunError: vi.fn(),
    closeNodeLibrary: vi.fn(),
    requestCanvasRefit: vi.fn(),
    refreshNodeRegistry: vi.fn(),
  };
  const updateDocumentName = vi.fn((name: string) => {
    document.name = name;
  });
  return {
    options: {
      workspaceId: "workspace-1",
      workspaceSlug: "team",
      initialGraphId,
      registry,
      document,
      replaceDocument: callbacks.replaceDocument,
      updateDocumentName,
      refreshNodeSecretStatuses: callbacks.refreshNodeSecretStatuses,
      clearGraphSecretStatuses: callbacks.clearGraphSecretStatuses,
      clearPendingConnectionRoute: callbacks.clearPendingConnectionRoute,
      clearRunError: callbacks.clearRunError,
      closeNodeLibrary: callbacks.closeNodeLibrary,
      requestCanvasRefit: callbacks.requestCanvasRefit,
      refreshNodeRegistry: callbacks.refreshNodeRegistry,
    },
    callbacks,
  };
}

async function flushAsyncWork(): Promise<void> {
  await React.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function waitFor(assertion: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (assertion()) return;
    await flushAsyncWork();
  }
  throw new Error("Hook did not reach the expected state");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  // A Project nobody has run holds no results, so the cards open
  // empty rather than failing the open.
  api.listProjectInstances.mockResolvedValue({ instances: [] });
  api.createProject.mockImplementation((_workspaceId, body) =>
    Promise.resolve({
      id: PROJECT_ID,
      name: body.name,
      created_at: "2026-07-17T12:00:00Z",
      updated_at: "2026-07-17T12:00:00Z",
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useSavedGraphLifecycle document ownership", () => {
  it("autosaves a new draft through Project creation and command acceptance", async () => {
    vi.useFakeTimers();
    try {
      const graph = savedGraph(GRAPH_A_ID, "My draft");
      stubCreate(GRAPH_A_ID, graph);
      const { options } = lifecycleOptions(
        null,
        undefined,
        blankCanvas("My draft"),
      );
      const hook = await renderHook((props: LifecycleOptions) => {
        const lifecycle = useSavedGraphLifecycle(props);
        useGraphAutosave({
          scope: "workspace-1:draft:0",
          holds: lifecycle.persistenceOperationBusy ? PERSISTENCE : NO_HOLDS,
          dirty: lifecycle.isDirty,
          fingerprint: lifecycle.currentFingerprint,
          save: lifecycle.saveCurrentGraph,
        });
        return lifecycle;
      }, options);
      expect(api.createProject).not.toHaveBeenCalled();
      await React.act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(api.createProject).toHaveBeenCalledTimes(1);
      expect(api.checkpointProject).not.toHaveBeenCalled();
      expect(submittedDocuments()).toHaveLength(1);
      expect(hook.result.current.activeGraph?.id).toBe(GRAPH_A_ID);
      expect(hook.result.current.persistenceError).toBeNull();
      await hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("pauses editing and prevents duplicate creation during a first save", async () => {
    const graph = savedGraph(GRAPH_A_ID, "First save");
    stubCreate(GRAPH_A_ID, graph);
    const submitted = deferred<CollaborativeHead>();
    api.getCollaborativeHead.mockReturnValue(submitted.promise);
    const { options } = lifecycleOptions(null);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    let save!: Promise<SaveOutcome>;
    await React.act(async () => {
      save = hook.result.current.saveCurrentGraph("First save");
      await hook.result.current.saveCurrentGraph("Duplicate");
    });
    expect(hook.result.current.persistenceOperationBusy).toBe(true);
    expect(api.createProject).toHaveBeenCalledTimes(1);

    await React.act(async () => {
      submitted.resolve(projectHead(graph));
      await save;
    });
    expect(hook.result.current.activeGraph?.id).toBe(GRAPH_A_ID);
    expect(hook.result.current.persistenceOperationBusy).toBe(false);
  });

  it("reuses the first-save identity after a response is lost", async () => {
    const graph = savedGraph(GRAPH_A_ID, "First save");
    stubCreate(GRAPH_A_ID, graph);
    api.createProject.mockRejectedValueOnce(new Error("Connection lost"));
    const { options } = lifecycleOptions(null);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    await React.act(async () =>
      hook.result.current.saveCurrentGraph("First save"),
    );
    expect(hook.result.current.persistenceError).toBe("Connection lost");

    await React.act(async () =>
      hook.result.current.saveCurrentGraph("First save"),
    );
    expect(api.createProject.mock.calls[1]).toEqual(
      api.createProject.mock.calls[0],
    );
    expect(hook.result.current.activeGraph?.id).toBe(GRAPH_A_ID);
  });

  it("submits the canonical final drag position", async () => {
    const finalPosition = { x: 240, y: 180 };
    const node = {
      id: "source",
      kind: "builtin" as const,
      operator_id: "test.source",
      operator_version: 1,
      config: { label: "source" },
      input_plugs: [],
      refresh_generation: 0,
      artifact_type_bindings: [],
      position: finalPosition,
      layout: null,
    };
    const graph: StoredProject = {
      ...savedGraph(GRAPH_A_ID, "Dragged graph", 3),
      document: {
        ...savedGraph(GRAPH_A_ID, "Dragged graph", 3).document,
        nodes: [node],
      },
    };
    const document = { ...blankCanvas("Dragged graph"), nodes: [node] };
    stubCreate(GRAPH_A_ID, graph);
    const { options, callbacks } = lifecycleOptions(null, undefined, document);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    await React.act(async () => {
      await hook.result.current.saveCurrentGraph();
    });

    // A first save names a Project and writes the canvas into it. The
    // node has to carry the position the drag ended at, not the one it started
    // from, or the canvas the next person opens is the canvas before the drag.
    expect(api.createProject).toHaveBeenCalledWith(
      "workspace-1",
      expect.objectContaining({ name: "Dragged graph" }),
    );
    expect(submittedDocuments()[0]).toMatchObject({
      nodes: [expect.objectContaining({ position: finalPosition })],
    });

    expect(callbacks.replaceDocument).not.toHaveBeenCalled();
  });

  it("uses the accepted live head for active nodes and refreshes changed secret bindings", async () => {
    const spec = nodeSpecFixture({
      operator_id: "llm.example",
      secret_inputs: [
        {
          name: "api_key",
          title: "API key",
          config_dependencies: ["base_url"],
          provider_kind: "openai_compatible",
          supports_verification: true,
        },
      ],
    });
    const node = {
      id: "llm",
      kind: "builtin" as const,
      operator_id: spec.operator_id,
      operator_version: spec.operator_version,
      config: { base_url: "https://first.example" },
      position: { x: 0, y: 0 },
      input_plugs: [],
      refresh_generation: 0,
      artifact_type_bindings: [],
    };
    const graph = savedGraph(GRAPH_A_ID, "Live graph", 1);
    const original = {
      ...graph,
      document: { ...graph.document, nodes: [node] },
    };
    const originalHead = projectHead(original);
    const refresh = vi.fn().mockResolvedValue(true);
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID, refresh);
    options.registry = { ...registry, nodes: [spec] };
    const hook = await renderHook(useSavedGraphLifecycle, {
      ...options,
      roomHead: originalHead,
    });
    expect(refresh).toHaveBeenCalledTimes(1);

    const changedNode = {
      ...node,
      config: { base_url: "https://second.example" },
    };
    const acceptedHead = projectHead(
      { ...original, document: { ...original.document, nodes: [changedNode] } },
      { collaborationSequence: 2, checkpointSequence: 1 },
    );
    await hook.rerender({
      ...options,
      roomHead: acceptedHead,
      hasPendingRoomCommands: true,
    });
    expect(hook.result.current.isDirty).toBe(true);
    expect(hook.result.current.activeGraph).toMatchObject({
      revision: 2,
      nodes: [changedNode],
    });
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenLastCalledWith(
      expect.objectContaining({ revision: 2, nodes: [changedNode] }),
      [expect.objectContaining({ id: "llm" })],
      expect.any(AbortSignal),
    );

    await hook.rerender({ ...options, roomHead: acceptedHead });
    expect(hook.result.current.isDirty).toBe(false);

    await hook.rerender({
      ...options,
      roomHead: {
        ...acceptedHead,
        checkpoint_sequence: 2,
        checkpoint_revision: 2,
      },
    });
    expect(callbacks.replaceDocument).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("retries a transient secret status failure without an edit", async () => {
    vi.useFakeTimers();
    try {
      const graph = savedGraph(GRAPH_A_ID, "Live graph");
      const refresh = vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      const { options } = lifecycleOptions(GRAPH_A_ID, refresh);
      const hook = await renderHook(useSavedGraphLifecycle, {
        ...options,
        roomHead: projectHead(graph),
      });

      expect(refresh).toHaveBeenCalledTimes(1);
      await React.act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(refresh).toHaveBeenCalledTimes(2);
      await hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never submits a save for an existing Project", async () => {
    const graph = savedGraph(GRAPH_A_ID, "Saved graph", 3);
    const { options } = lifecycleOptions(GRAPH_A_ID);
    const hook = await renderHook(useSavedGraphLifecycle, {
      ...options,
      roomHead: projectHead(graph, { checkpointSequence: 1 }),
    });

    await React.act(async () => {
      await hook.result.current.saveCurrentGraph("New name");
    });

    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.submitProjectCommand).not.toHaveBeenCalled();
    expect(api.checkpointProject).not.toHaveBeenCalled();
    expect(hook.result.current.isDirty).toBe(false);
  });

  it("restores the canonical final drag position when opening", async () => {
    const finalPosition = { x: 240, y: 180 };
    const graph: StoredProject = {
      ...savedGraph(GRAPH_A_ID, "Dragged graph", 3),
      document: {
        ...savedGraph(GRAPH_A_ID, "Dragged graph", 3).document,
        nodes: [
          {
            id: "source",
            kind: "builtin" as const,
            operator_id: "test.source",
            operator_version: 1,
            config: { label: "source" },
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
            position: finalPosition,
            layout: null,
          },
        ],
      },
    };
    stubOpen(graph);
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID);
    await renderHook(useSavedGraphLifecycle, options);

    await waitFor(() => callbacks.replaceDocument.mock.calls.length === 1);

    const openedDocument = callbacks.replaceDocument.mock.calls[0]?.[0];
    expect(openedDocument.nodes[0]?.position).toEqual(finalPosition);
  });

  it("opens a graph containing an unavailable operator as a preserved placeholder", async () => {
    const graph: StoredProject = {
      ...savedGraph(GRAPH_A_ID, "Legacy graph"),
      document: {
        ...savedGraph(GRAPH_A_ID, "Legacy graph").document,
        nodes: [
          {
            id: "legacy-node",
            kind: "builtin" as const,
            operator_id: "legacy.operator",
            operator_version: 7,
            config: { preserved: true },
            position: { x: 20, y: 40 },
            input_plugs: [],
            refresh_generation: 0,
            artifact_type_bindings: [],
          },
        ],
      },
    };
    stubOpen(graph);
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);

    expect(hook.result.current.persistenceError).toBeNull();
    expect(callbacks.replaceDocument).toHaveBeenCalledOnce();
    const openedDocument = callbacks.replaceDocument.mock.calls[0]?.[0];
    expect(openedDocument.nodes).toHaveLength(1);
    expect(openedDocument.nodes[0]).toMatchObject({
      operator_id: "legacy.operator",
      operator_version: 7,
    });
  });

  it("does not apply trailing UI mutations from an open superseded during secret refresh", async () => {
    const graphA = savedGraph(GRAPH_A_ID, "Graph A");
    const graphB = savedGraph(GRAPH_B_ID, "Graph B");
    const graphASecrets = deferred<boolean>();
    stubOpen(graphA);
    api.getCollaborativeHead.mockImplementation((_workspaceId, projectId) =>
      Promise.resolve(projectHead(projectId === GRAPH_A_ID ? graphA : graphB)),
    );
    const refreshSecrets = vi.fn((graph: { id: string }) =>
      graph.id === GRAPH_A_ID ? graphASecrets.promise : Promise.resolve(true),
    );
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID, refreshSecrets);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);
    expect(refreshSecrets).toHaveBeenCalledTimes(1);

    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_B_ID);
    await waitFor(() => hook.result.current.openingGraphId === null);

    await React.act(async () => {
      graphASecrets.resolve(true);
      await graphASecrets.promise;
    });

    expect(hook.result.current.graphName).toBe("Graph B");
    expect(callbacks.requestCanvasRefit).toHaveBeenCalledTimes(2);
  });

  it("marks a graph switch busy before the route reaches the loading effect", async () => {
    const graphA = savedGraph(GRAPH_A_ID, "Graph A");
    stubOpen(graphA);
    const { options } = lifecycleOptions(GRAPH_A_ID);
    const hook = await renderHook(useSavedGraphLifecycle, options);
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);

    await React.act(async () => {
      await hook.result.current.openSavedGraph(GRAPH_B_ID);
    });

    expect(router.push).toHaveBeenCalledWith(
      `/workspaces/team/projects/${GRAPH_B_ID}`,
      { scroll: false },
    );
    expect(hook.result.current.openingGraphId).toBe(GRAPH_B_ID);
    expect(hook.result.current.persistenceOperationBusy).toBe(true);
  });

  it("clears the graph-switch lock when navigation throws", async () => {
    const graphA = savedGraph(GRAPH_A_ID, "Graph A");
    stubOpen(graphA);
    router.push.mockImplementationOnce(() => {
      throw new Error("Route unavailable");
    });
    const { options } = lifecycleOptions(GRAPH_A_ID);
    const hook = await renderHook(useSavedGraphLifecycle, options);
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);

    await React.act(async () => {
      await hook.result.current.openSavedGraph(GRAPH_B_ID);
    });

    expect(hook.result.current.openingGraphId).toBeNull();
    expect(hook.result.current.persistenceOperationBusy).toBe(false);
    expect(hook.result.current.persistenceError).toBe(
      "Could not navigate to the graph: Route unavailable",
    );
  });

  it("does not let a late create response replace a graph opened by navigation", async () => {
    const graphB = savedGraph(GRAPH_B_ID, "Graph B");
    const created = savedGraph(GRAPH_A_ID, "Local draft");
    stubCreate(GRAPH_A_ID, created);
    const createResponse = deferred<{ id: string }>();
    api.createProject.mockReturnValue(createResponse.promise);
    api.getCollaborativeHead.mockImplementation((_workspaceId, projectId) =>
      Promise.resolve(projectHead(projectId === GRAPH_A_ID ? created : graphB)),
    );
    stubOpen(graphB);
    const { options } = lifecycleOptions(null);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    await React.act(async () => {
      hook.result.current.setGraphName("Local draft");
    });
    let savePromise!: Promise<SaveOutcome>;
    await React.act(async () => {
      savePromise = hook.result.current.saveCurrentGraph();
      await Promise.resolve();
    });
    // Back or Forward mid-save: the Project does not exist yet, so it asks.
    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await hook.rerender(options);
    await React.act(async () => hook.result.current.resolveLeave(true));
    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_B_ID);

    await React.act(async () => {
      createResponse.resolve({ id: created.id });
      await savePromise;
    });

    expect(hook.result.current.activeGraph?.id).toBe(GRAPH_B_ID);
    expect(hook.result.current.graphName).toBe("Graph B");
    expect(router.replace).not.toHaveBeenCalled();
    expect(graphSummaryRefresh).toHaveBeenCalledWith(options.workspaceId);
  });

  it("does not let a late active-delete response clear a graph opened by navigation", async () => {
    const graphA = savedGraph(GRAPH_A_ID, "Graph A");
    const graphB = savedGraph(GRAPH_B_ID, "Graph B");
    const deleteResponse = deferred<void>();
    stubOpen(graphA);
    api.getCollaborativeHead.mockImplementation((_workspaceId, projectId) =>
      Promise.resolve(projectHead(projectId === GRAPH_A_ID ? graphA : graphB)),
    );
    api.deleteProject.mockReturnValue(deleteResponse.promise);
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID);
    const hook = await renderHook(useSavedGraphLifecycle, options);
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);

    let deletePromise!: Promise<void>;
    await React.act(async () => {
      deletePromise = hook.result.current.removeSavedGraph(
        savedGraphSummary(graphA),
      );
      await Promise.resolve();
    });
    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_B_ID);
    const canvasReplacementCount = callbacks.replaceDocument.mock.calls.length;

    await React.act(async () => {
      deleteResponse.resolve();
      await deletePromise;
    });

    expect(hook.result.current.activeGraph?.id).toBe(GRAPH_B_ID);
    expect(hook.result.current.graphName).toBe("Graph B");
    expect(router.replace).not.toHaveBeenCalled();
    expect(callbacks.clearGraphSecretStatuses).not.toHaveBeenCalled();
    expect(callbacks.replaceDocument).toHaveBeenCalledTimes(
      canvasReplacementCount,
    );
    expect(graphSummaryRefresh).toHaveBeenCalledWith(options.workspaceId);
    expect(callbacks.refreshNodeRegistry).toHaveBeenCalledOnce();
  });

  it("aborts an in-flight open and skips its trailing mutations on unmount", async () => {
    const graph = savedGraph(GRAPH_A_ID, "Graph A");
    const response = deferred<CollaborativeHead>();
    let requestSignal: AbortSignal | undefined;
    api.getCollaborativeHead.mockImplementation(
      (_workspaceId, _projectId, signal) => {
        requestSignal = signal;
        return response.promise;
      },
    );
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID);
    const hook = await renderHook(useSavedGraphLifecycle, options);
    expect(hook.result.current.openingGraphId).toBe(GRAPH_A_ID);

    await hook.unmount();
    expect(requestSignal?.aborted).toBe(true);

    response.resolve(projectHead(graph));
    await flushAsyncWork();
    expect(callbacks.replaceDocument).not.toHaveBeenCalled();
    expect(callbacks.requestCanvasRefit).not.toHaveBeenCalled();
  });

  it("routes a newly created graph before secret refresh finishes", async () => {
    const secretRefresh = deferred<boolean>();
    stubCreate(GRAPH_A_ID, savedGraph(GRAPH_A_ID, "Created graph"));
    const refreshSecrets = vi.fn(() => secretRefresh.promise);
    const { options, callbacks } = lifecycleOptions(null, refreshSecrets);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    await React.act(async () => {
      hook.result.current.setGraphName("Created graph");
    });
    let savePromise!: Promise<SaveOutcome>;
    await React.act(async () => {
      savePromise = hook.result.current.saveCurrentGraph("Created graph");
      await Promise.resolve();
    });
    await waitFor(() => refreshSecrets.mock.calls.length === 1);
    await flushAsyncWork();

    expect(hook.result.current.activeGraph?.id).toBe(GRAPH_A_ID);
    expect(router.replace).toHaveBeenCalledWith(
      `/workspaces/team/projects/${GRAPH_A_ID}`,
      { scroll: false },
    );
    expect(callbacks.replaceDocument).not.toHaveBeenCalled();
    const routeOrder = router.replace.mock.invocationCallOrder.at(0);
    const secretRefreshOrder = refreshSecrets.mock.invocationCallOrder.at(0);
    if (routeOrder === undefined || secretRefreshOrder === undefined) {
      throw new Error("Expected routing and secret refresh to both run");
    }
    expect(routeOrder).toBeLessThan(secretRefreshOrder);

    await React.act(async () => {
      secretRefresh.resolve(true);
      await savePromise;
    });
  });

  describe("leaving the page", () => {
    function fireBeforeUnload(): boolean {
      const event = new Event("beforeunload", {
        cancelable: true,
        bubbles: true,
      });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }

    async function openJournaledGraph(name: string) {
      stubOpen(savedGraph(GRAPH_A_ID, name, 4));
      const rendered = lifecycleOptions(GRAPH_A_ID);
      const hook = await renderHook(useSavedGraphLifecycle, rendered.options);
      await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);
      return { ...rendered, hook };
    }

    it("stays silent when the room journal already holds the canvas", async () => {
      const { options, hook } = await openJournaledGraph("Journal holds it");

      // An edit the room has recorded but no checkpoint has captured yet.
      await React.act(async () => {
        await hook.rerender({
          ...options,
          document: {
            ...options.document,
            name: "Renamed after a journal write",
          },
        });
      });

      expect(hook.result.current.isDirty).toBe(false);
      expect(fireBeforeUnload()).toBe(false);
    });

    it("opens a new graph without asking when the journal holds the canvas", async () => {
      const { options, hook } = await openJournaledGraph("Journal holds it");
      await React.act(async () => {
        await hook.rerender({
          ...options,
          document: {
            ...options.document,
            name: "Renamed after a journal write",
          },
        });
      });

      await React.act(async () => {
        hook.result.current.requestNewGraph();
      });

      expect(window.confirm).not.toHaveBeenCalled();
    });

    it("leaves without asking when the room refused edits while reconnecting", async () => {
      const { options, hook } = await openJournaledGraph("Refused edits");
      expect(fireBeforeUnload()).toBe(false);

      await React.act(async () => {
        await hook.rerender({ ...options, hasUnsyncedRoomEdits: true });
      });

      expect(fireBeforeUnload()).toBe(false);
      await React.act(async () => {
        hook.result.current.requestNewGraph();
      });
      expect(window.confirm).not.toHaveBeenCalled();
    });

    it("asks once before leaving while the room holds unconfirmed commands", async () => {
      const { options, hook } = await openJournaledGraph("Pending edits");
      await React.act(async () => {
        await hook.rerender({ ...options, hasPendingRoomCommands: true });
      });

      await React.act(async () => {
        hook.result.current.requestNewGraph();
      });
      expect(hook.result.current.leaveRequest).not.toBeNull();
      expect(window.confirm).not.toHaveBeenCalled();
      expect(fireBeforeUnload()).toBe(false);

      await React.act(async () => {
        hook.result.current.resolveLeave(false);
      });
      expect(hook.result.current.leaveRequest).toBeNull();
    });

    it("keeps the question after the room confirms the commands", async () => {
      const { options, hook } = await openJournaledGraph("Confirmed late");
      await hook.rerender({ ...options, hasPendingRoomCommands: true });
      const proceed = vi.fn();
      await React.act(async () => hook.result.current.guardLeave(proceed));

      await hook.rerender(options);
      const stillAsked = hook.result.current.leaveRequest;
      await React.act(async () => hook.result.current.resolveLeave(true));

      expect(stillAsked).not.toBeNull();
      expect(proceed).toHaveBeenCalledOnce();
    });

    it("leaves without asking while the graph exists only in this tab", async () => {
      const { options } = lifecycleOptions(
        null,
        undefined,
        blankCanvas("Drawn but never saved"),
      );
      await renderHook(useSavedGraphLifecycle, options);

      expect(fireBeforeUnload()).toBe(false);
    });

    it("stays silent for an empty canvas nobody has drawn on", async () => {
      await renderHook(useSavedGraphLifecycle, lifecycleOptions(null).options);

      expect(fireBeforeUnload()).toBe(false);
    });
  });
});

describe("useSavedGraphLifecycle one canvas per Project", () => {
  const framedDocument: CanvasDocument = {
    ...emptyCanvasDocument(),
    graphs: [
      {
        id: "reports",
        name: "Reports",
        color: "#475569",
        empty_position: { x: 0, y: 0 },
      },
      {
        id: "maps",
        name: "Maps",
        color: "#475569",
        empty_position: { x: 400, y: 0 },
      },
    ],
  };

  it("opens every Graph of a Project on its one canvas", async () => {
    stubOpen({
      ...savedGraph(GRAPH_A_ID, "Archive", 6),
      document: framedDocument,
    });
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID);

    const hook = await renderHook(useSavedGraphLifecycle, options);
    await waitFor(() => hook.result.current.activeGraph !== null);

    expect(hook.result.current.activeGraph).toMatchObject({
      id: GRAPH_A_ID,
      revision: 6,
    });
    expect(hook.result.current.graphName).toBe("Archive");
    expect(
      callbacks.replaceDocument.mock.calls[0]?.[0].graphs.map(
        (graph: { name: string }) => graph.name,
      ),
    ).toEqual(["Reports", "Maps"]);
    expect(api.listProjectInstances.mock.calls[0]?.slice(0, 2)).toEqual([
      "workspace-1",
      GRAPH_A_ID,
    ]);
  });

  it("opens a Project that holds no Graph", async () => {
    stubOpen(savedGraph(GRAPH_A_ID, "Empty project"));
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID);

    const hook = await renderHook(useSavedGraphLifecycle, options);
    await waitFor(() => hook.result.current.activeGraph !== null);

    expect(hook.result.current.persistenceError).toBeNull();
    expect(callbacks.replaceDocument).toHaveBeenCalledOnce();
  });

  it("saves the frames of a draft with its canvas", async () => {
    const draft = authoredGraphDocument({
      name: "Framed draft",
      document: framedDocument,
    });
    stubCreate(GRAPH_A_ID, {
      ...savedGraph(GRAPH_A_ID, "Framed draft"),
      document: framedDocument,
    });
    const { options } = lifecycleOptions(null, undefined, draft);
    const hook = await renderHook(useSavedGraphLifecycle, options);

    await React.act(async () => {
      await hook.result.current.saveCurrentGraph();
    });

    expect(submittedDocuments()[0]?.graphs).toEqual(framedDocument.graphs);
  });
});

describe("useSavedGraphLifecycle card ownership", () => {
  const sourceSpec: NodeSpec = nodeSpecFixture({
    operator_id: "test.source",
    title: "Source",
    description: "Source",
    outputs: [
      artifactPortFixture({
        name: "output",
        title: "Output",
        direction: "output",
        required: false,
      }),
    ],
  });

  const producerNode = {
    id: "node-a",
    kind: "builtin" as const,
    operator_id: "test.source",
    operator_version: 1,
    config: {},
    input_plugs: [],
    refresh_generation: 0,
    artifact_type_bindings: [],
    position: { x: 0, y: 0 },
    layout: null,
  };

  const savedCard: CanvasDocument["cards"][number] = {
    id: "card-1",
    graph_id: null,
    position: { x: 320, y: 0 },
    layout: null,
    mode: null,
    source: {
      kind: "output",
      node_id: "node-a",
      port: "output",
      projection: null,
      route_offset: null,
    },
    title: null,
  };

  function projectWithCard(): StoredProject {
    return {
      ...savedGraph(GRAPH_A_ID, "Graph with cards", 4),
      document: {
        ...emptyCanvasDocument(),
        nodes: [producerNode],
        cards: [savedCard],
      },
    };
  }

  it("saves a new graph without the artifact cards of the graph opened before it", async () => {
    stubOpen(projectWithCard());
    stubCreate(GRAPH_B_ID, savedGraph(GRAPH_B_ID, "Untitled workflow", 1));
    const { options } = lifecycleOptions(GRAPH_A_ID);
    options.registry = { ...registry, nodes: [sourceSpec] };
    const props = (initialGraphId: string | null) => ({
      ...options,
      initialGraphId,
      document: { ...options.document },
    });
    const hook = await renderHook(useSavedGraphLifecycle, props(GRAPH_A_ID));
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);
    await hook.rerender(props(GRAPH_A_ID));
    expect(options.document.cards).toEqual([savedCard]);

    // Starting a new graph moves the route and renders the blank draft over the top.
    await React.act(async () => {
      hook.result.current.requestNewGraph();
    });
    expect(router.push).toHaveBeenCalledWith("/workspaces/team/projects/new", {
      scroll: false,
    });
    await hook.rerender(props(null));
    await hook.rerender(props(null));
    expect(hook.result.current.activeGraph).toBeNull();
    expect(options.document.cards).toEqual([]);

    await React.act(async () => {
      await hook.result.current.saveCurrentGraph("Next project");
    });

    expect(submittedDocuments()).toEqual([emptyCanvasDocument()]);
  });

  it("keeps the cards a collaborator moved during a delete on the draft it keeps", async () => {
    const stored = projectWithCard();
    const movedCard = { ...savedCard, position: { x: 999, y: 0 } };
    stubOpen(stored);
    const deleteResponse = deferred<void>();
    api.deleteProject.mockReturnValue(deleteResponse.promise);
    const { options, callbacks } = lifecycleOptions(GRAPH_A_ID);
    options.registry = { ...registry, nodes: [sourceSpec] };
    const hook = await renderHook(useSavedGraphLifecycle, options);
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);

    let deletePromise!: Promise<void>;
    await React.act(async () => {
      deletePromise = hook.result.current.removeSavedGraph(
        savedGraphSummary(stored),
      );
      await Promise.resolve();
    });
    // The card moves while the delete is in flight. Local editing is paused for the
    // whole delete, so this can only be a command that arrived from the room.
    const moved = { ...options.document, cards: [movedCard] };
    await hook.rerender({ ...options, document: moved });
    await React.act(async () => {
      deleteResponse.resolve();
      await deletePromise;
    });

    // Only the open wrote the canvas: the delete left it as the room had it.
    expect(callbacks.replaceDocument).toHaveBeenCalledOnce();
    expect(hook.result.current.persistenceError).toContain(
      "remain as an unsaved draft",
    );
  });
});

describe("useSavedGraphLifecycle first save", () => {
  const draftDocument = blankCanvas("My draft");

  /** The head a first save creates. */
  function createdHead(
    overrides: Parameters<typeof projectHead>[1] = {},
  ): CollaborativeHead {
    return projectHead(savedGraph(GRAPH_A_ID, "My draft"), overrides);
  }

  async function renderDraft() {
    api.getCollaborativeHead.mockResolvedValue(createdHead());
    const rendered = lifecycleOptions(null, undefined, draftDocument);
    const options = rendered.options;
    const hook = await renderHook(useSavedGraphLifecycle, options);
    const save = async (): Promise<SaveOutcome> => {
      let outcome!: SaveOutcome;
      await React.act(async () => {
        outcome = await hook.result.current.saveCurrentGraph();
      });
      return outcome;
    };
    return { ...rendered, hook, save };
  }

  it("answers saved once the Project exists and remembers it", async () => {
    const { hook, save } = await renderDraft();

    const outcome = await save();

    expect(outcome).toBe("saved");
    expect(hook.result.current.createdFromDraftProjectId).toBe(GRAPH_A_ID);
  });

  it("answers failed when the Project cannot be created", async () => {
    api.createProject.mockRejectedValueOnce(new Error("Connection lost"));
    const { hook, save } = await renderDraft();

    const outcome = await save();

    expect(outcome).toBe("failed");
    expect(hook.result.current.persistenceError).toBe("Connection lost");
    expect(hook.result.current.createdFromDraftProjectId).toBeNull();
  });

  it("answers failed for a draft with no name, without creating anything", async () => {
    const { options } = lifecycleOptions(null, undefined, {
      ...draftDocument,
      name: "  ",
    });
    const hook = await renderHook(useSavedGraphLifecycle, options);

    let outcome!: SaveOutcome;
    await React.act(async () => {
      outcome = await hook.result.current.saveCurrentGraph();
    });

    expect(outcome).toBe("failed");
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it("answers skipped for a canvas that already has its Project", async () => {
    const { save } = await renderDraft();
    await save();

    const outcome = await save();

    expect(outcome).toBe("skipped");
    expect(api.createProject).toHaveBeenCalledTimes(1);
  });

  it("keeps the canvas when the room's first head is what it saved", async () => {
    const { hook, save, callbacks } = await renderDraft();
    await save();

    React.act(() => {
      hook.result.current.syncFromCollaborativeHead(createdHead());
    });

    expect(callbacks.replaceDocument).not.toHaveBeenCalled();
  });

  it("rebuilds for a head after the first", async () => {
    const { hook, save, callbacks } = await renderDraft();
    await save();
    React.act(() => {
      hook.result.current.syncFromCollaborativeHead(createdHead());
    });

    React.act(() => {
      hook.result.current.syncFromCollaborativeHead(createdHead());
    });

    expect(callbacks.replaceDocument).toHaveBeenCalledOnce();
  });

  it.each([
    ["moved on", { collaborationSequence: 2 }],
    ["was restored to another epoch", { roomEpoch: "another-epoch" }],
  ])("rebuilds when the first head has %s", async (_case, overrides) => {
    const { hook, save, callbacks } = await renderDraft();
    await save();

    React.act(() => {
      hook.result.current.syncFromCollaborativeHead(createdHead(overrides));
    });

    expect(callbacks.replaceDocument).toHaveBeenCalledOnce();
  });

  it("rebuilds when the canvas changed after it was saved", async () => {
    const { hook, save, callbacks, options } = await renderDraft();
    await save();
    await hook.rerender({
      ...options,
      document: { ...draftDocument, name: "Edited since" },
    });

    React.act(() => {
      hook.result.current.syncFromCollaborativeHead(createdHead());
    });

    expect(callbacks.replaceDocument).toHaveBeenCalledOnce();
  });

  it("routes to the Project it created when its head cannot be read", async () => {
    const { hook, save } = await renderDraft();
    api.getCollaborativeHead.mockRejectedValueOnce(new Error("Gone"));

    const outcome = await save();
    const retried = await save();

    expect(outcome).toBe("saved");
    expect(retried).toBe("skipped");
    expect(api.createProject).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith(
      `/workspaces/team/projects/${GRAPH_A_ID}`,
      { scroll: false },
    );
    expect(hook.result.current.createdFromDraftProjectId).toBe(GRAPH_A_ID);
  });

  it("locks the canvas until the Project it could not read opens", async () => {
    const { hook, save, options } = await renderDraft();
    api.getCollaborativeHead.mockRejectedValueOnce(new Error("Gone"));

    await save();
    const lockedBeforeRoute = hook.result.current.persistenceOperationBusy;
    const openingBeforeRoute = hook.result.current.openingGraphId;
    await hook.rerender({ ...options, initialGraphId: GRAPH_A_ID });
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_A_ID);

    expect(lockedBeforeRoute).toBe(true);
    expect(openingBeforeRoute).toBe(GRAPH_A_ID);
    expect(hook.result.current.openingGraphId).toBeNull();
    expect(hook.result.current.persistenceOperationBusy).toBe(false);
  });

  it("does not ask before leaving a draft whose Project exists", async () => {
    const { hook, save } = await renderDraft();
    api.getCollaborativeHead.mockRejectedValueOnce(new Error("Gone"));
    await save();
    const proceed = vi.fn();

    React.act(() => hook.result.current.guardLeave(proceed));

    expect(proceed).toHaveBeenCalledOnce();
  });

  it("can save the next blank draft before the route has moved", async () => {
    window.history.replaceState(null, "", "/workspaces/team/projects/new");
    const { hook, save, options } = await renderDraft();
    api.getCollaborativeHead.mockRejectedValueOnce(new Error("Gone"));
    await save();
    await React.act(async () => hook.result.current.requestNewGraph());
    await hook.rerender({ ...options, document: { ...draftDocument } });

    const outcome = await save();

    expect(outcome).toBe("saved");
    expect(api.createProject).toHaveBeenCalledTimes(2);
  });

  it("forgets the adopted draft once another Project is open", async () => {
    const { hook, save, options } = await renderDraft();
    await save();

    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });

    expect(hook.result.current.createdFromDraftProjectId).toBeNull();
  });

  it("forgets the adopted draft when a new blank one is shown", async () => {
    window.history.replaceState(null, "", "/workspaces/team/projects/new");
    const { hook, save, callbacks } = await renderDraft();
    await save();
    const generation = hook.result.current.draftScopeGeneration;

    await React.act(async () => hook.result.current.requestNewGraph());
    React.act(() => {
      hook.result.current.syncFromCollaborativeHead(createdHead());
    });

    expect(hook.result.current.createdFromDraftProjectId).toBeNull();
    expect(hook.result.current.draftScopeGeneration).toBe(generation + 1);
    // The blank draft's replacement, then the head's: the handoff is gone.
    expect(callbacks.replaceDocument).toHaveBeenCalledTimes(2);
  });

  it("starts a new creation attempt after a new blank draft", async () => {
    window.history.replaceState(null, "", "/workspaces/team/projects/new");
    api.createProject.mockRejectedValue(new Error("Connection lost"));
    const { hook, save, options } = await renderDraft();
    await save();

    await React.act(async () => hook.result.current.requestNewGraph());
    await React.act(async () => hook.result.current.resolveLeave(true));
    // The person draws the same thing again.
    await hook.rerender({ ...options, document: { ...draftDocument } });
    await save();

    const [first, second] = api.createProject.mock.calls;
    expect(second?.[1].command_id).not.toBe(first?.[1].command_id);
    expect(second?.[1].project_id).not.toBe(first?.[1].project_id);
  });

  it("asks before leaving a draft that is not saved", async () => {
    const { hook } = await renderDraft();
    const proceed = vi.fn();

    React.act(() => hook.result.current.guardLeave(proceed));

    expect(proceed).not.toHaveBeenCalled();
    expect(hook.result.current.leaveRequest).not.toBeNull();
  });

  it("asks before Back or Forward replaces a draft that is not saved", async () => {
    const { hook, options, callbacks } = await renderDraft();

    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });

    expect(hook.result.current.leaveRequest).not.toBeNull();
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/workspaces/team/projects/new",
      { scroll: false },
    );
    expect(callbacks.replaceDocument).not.toHaveBeenCalled();
    expect(api.getCollaborativeHead).not.toHaveBeenCalled();
  });

  it("keeps the draft and its address when the person stays", async () => {
    const { hook, options, callbacks } = await renderDraft();
    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await hook.rerender(options);

    await React.act(async () => hook.result.current.resolveLeave(false));

    expect(hook.result.current.leaveRequest).toBeNull();
    expect(hook.result.current.graphName).toBe("My draft");
    expect(router.push).toHaveBeenCalledOnce();
    expect(callbacks.replaceDocument).not.toHaveBeenCalled();
  });

  it("opens where history went when the person leaves", async () => {
    const { hook, options } = await renderDraft();
    api.getCollaborativeHead.mockResolvedValue(
      projectHead(savedGraph(GRAPH_B_ID, "Graph B")),
    );
    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await hook.rerender(options);

    await React.act(async () => hook.result.current.resolveLeave(true));
    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await waitFor(() => hook.result.current.activeGraph?.id === GRAPH_B_ID);

    expect(router.push).toHaveBeenLastCalledWith(
      `/workspaces/team/projects/${GRAPH_B_ID}`,
      { scroll: false },
    );
    expect(hook.result.current.leaveRequest).toBeNull();
  });

  it("does not let a first save finishing late undo a Leave", async () => {
    const { hook, options } = await renderDraft();
    const created = deferred<{ id: string }>();
    api.createProject.mockReturnValue(created.promise);
    let save!: Promise<SaveOutcome>;
    await React.act(async () => {
      save = hook.result.current.saveCurrentGraph();
    });
    await hook.rerender({ ...options, initialGraphId: GRAPH_B_ID });
    await hook.rerender(options);
    await React.act(async () => hook.result.current.resolveLeave(true));

    await React.act(async () => {
      created.resolve({ id: GRAPH_A_ID });
      await save;
    });

    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenLastCalledWith(
      `/workspaces/team/projects/${GRAPH_B_ID}`,
      { scroll: false },
    );
  });

  it("does not route to a first save that lands after Leave", async () => {
    const { hook } = await renderDraft();
    const created = deferred<{ id: string }>();
    api.createProject.mockReturnValue(created.promise);
    let save!: Promise<SaveOutcome>;
    await React.act(async () => {
      save = hook.result.current.saveCurrentGraph();
    });
    const proceed = vi.fn();
    React.act(() => hook.result.current.guardLeave(proceed));
    await React.act(async () => hook.result.current.resolveLeave(true));

    let outcome!: SaveOutcome;
    await React.act(async () => {
      created.resolve({ id: GRAPH_A_ID });
      outcome = await save;
    });

    expect(proceed).toHaveBeenCalledOnce();
    expect(outcome).toBe("skipped");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("closes the prompt once the draft has reached the server", async () => {
    const { hook, save } = await renderDraft();
    React.act(() => hook.result.current.guardLeave(vi.fn()));
    const asked = hook.result.current.leaveRequest;

    await save();

    expect(asked).not.toBeNull();
    expect(hook.result.current.leaveRequest).toBeNull();
  });

  it("leaves an untouched draft without asking", async () => {
    const { options } = lifecycleOptions(null, undefined, {
      ...draftDocument,
      name: NEW_GRAPH_NAME,
    });
    const hook = await renderHook(useSavedGraphLifecycle, options);
    const proceed = vi.fn();

    React.act(() => hook.result.current.guardLeave(proceed));

    expect(proceed).toHaveBeenCalledOnce();
  });
});
