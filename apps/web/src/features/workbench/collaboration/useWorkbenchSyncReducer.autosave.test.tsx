// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NodeRegistry, SavedGraphDocument } from "@/lib/api";

import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { WorkbenchRoomCommandSync } from "../authoring/workbench-authoring-commands";
import { renderHook } from "../test/renderHook";
import { NEW_GRAPH_NAME } from "./saved-graph-dirtiness";
import {
  useWorkbenchSyncReducer,
  type PresentationRoomSync,
} from "./useWorkbenchSyncReducer";

const api = vi.hoisted(() => ({
  createProject: vi.fn(),
  getCollaborativeHead: vi.fn(),
}));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const replaceDocument = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  listGraphInstances: vi.fn().mockResolvedValue({ instances: [] }),
}));

vi.mock("@/hooks/use-api", () => {
  const refresh = vi.fn();
  return {
    useProjectSummaryRefresh: () => refresh,
    useWorkspaceProjects: () => ({
      data: { projects: [] },
      error: undefined,
      isLoading: false,
      isValidating: false,
    }),
  };
});

vi.mock("@/lib/api/projects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/projects")>()),
  createProject: api.createProject,
  getCollaborativeHead: api.getCollaborativeHead,
}));

/** A room that never connects: these tests watch the draft, not the room. */
class SilentWebSocket {
  static readonly opened: string[] = [];
  readonly readyState = 0;
  constructor(url: string) {
    SilentWebSocket.opened.push(url);
  }
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

const PROJECT_ID = "00000000-0000-4000-8000-00000000000a";

const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  artifact_types: [],
  artifact_conversions: [],
  nodes: [],
};

const draft: AuthoredGraphDocument = {
  name: "My draft",
  nodes: [],
  edges: [],
  origins: [],
  agents: [],
};

const noop = () => undefined;
const refreshNodeSecretStatuses = async () => true;

interface HarnessProps {
  readonly projectId: string | null;
  readonly executionRunning: boolean;
  readonly name?: string;
}

function useHarness({ projectId, executionRunning, name }: HarnessProps) {
  const authoredDocumentRef = React.useRef(draft);
  const roomCommandSyncRef = React.useRef<WorkbenchRoomCommandSync>({
    submitLocal: noop,
  });
  const presentationRoomSyncRef = React.useRef<PresentationRoomSync>({
    submitReplace: noop,
    submitMove: noop,
    submitMoveAnnotations: noop,
  });
  return useWorkbenchSyncReducer({
    workspaceId: "workspace-1",
    workspaceSlug: "team",
    projectId,
    registry,
    document: name === undefined ? draft : { ...draft, name },
    executionRunning,
    replaceDocument,
    replacePresentation: noop,
    updateDocumentName: noop,
    refreshNodeSecretStatuses,
    clearGraphSecretStatuses: noop,
    clearPendingConnectionRoute: noop,
    clearRunError: noop,
    closeNodeLibrary: noop,
    requestCanvasRefit: noop,
    refreshNodeRegistry: noop,
    applyAuthoringCommands: noop,
    setCardLayer: noop,
    authoredDocumentRef,
    setRunError: noop,
    canEditProject: true,
    canCreateProject: true,
    canvasReady: true,
    selectedNodeIds: [],
    screenToCanvasPoint: () => null,
    cellToWorldOrigin: (col, row) => ({ x: col, y: row }),
    roomCommandSyncRef,
    presentationRoomSyncRef,
  });
}

const onDraft: HarnessProps = { projectId: null, executionRunning: false };

async function advance(ms: number) {
  await React.act(async () => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  SilentWebSocket.opened.length = 0;
  router.push.mockReset();
  replaceDocument.mockReset();
  vi.stubGlobal("WebSocket", SilentWebSocket);
  api.createProject.mockReset().mockResolvedValue({ id: PROJECT_ID });
  const document: SavedGraphDocument = {
    schema_version: 7,
    nodes: [],
    edges: [],
    origins: [],
    agents: [],
    presentation: {
      cards: [],
      links: [],
      bindings: [],
      annotations: [],
      views: [],
    },
  };
  api.getCollaborativeHead.mockReset().mockResolvedValue({
    project_id: PROJECT_ID,
    name: "My draft",
    room_epoch: "epoch",
    collaboration_sequence: 1,
    checkpoint_sequence: 1,
    checkpoint_revision: 1,
    updated_at: "2026-12-01T00:00:00Z",
    document: { graphs: [{ id: "main", name: "Main", document }] },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("draft autosave in the Workbench", () => {
  it("waits for a run to end", async () => {
    const hook = await renderHook(useHarness, {
      ...onDraft,
      executionRunning: true,
    });
    await advance(5000);
    const callsWhileRunning = api.createProject.mock.calls.length;

    await hook.rerender(onDraft);
    await advance(1000);

    expect(callsWhileRunning).toBe(0);
    expect(api.createProject).toHaveBeenCalledTimes(1);
  });

  it("pauses for a gesture and saves once after it", async () => {
    const hook = await renderHook(useHarness, onDraft);
    const setHold = hook.result.current.setAutosaveHold;

    await React.act(async () => setHold("gesture", "drag", true));
    await advance(5000);
    const callsWhileHeld = api.createProject.mock.calls.length;
    await React.act(async () => setHold("gesture", "drag", false));
    await advance(5000);

    expect(callsWhileHeld).toBe(0);
    expect(api.createProject).toHaveBeenCalledTimes(1);
    expect(hook.result.current.setAutosaveHold).toBe(setHold);
  });

  it("saves a draft at once by hand, and only once", async () => {
    const hook = await renderHook(useHarness, onDraft);

    await React.act(async () => hook.result.current.triggerManualSave());
    const callsAtOnce = api.createProject.mock.calls.length;
    await advance(5000);

    expect(callsAtOnce).toBe(1);
    expect(api.createProject).toHaveBeenCalledTimes(1);
    expect(hook.result.current.createdFromDraftProjectId).toBe(PROJECT_ID);
  });

  it("saves nothing while the leave prompt asks, and saves after Stay", async () => {
    const hook = await renderHook(useHarness, onDraft);

    await React.act(async () => hook.result.current.guardLeave(noop));
    await advance(5000);
    const callsWhileAsked = api.createProject.mock.calls.length;
    await React.act(async () => hook.result.current.resolveLeave(false));
    await advance(1000);

    expect(callsWhileAsked).toBe(0);
    expect(api.createProject).toHaveBeenCalledTimes(1);
  });

  it("does not save the draft the person chose to leave", async () => {
    const hook = await renderHook(useHarness, onDraft);
    const proceed = vi.fn();
    await React.act(async () => hook.result.current.guardLeave(proceed));

    await React.act(async () => hook.result.current.resolveLeave(true));
    await advance(5000);

    expect(proceed).toHaveBeenCalledOnce();
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it("holds Back from a draft away from the room until the person stays", async () => {
    const hook = await renderHook(useHarness, onDraft);

    await hook.rerender({ ...onDraft, projectId: PROJECT_ID });
    const followedOnBack = hook.result.current.effectiveProjectId;
    const askedOnBack = hook.result.current.leaveRequest;
    const openedOnBack = [...SilentWebSocket.opened];
    await hook.rerender(onDraft);
    await React.act(async () => hook.result.current.resolveLeave(false));
    const followedAfterStay = hook.result.current.effectiveProjectId;
    await advance(1000);

    expect(openedOnBack).toEqual([]);
    expect(followedOnBack).toBeNull();
    expect(askedOnBack).not.toBeNull();
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/workspaces/team/projects/new",
      { scroll: false },
    );
    expect(followedAfterStay).toBeNull();
    expect(replaceDocument).not.toHaveBeenCalled();
    // The kept draft is still the one autosave writes.
    expect(api.createProject).toHaveBeenCalledExactlyOnceWith(
      "workspace-1",
      expect.objectContaining({ name: "My draft" }),
    );
  });

  it("opens the held Project's room once the person leaves", async () => {
    const hook = await renderHook(useHarness, onDraft);
    await hook.rerender({ ...onDraft, projectId: PROJECT_ID });
    await hook.rerender(onDraft);
    const openedWhileAsked = [...SilentWebSocket.opened];

    await React.act(async () => hook.result.current.resolveLeave(true));
    await hook.rerender({ ...onDraft, projectId: PROJECT_ID });
    await advance(5000);

    expect(openedWhileAsked).toEqual([]);
    expect(router.push).toHaveBeenLastCalledWith(
      `/workspaces/team/projects/${PROJECT_ID}`,
      { scroll: false },
    );
    expect(hook.result.current.effectiveProjectId).toBe(PROJECT_ID);
    expect(SilentWebSocket.opened).toEqual([
      expect.stringContaining(PROJECT_ID),
    ]);
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it("follows Back at once from a draft nobody has touched", async () => {
    const untouched = { ...onDraft, name: NEW_GRAPH_NAME };
    const hook = await renderHook(useHarness, untouched);

    await hook.rerender({ ...untouched, projectId: PROJECT_ID });

    expect(hook.result.current.effectiveProjectId).toBe(PROJECT_ID);
    expect(hook.result.current.leaveRequest).toBeNull();
    expect(SilentWebSocket.opened).toEqual([
      expect.stringContaining(PROJECT_ID),
    ]);
  });

  it("never saves an existing Project", async () => {
    const hook = await renderHook(useHarness, {
      ...onDraft,
      projectId: PROJECT_ID,
    });

    await React.act(async () => hook.result.current.triggerManualSave());
    await advance(5000);

    expect(api.createProject).not.toHaveBeenCalled();
    expect(hook.result.current.autosaveStatus).toBe("idle");
  });
});
