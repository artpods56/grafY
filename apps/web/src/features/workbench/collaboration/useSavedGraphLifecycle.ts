"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import {
  useProjectSummaryRefresh,
  useWorkspaceProjects,
} from "@/hooks/use-api";
import {
  type CollaborativeHead,
  type SavedGraph,
  type NodeRegistry,
  type RunNodeResult,
  type SavedGraphNode,
  type SavedGraphSummary,
} from "@/lib/api";
import {
  createProject,
  deleteProject,
  getCollaborativeHead,
  graphFromProjectHead,
} from "@/lib/api/projects";
import { createUuid } from "../authoring/uuid";
import { loadInstanceSnapshot } from "../execution/run-execution/state";
import {
  nodeSecretDependencyRevision,
  nodeSecretInputs,
} from "../authoring/node-secrets";
import { workflowNodeIsSupported } from "../authoring/types";
import { ApiError } from "@/lib/api/client";
import {
  hydrateAuthoredGraphDocument,
  hydrateSavedGraph,
  savedGraphFingerprint,
} from "../authoring/saved-graph";
import {
  emptyGraphPresentation,
  type GraphPresentation,
} from "../artifacts/card-presentation";
import {
  createGraphDraft,
  type AuthoredGraphDocument,
} from "../authoring/graph-document";
import type { WorkflowNode } from "../execution/execution-plan";
import type { SaveOutcome } from "./graph-autosave-reducer";
import { NEW_PROJECT_ROUTE_ID, workbenchProjectPath } from "../routes";
import {
  FIRST_GRAPH_NAME,
  NEW_GRAPH_NAME,
  savedGraphDirtiness,
} from "./saved-graph-dirtiness";

/**
 * The Graph a canvas shows inside a Project: the one it already had open, and
 * otherwise the Project's first Graph. A canvas is one Graph, so the canvas
 * chooses — but a Project opened cold has no earlier choice to honour.
 */
function openGraphOf(
  head: CollaborativeHead,
  preferred: string | null,
): SavedGraph | null {
  const graphs = head.document.graphs;
  const preferredGraph =
    preferred === null
      ? undefined
      : graphs.find((graph) => graph.id === preferred);
  const chosen = preferredGraph ?? graphs[0];
  return chosen === undefined ? null : graphFromProjectHead(head, chosen.id);
}

function activeGraphFrom(
  head: CollaborativeHead,
  graph: SavedGraph,
): ActiveSavedGraph {
  return {
    id: head.project_id,
    graphId: graph.id,
    // Every Graph shares its Project head's collaboration sequence.
    revision: head.collaboration_sequence,
    roomEpoch: head.room_epoch,
    nodes: graph.document.nodes,
  };
}

/**
 * The authored body of one Graph: its name, its document, and the canvas layout
 * that sits beside it. The wire GraphDocument carries no name (a Graph's name
 * lives on the Graph, not its document) and omits `origins` when empty, while
 * the authoring model expects both fields to be present.
 */
interface DraftGraphDocument extends AuthoredGraphDocument {
  readonly presentation?: GraphPresentation;
}

function documentOfGraph(graph: SavedGraph): DraftGraphDocument {
  return {
    name: graph.name,
    nodes: graph.document.nodes.map((node) => ({ ...node })),
    edges: graph.document.edges.map((edge) => ({ ...edge })),
    origins: graph.document.origins
      ? graph.document.origins.map((origin) => ({ ...origin }))
      : [],
    // An Agent is canvas content, so opening a Graph has to carry it across like a node: a
    // document rebuilt field by field that forgot `agents` would save the canvas without the
    // cards the person was looking at.
    agents: (graph.document.agents ?? []).map((agent) => ({ ...agent })),
    presentation: presentationOf(graph),
  };
}

function presentationOf(graph: SavedGraph): GraphPresentation {
  const presentation = graph.document.presentation;
  return presentation === undefined
    ? emptyGraphPresentation()
    : {
        cards: [...presentation.cards],
        links: [...presentation.links],
        bindings: [...presentation.bindings],
        annotations: [...presentation.annotations],
        views: [...presentation.views],
      };
}

/**
 * The canvas' place in the server: one Graph, inside one Project.
 *
 * `id` is the Project the route names and the room is bound to; `graphId` is
 * which Graph of that Project this canvas is showing. A Run needs both, and
 * `revision` is the Project head's collaboration sequence.
 */
export interface ActiveSavedGraph {
  id: string;
  graphId: string;
  revision: number;
  roomEpoch?: string;
  nodes: readonly SavedGraphNode[];
}

/** The address a navigation of this canvas has already approved. */
export interface RouteApproval {
  get(): string | null;
  set(route: string | null): void;
}

export function createRouteApproval(): RouteApproval {
  let approved: string | null = null;
  return {
    get: () => approved,
    set: (route) => {
      approved = route;
    },
  };
}

interface UseSavedGraphLifecycleOptions {
  workspaceId: string;
  workspaceSlug: string;
  initialGraphId: string | null;
  registry: NodeRegistry | undefined;
  document: AuthoredGraphDocument;
  /** Shared artifact card presentation included in fingerprints and saves. */
  presentation?: GraphPresentation;
  replaceDocument: (
    document: AuthoredGraphDocument,
    overlayNodes?: readonly WorkflowNode[],
  ) => void;
  /**
   * Replace the artifact cards on the canvas with `presentation`. Every change of active
   * graph goes through here, so the cards the canvas draws and the cards the save body
   * sends are one value that moves together with the document.
   */
  replacePresentation: (presentation: GraphPresentation) => void;
  updateDocumentName: (name: string) => void;
  /**
   * Give the canvas the name its Graph already has on the server, without
   * sending it back to the room. `updateDocumentName` stands in when absent.
   */
  syncGraphName?: (name: string) => void;
  refreshNodeSecretStatuses: (
    graph: ActiveSavedGraph,
    nodes: readonly WorkflowNode[],
    signal?: AbortSignal,
  ) => Promise<boolean>;
  clearGraphSecretStatuses: () => void;
  clearPendingConnectionRoute: () => void;
  clearRunError: () => void;
  closeNodeLibrary: () => void;
  requestCanvasRefit: () => void;
  refreshNodeRegistry: () => void | Promise<unknown>;
  roomHead?: CollaborativeHead | null;
  roomSessionId?: string | null;
  hasPendingRoomCommands?: boolean;
  /**
   * Edits the room refused while it was connecting or reconnecting, which therefore
   * exist only in this tab. Edits that reach the room journal are durable the
   * moment they happen, so an uncheckpointed revision is not a reason to
   * interrupt a reload.
   */
  hasUnsyncedRoomEdits?: boolean;
  /** An owner that acts on the address before this hook sees it passes its own. */
  routeApproval?: RouteApproval;
}

export interface UseSavedGraphLifecycleResult {
  activeGraph: ActiveSavedGraph | null;
  graphName: string;
  setGraphName: (name: string) => void;
  currentFingerprint: string;
  isDirty: boolean;
  saving: boolean;
  openingGraphId: string | null;
  deletingGraphId: string | null;
  persistenceError: string | null;
  clearPersistenceError: () => void;
  dismissPersistenceError: (message: string) => void;
  persistenceOperationBusy: boolean;
  savedGraphs: readonly SavedGraphSummary[];
  savedGraphsLoading: boolean;
  savedGraphsRefreshing: boolean;
  savedGraphsError: string | null;
  refreshSavedGraphs: () => void;
  requestNewGraph: () => void;
  saveCurrentGraph: (nameOverride?: string) => Promise<SaveOutcome>;
  /** The Project this canvas' draft became; null for any other canvas. */
  createdFromDraftProjectId: string | null;
  /** Counts the blank drafts shown, so one draft's state never reaches the next. */
  draftScopeGeneration: number;
  openSavedGraph: (graphId: string) => Promise<void>;
  removeSavedGraph: (graph: SavedGraphSummary) => Promise<void>;
  syncFromCollaborativeHead: (head: CollaborativeHead) => void;
  /** The Graph of the Project the canvas shows; null before the first head. */
  openGraphId: string | null;
  openGraphInProject: (head: CollaborativeHead, graphId: string) => void;
  purgeLocalGraphState: () => void;
  /** A leave waiting for the person's answer; the frame asks in a kit dialog. */
  leaveRequest: { readonly proceed: () => void } | null;
  /** Runs `proceed` now, or asks first while leaving would lose work. */
  guardLeave: (proceed: () => void) => void;
  /** The answer to `leaveRequest`: leave, or stay. */
  resolveLeave: (leave: boolean) => void;
  /** The canvas shows a draft with work that exists only in this tab. */
  showsUnsavedDraft: boolean;
}

export function useSavedGraphLifecycle({
  workspaceId,
  workspaceSlug,
  initialGraphId,
  registry,
  document,
  presentation,
  replaceDocument,
  replacePresentation,
  updateDocumentName,
  syncGraphName,
  refreshNodeSecretStatuses,
  clearGraphSecretStatuses,
  clearPendingConnectionRoute,
  clearRunError,
  closeNodeLibrary,
  requestCanvasRefit,
  refreshNodeRegistry,
  roomHead = null,
  roomSessionId = null,
  hasPendingRoomCommands = false,
  hasUnsyncedRoomEdits = false,
  routeApproval: sharedRouteApproval,
}: UseSavedGraphLifecycleOptions): UseSavedGraphLifecycleResult {
  const router = useRouter();
  const {
    data: savedGraphList,
    error: savedGraphListError,
    isLoading: savedGraphsLoading,
    isValidating: savedGraphsRefreshing,
  } = useWorkspaceProjects(workspaceId);
  // Saving, deleting, and room rehydration must refresh every discovery
  // surface, not just this workspace's saved-graph list.
  const refreshGraphSummaries = useProjectSummaryRefresh();
  const [openedHead, setOpenedHead] = React.useState<CollaborativeHead | null>(
    null,
  );
  const [saving, setSaving] = React.useState(false);
  const [openingGraphId, setOpeningGraphId] = React.useState<string | null>(
    null,
  );
  const [deletingGraphId, setDeletingGraphId] = React.useState<string | null>(
    null,
  );
  const [persistenceError, setPersistenceError] = React.useState<string | null>(
    null,
  );
  const [createdFromDraftProjectId, setCreatedFromDraftProjectId] =
    React.useState<string | null>(null);
  if (
    createdFromDraftProjectId !== null &&
    initialGraphId !== null &&
    initialGraphId !== createdFromDraftProjectId
  ) {
    setCreatedFromDraftProjectId(null);
  }
  const [draftScopeGeneration, setDraftScopeGeneration] = React.useState(0);
  // Whether the canvas holds a draft: it did at `/projects/new`, and keeps it
  // until a head replaces it. A Project opened cold never held one.
  const [canvasHoldsDraft, setCanvasHoldsDraft] = React.useState(
    initialGraphId === null,
  );
  // What a first save left on the canvas, so the room's first head, which holds
  // the same thing, does not rebuild it.
  const handoffRef = React.useRef<{
    projectId: string;
    roomEpoch: string;
    sequence: number;
    canvasFingerprint: string;
  } | null>(null);
  const [ownRouteApproval] = React.useState(createRouteApproval);
  const routeApproval = sharedRouteApproval ?? ownRouteApproval;
  // Which Graph of the Project the canvas is showing. The route names the
  // Project, so an open has to carry the choice across a head refresh.
  const openGraphIdRef = React.useRef<string | null>(null);
  // The same choice as state, so the canvas chrome re-renders when it moves.
  const [openGraphId, setOpenGraphId] = React.useState<string | null>(null);
  const openRequestRef = React.useRef<AbortController | null>(null);
  const documentGenerationRef = React.useRef(0);
  const mountedRef = React.useRef(true);
  const currentFingerprintRef = React.useRef("");
  const documentNameRef = React.useRef(document.name);
  const emptyPresentation = React.useMemo(() => emptyGraphPresentation(), []);
  const presentationRef = React.useRef(presentation ?? emptyPresentation);
  const creatingRef = React.useRef(false);
  const creationAttemptRef = React.useRef<{
    fingerprint: string;
    workspaceId: string;
    project_id: string;
    command_id: string;
    graph_id: string;
  } | null>(null);
  const secretRefreshRef = React.useRef<{
    key: string;
    request: AbortController;
  } | null>(null);
  const liveHead = roomHead ?? openedHead;
  if (canvasHoldsDraft && liveHead !== null) setCanvasHoldsDraft(false);
  if (!canvasHoldsDraft && liveHead === null && initialGraphId === null) {
    setCanvasHoldsDraft(true);
  }
  const activeGraph = React.useMemo(() => {
    if (liveHead === null) return null;
    const graph = openGraphOf(liveHead, openGraphId);
    return graph === null ? null : activeGraphFrom(liveHead, graph);
  }, [liveHead, openGraphId]);

  const currentDraft = React.useMemo(
    () => createGraphDraft(document, presentation),
    [document, presentation],
  );
  const currentFingerprint = React.useMemo(
    () => savedGraphFingerprint(currentDraft),
    [currentDraft],
  );

  React.useLayoutEffect(() => {
    currentFingerprintRef.current = currentFingerprint;
    documentNameRef.current = document.name;
    presentationRef.current = presentation ?? emptyPresentation;
  }, [currentFingerprint, document.name, emptyPresentation, presentation]);

  const { isDirty, hasUnsavedDraft, persistenceOperationBusy } =
    savedGraphDirtiness({
      document,
      presentation: presentation ?? emptyPresentation,
      hasActiveGraph: initialGraphId !== null || openedHead !== null,
      hasUnsyncedRoomEdits,
      hasPendingRoomCommands,
      saving,
      openingGraphId,
      deletingGraphId,
    });

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      documentGenerationRef.current += 1;
      openRequestRef.current?.abort();
      secretRefreshRef.current?.request.abort();
      secretRefreshRef.current = null;
    };
  }, []);

  // The leave guard (§4 F1): leaving while the room still holds commands it has
  // not confirmed, or while a draft is not saved yet, asks once, in a kit dialog
  // the frame renders from `leaveRequest`. Edits the room already refused are
  // lost either way, and a revoked room never asks: it does not route through
  // here. Closing the tab stays silent, as before (a native confirm blocked the
  // in-app browser).
  const [leaveRequest, setLeaveRequest] = React.useState<{
    readonly proceed: () => void;
    /** What was at risk when it asked. */
    readonly kind: "draft" | "room";
  } | null>(null);
  // Read from the canvas, not the address: Back and Forward change the address
  // first. A draft being opened, or already saved, is on the server.
  const showsUnsavedDraft =
    canvasHoldsDraft &&
    liveHead === null &&
    openingGraphId === null &&
    createdFromDraftProjectId === null &&
    hasUnsavedDraft;
  const leaveAtRisk = hasPendingRoomCommands || showsUnsavedDraft;
  const leaveAtRiskRef = React.useRef(leaveAtRisk);
  const showsUnsavedDraftRef = React.useRef(showsUnsavedDraft);
  React.useLayoutEffect(() => {
    leaveAtRiskRef.current = leaveAtRisk;
    showsUnsavedDraftRef.current = showsUnsavedDraft;
  }, [leaveAtRisk, showsUnsavedDraft]);
  const guardLeave = React.useCallback((proceed: () => void): void => {
    if (!leaveAtRiskRef.current) {
      proceed();
      return;
    }
    setLeaveRequest({
      proceed,
      kind: showsUnsavedDraftRef.current ? "draft" : "room",
    });
  }, []);
  // The draft reached the server while the dialog was open. A question about
  // the room's commands stays: its answer is where the person goes.
  if (leaveRequest?.kind === "draft" && !showsUnsavedDraft) {
    setLeaveRequest(null);
  }
  const resolveLeave = React.useCallback(
    (leave: boolean) => {
      const request = leaveRequest;
      setLeaveRequest(null);
      if (!leave || request === null) return;
      // A first save or an open still in flight must not take over where the
      // person goes.
      documentGenerationRef.current += 1;
      openRequestRef.current?.abort();
      handoffRef.current = null;
      creationAttemptRef.current = null;
      request.proceed();
    },
    [leaveRequest],
  );

  /** Drop what a first save remembers: this canvas is no longer its draft. */
  const forgetFirstSave = React.useCallback(() => {
    creationAttemptRef.current = null;
    handoffRef.current = null;
    setCreatedFromDraftProjectId(null);
  }, []);

  const showBlankGraph = React.useCallback(() => {
    documentGenerationRef.current += 1;
    openRequestRef.current?.abort();
    forgetFirstSave();
    // A route or a lock left from the previous canvas would keep the new
    // draft from ever being saved.
    routeApproval.set(null);
    setOpeningGraphId(null);
    setDraftScopeGeneration((generation) => generation + 1);
    replaceDocument(
      { name: NEW_GRAPH_NAME, nodes: [], edges: [], origins: [], agents: [] },
      [],
    );
    // A blank draft owns no cards. Without this the previous graph's cards stay on the
    // canvas and ride into the new graph's first save.
    replacePresentation(emptyGraphPresentation());
    secretRefreshRef.current?.request.abort();
    secretRefreshRef.current = null;
    clearGraphSecretStatuses();
    openGraphIdRef.current = null;
    setOpenGraphId(null);
    setOpenedHead(null);
    clearPendingConnectionRoute();
    clearRunError();
    setPersistenceError(null);
    closeNodeLibrary();
    requestCanvasRefit();
  }, [
    clearGraphSecretStatuses,
    clearPendingConnectionRoute,
    clearRunError,
    closeNodeLibrary,
    forgetFirstSave,
    replaceDocument,
    replacePresentation,
    requestCanvasRefit,
    routeApproval,
  ]);

  const startNewGraph = React.useCallback(() => {
    const path = workbenchProjectPath(workspaceSlug, NEW_PROJECT_ROUTE_ID);
    if (window.location.pathname === path) {
      showBlankGraph();
      return;
    }
    documentGenerationRef.current += 1;
    openRequestRef.current?.abort();
    routeApproval.set(NEW_PROJECT_ROUTE_ID);
    router.push(path, { scroll: false });
  }, [routeApproval, router, showBlankGraph, workspaceSlug]);
  const requestNewGraph = React.useCallback(() => {
    guardLeave(startNewGraph);
  }, [guardLeave, startNewGraph]);

  const syncFromCollaborativeHead = React.useCallback(
    (head: CollaborativeHead): void => {
      openRequestRef.current?.abort();
      // The canvas shows one Graph of this Project: keep the one it had, and
      // take the Project's first Graph when there was none.
      const openedGraph = openGraphOf(head, openGraphIdRef.current);
      setOpenedHead(head);
      routeApproval.set(head.project_id);
      openGraphIdRef.current = openedGraph?.id ?? null;
      setOpenGraphId(openedGraph?.id ?? null);
      setPersistenceError(null);
      const handoff = handoffRef.current;
      const isFirstSaveHead = handoff?.projectId === head.project_id;
      if (isFirstSaveHead) handoffRef.current = null;
      if (openedGraph === null) return;
      if (
        isFirstSaveHead &&
        handoff.roomEpoch === head.room_epoch &&
        handoff.sequence === head.collaboration_sequence &&
        handoff.canvasFingerprint === currentFingerprintRef.current
      ) {
        // The canvas already shows this head, apart from the Graph's own name.
        // Rebuilding it would drop the selection and flicker every card.
        if (openedGraph.name !== documentNameRef.current) {
          (syncGraphName ?? updateDocumentName)(openedGraph.name);
        }
        return;
      }
      // Room snapshots preserve execution overlays. Results belong to instances.
      replaceDocument(documentOfGraph(openedGraph));
      replacePresentation(presentationOf(openedGraph));
    },
    [
      replaceDocument,
      replacePresentation,
      routeApproval,
      syncGraphName,
      updateDocumentName,
    ],
  );

  // Refresh status only when the accepted bindings change. Positions, unrelated
  // config, and checkpoint metadata leave an existing listing usable.
  const secretSpecs = React.useMemo(
    () =>
      new Map(
        registry?.nodes.map((spec) => [
          JSON.stringify([spec.operator_id, spec.operator_version]),
          nodeSecretInputs(spec),
        ]),
      ),
    [registry],
  );
  const secretBindingKey = React.useMemo(() => {
    if (!activeGraph) return null;
    return JSON.stringify([
      activeGraph.id,
      activeGraph.graphId,
      liveHead?.room_epoch,
      roomSessionId,
      activeGraph.nodes.flatMap((node) => {
        const identity = JSON.stringify([
          node.operator_id,
          node.operator_version,
        ]);
        const inputs = secretSpecs.get(identity);
        if (!inputs?.length) return [];
        return [
          [
            node.id,
            identity,
            inputs.map((input) => [
              input.name,
              nodeSecretDependencyRevision(input, node.config ?? {}),
            ]),
          ],
        ];
      }),
    ]);
  }, [activeGraph, liveHead?.room_epoch, roomSessionId, secretSpecs]);

  React.useEffect(() => {
    if (
      !activeGraph ||
      !liveHead ||
      !registry ||
      secretBindingKey === null ||
      secretRefreshRef.current?.key === secretBindingKey
    ) {
      return;
    }
    const graph = graphFromProjectHead(liveHead, activeGraph.graphId);
    if (!graph) return;
    secretRefreshRef.current?.request.abort();
    const request = new AbortController();
    secretRefreshRef.current = { key: secretBindingKey, request };
    const bindingNodes = hydrateAuthoredGraphDocument(
      documentOfGraph(graph),
      registry,
    ).nodes.filter((node) => workflowNodeIsSupported(node.data));
    const refresh = () =>
      refreshNodeSecretStatuses(activeGraph, bindingNodes, request.signal);
    void refresh().then((refreshed) => {
      if (refreshed || request.signal.aborted) return;
      const timer = window.setTimeout(() => {
        void refresh().then((retried) => {
          if (!retried && secretRefreshRef.current?.request === request) {
            secretRefreshRef.current = null;
          }
        });
      }, 1000);
      request.signal.addEventListener(
        "abort",
        () => window.clearTimeout(timer),
        { once: true },
      );
    });
  }, [
    activeGraph,
    liveHead,
    refreshNodeSecretStatuses,
    registry,
    secretBindingKey,
  ]);

  /**
   * Show another Graph of this Project. The Project head already holds every
   * Graph, so switching is a projection of that head, not a fetch.
   */
  const openGraphInProject = React.useCallback(
    (head: CollaborativeHead, graphId: string): void => {
      // Another Graph is not the one the draft became.
      if (openGraphIdRef.current !== graphId) forgetFirstSave();
      openGraphIdRef.current = graphId;
      syncFromCollaborativeHead(head);
    },
    [forgetFirstSave, syncFromCollaborativeHead],
  );

  const saveCurrentGraph = React.useCallback(
    async (nameOverride?: string): Promise<SaveOutcome> => {
      if (
        initialGraphId !== null ||
        routeApproval.get() !== null ||
        creatingRef.current ||
        openedHead !== null ||
        openingGraphId ||
        deletingGraphId
      )
        return "skipped";

      const draft = nameOverride?.trim()
        ? { ...currentDraft, name: nameOverride.trim() }
        : currentDraft;
      if (!draft.name) {
        setPersistenceError("Enter a graph name before saving.");
        return "failed";
      }
      const documentGeneration = documentGenerationRef.current;
      const superseded = () =>
        !mountedRef.current ||
        documentGenerationRef.current !== documentGeneration;
      const routeToProject = (projectId: string) => {
        router.replace(workbenchProjectPath(workspaceSlug, projectId), {
          scroll: false,
        });
      };
      creatingRef.current = true;
      setSaving(true);
      setPersistenceError(null);
      try {
        const fingerprint = savedGraphFingerprint(draft);
        const previous = creationAttemptRef.current;
        const attempt =
          previous?.workspaceId === workspaceId &&
          previous.fingerprint === fingerprint
            ? previous
            : {
                fingerprint,
                workspaceId,
                project_id: createUuid(),
                command_id: createUuid(),
                graph_id: createUuid(),
              };
        creationAttemptRef.current = attempt;
        const project = await createProject(workspaceId, {
          name: draft.name,
          // The Project takes the draft's name; its first Graph is "Main".
          graph_name: FIRST_GRAPH_NAME,
          graph_id: attempt.graph_id,
          project_id: attempt.project_id,
          command_id: attempt.command_id,
          graph_document: { ...draft.document, schema_version: 7 },
        });
        // The Project exists from here on: nothing may create it a second time.
        creationAttemptRef.current = null;
        if (!mountedRef.current) return "skipped";
        void refreshGraphSummaries(workspaceId);
        if (superseded()) return "skipped";

        let head: CollaborativeHead | null = null;
        try {
          head = await getCollaborativeHead(workspaceId, project.id);
        } catch {
          // Opening the Project reads it again and says why if it still cannot.
        }
        if (superseded()) return "skipped";
        const graph = head === null ? null : openGraphOf(head, null);
        if (head === null || graph === null) {
          setCreatedFromDraftProjectId(project.id);
          routeApproval.set(project.id);
          // The draft is on the server now: no edit may land on this canvas
          // before the Project opens over it.
          setOpeningGraphId(project.id);
          routeToProject(project.id);
          return "saved";
        }

        routeApproval.set(head.project_id);
        openGraphIdRef.current = graph.id;
        setOpenGraphId(graph.id);
        setOpenedHead(head);
        setCreatedFromDraftProjectId(head.project_id);
        // A first save normally confirms the existing canvas. Rebuild only if
        // the server normalized the draft. The Graph's name ("Main") differs
        // from the draft's (the Project's) by design and rebuilds nothing.
        const headFingerprint = savedGraphFingerprint(
          createGraphDraft(documentOfGraph(graph), presentationOf(graph)),
        );
        const replaced =
          headFingerprint !==
          savedGraphFingerprint({ ...draft, name: graph.name });
        handoffRef.current = {
          projectId: head.project_id,
          roomEpoch: head.room_epoch,
          sequence: head.collaboration_sequence,
          canvasFingerprint: replaced ? headFingerprint : fingerprint,
        };
        if (replaced) {
          replaceDocument(documentOfGraph(graph));
          replacePresentation(presentationOf(graph));
        }
        routeToProject(head.project_id);
        return "saved";
      } catch (error) {
        if (superseded()) return "skipped";
        setPersistenceError(
          error instanceof Error
            ? error.message
            : "The graph could not be saved.",
        );
        return "failed";
      } finally {
        creatingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    },
    [
      currentDraft,
      deletingGraphId,
      initialGraphId,
      openedHead,
      openingGraphId,
      refreshGraphSummaries,
      replaceDocument,
      replacePresentation,
      routeApproval,
      router,
      workspaceId,
      workspaceSlug,
    ],
  );

  const purgeLocalGraphState = React.useCallback(() => {
    documentGenerationRef.current += 1;
    openRequestRef.current?.abort();
    forgetFirstSave();
    openGraphIdRef.current = null;
    setOpenGraphId(null);
    setOpenedHead(null);
    setPersistenceError(null);
    secretRefreshRef.current?.request.abort();
    secretRefreshRef.current = null;
    clearGraphSecretStatuses();
    clearPendingConnectionRoute();
    clearRunError();
    closeNodeLibrary();
    replaceDocument(
      {
        name: NEW_GRAPH_NAME,
        nodes: [],
        edges: [],
        origins: [],
        agents: [],
      },
      [],
    );
    replacePresentation(emptyGraphPresentation());
  }, [
    clearGraphSecretStatuses,
    clearPendingConnectionRoute,
    clearRunError,
    closeNodeLibrary,
    forgetFirstSave,
    replaceDocument,
    replacePresentation,
  ]);

  // Read by the leave guard's Leave, which opens the Graph it held back.
  const openSavedGraphRef = React.useRef<
    (
      graphId: string,
      confirmBeforeOpen?: boolean,
      updateAddress?: boolean,
    ) => Promise<void>
  >(async () => undefined);
  const openSavedGraph = React.useCallback(
    async (graphId: string, confirmBeforeOpen = true, updateAddress = true) => {
      if (!registry) {
        setPersistenceError(
          "The live node registry must load before a graph can open.",
        );
        return;
      }
      if (confirmBeforeOpen && leaveAtRiskRef.current) {
        guardLeave(() => {
          void openSavedGraphRef.current(graphId, false, updateAddress);
        });
        return;
      }
      if (updateAddress) {
        if (activeGraph?.id !== graphId) {
          documentGenerationRef.current += 1;
          openRequestRef.current?.abort();
          routeApproval.set(graphId);
          // Lock durable editing before routing. The App Router can retain the
          // old canvas until the new graph route reaches this hook's load path.
          setOpeningGraphId(graphId);
          try {
            router.push(workbenchProjectPath(workspaceSlug, graphId), {
              scroll: false,
            });
          } catch (error) {
            routeApproval.set(null);
            setOpeningGraphId((current) =>
              current === graphId ? null : current,
            );
            setPersistenceError(
              error instanceof Error
                ? `Could not navigate to the graph: ${error.message}`
                : "Could not navigate to the graph.",
            );
          }
        }
        return;
      }

      const openingFingerprint = currentFingerprint;
      openRequestRef.current?.abort();
      documentGenerationRef.current += 1;
      const documentGeneration = documentGenerationRef.current;
      const controller = new AbortController();
      openRequestRef.current = controller;
      setOpeningGraphId(graphId);
      setPersistenceError(null);
      try {
        // The route names a Project; the canvas shows one Graph of it.
        const head = await getCollaborativeHead(
          workspaceId,
          graphId,
          controller.signal,
        );
        const savedGraph = openGraphOf(head, openGraphIdRef.current);
        if (savedGraph === null) {
          setPersistenceError("This project holds no graph to open.");
          return;
        }
        openGraphIdRef.current = savedGraph.id;
        setOpenGraphId(savedGraph.id);
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          documentGenerationRef.current !== documentGeneration
        ) {
          return;
        }
        // The cards arrive with their Graph's node instances, not with a
        // revision: an open shows what is stored now, and the fingerprints on
        // those results are what say whether a card is still current.
        let storedResultWarning: string | null = null;
        let nodeRuns: RunNodeResult[] = [];
        try {
          const snapshot = await loadInstanceSnapshot(
            workspaceId,
            graphId,
            savedGraph.id,
            { signal: controller.signal },
          );
          nodeRuns = [...snapshot.results];
        } catch (error) {
          if (controller.signal.aborted) return;
          const message =
            error instanceof Error
              ? error.message
              : "Stored results could not be loaded.";
          storedResultWarning = `Graph opened without its stored results: ${message}`;
        }
        const hydrated = hydrateSavedGraph(savedGraph, registry, nodeRuns);
        if (controller.signal.aborted) return;
        if (
          !mountedRef.current ||
          documentGenerationRef.current !== documentGeneration
        ) {
          return;
        }
        if (currentFingerprintRef.current !== openingFingerprint) {
          setPersistenceError(
            "The canvas changed while the graph was loading. Your newer edits were kept; open the graph again when you are ready to replace them.",
          );
          return;
        }

        const responseDocument = documentOfGraph(savedGraph);
        const responsePresentation = presentationOf(savedGraph);
        replaceDocument(responseDocument, hydrated.nodes);
        replacePresentation(responsePresentation);
        setOpenedHead(head);
        clearPendingConnectionRoute();
        clearRunError();
        setPersistenceError(storedResultWarning);
        closeNodeLibrary();
        requestCanvasRefit();
      } catch (error) {
        if (
          !controller.signal.aborted &&
          mountedRef.current &&
          documentGenerationRef.current === documentGeneration
        ) {
          setPersistenceError(
            error instanceof Error
              ? error.message
              : "The graph could not be opened.",
          );
        }
      } finally {
        if (openRequestRef.current === controller) {
          openRequestRef.current = null;
          if (mountedRef.current) setOpeningGraphId(null);
        }
      }
    },
    [
      activeGraph?.id,
      clearPendingConnectionRoute,
      clearRunError,
      closeNodeLibrary,
      currentFingerprint,
      guardLeave,
      registry,
      replaceDocument,
      replacePresentation,
      requestCanvasRefit,
      routeApproval,
      router,
      workspaceId,
      workspaceSlug,
    ],
  );
  React.useLayoutEffect(() => {
    openSavedGraphRef.current = openSavedGraph;
  }, [openSavedGraph]);

  React.useEffect(() => {
    if (!registry) return;

    const routeGraphId = initialGraphId ?? NEW_PROJECT_ROUTE_ID;
    const displayedGraphId = liveHead?.project_id ?? NEW_PROJECT_ROUTE_ID;
    if (routeGraphId === displayedGraphId) {
      if (routeApproval.get() === routeGraphId) {
        routeApproval.set(null);
      }
      return;
    }

    if (routeApproval.get() !== null && routeApproval.get() !== routeGraphId) {
      return;
    }

    const explicitlyApproved = routeApproval.get() === routeGraphId;
    routeApproval.set(null);
    if (!explicitlyApproved && leaveAtRiskRef.current) {
      // Back to what is on screen, then ask; Leave goes where history went.
      routeApproval.set(displayedGraphId);
      router.push(workbenchProjectPath(workspaceSlug, displayedGraphId), {
        scroll: false,
      });
      guardLeave(() => {
        routeApproval.set(routeGraphId);
        router.push(workbenchProjectPath(workspaceSlug, routeGraphId), {
          scroll: false,
        });
      });
      return;
    }

    if (!initialGraphId) {
      // The App Router retains this workbench so history navigation can be confirmed first.
      // Once accepted, the route change is the boundary that replaces the canvas draft.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      showBlankGraph();
      return;
    }

    void openSavedGraph(initialGraphId, false, false);
  }, [
    liveHead?.project_id,
    guardLeave,
    initialGraphId,
    openSavedGraph,
    registry,
    router,
    showBlankGraph,
    workspaceSlug,
    routeApproval,
  ]);

  const removeSavedGraph = React.useCallback(
    async (graph: SavedGraphSummary) => {
      const deletingActiveGraph = activeGraph?.id === graph.id;
      const warning =
        deletingActiveGraph && isDirty
          ? `Move “${graph.name}” to Trash? Unsynced canvas changes will be lost.`
          : `Move “${graph.name}” to Trash? You can restore it from Projects.`;
      if (!window.confirm(warning)) return;

      const deletingFingerprint = currentFingerprint;
      const documentGeneration = documentGenerationRef.current;
      setDeletingGraphId(graph.id);
      setPersistenceError(null);
      try {
        // The whole Project goes: its Graphs, its node instances, and the Run
        // history that produced them.
        const head =
          deletingActiveGraph && liveHead?.project_id === graph.id
            ? liveHead
            : await getCollaborativeHead(workspaceId, graph.id);
        await deleteProject(workspaceId, graph.id, {
          expectedRoomEpoch: head.room_epoch,
          expectedSequence: head.collaboration_sequence,
        });
        if (!mountedRef.current) return;
        void refreshGraphSummaries(workspaceId);
        void refreshNodeRegistry();
        if (documentGenerationRef.current !== documentGeneration) {
          return;
        }
        if (deletingActiveGraph) {
          if (currentFingerprintRef.current === deletingFingerprint) {
            showBlankGraph();
            routeApproval.set(NEW_PROJECT_ROUTE_ID);
            router.replace(
              workbenchProjectPath(workspaceSlug, NEW_PROJECT_ROUTE_ID),
              { scroll: false },
            );
          } else {
            setOpenedHead(null);
            secretRefreshRef.current?.request.abort();
            secretRefreshRef.current = null;
            clearGraphSecretStatuses();
            // The kept draft is a new graph, so the cards on it now belong to the draft
            // rather than to the graph that was just deleted. Read them as they are now:
            // this branch runs precisely because something changed during the delete, and
            // local editing is paused, so that change came in from the room.
            replacePresentation(presentationRef.current);
            setPersistenceError(
              "The saved graph was deleted. Changes made while deletion was in progress remain as an unsaved draft.",
            );
            routeApproval.set(NEW_PROJECT_ROUTE_ID);
            router.replace(
              workbenchProjectPath(workspaceSlug, NEW_PROJECT_ROUTE_ID),
              { scroll: false },
            );
          }
        }
      } catch (error) {
        if (
          !mountedRef.current ||
          documentGenerationRef.current !== documentGeneration
        ) {
          return;
        }
        if (error instanceof ApiError && error.status === 409) {
          setPersistenceError(
            "This graph changed before it could be deleted. Refresh the saved graph list and try again.",
          );
        } else {
          setPersistenceError(
            error instanceof Error
              ? error.message
              : "The graph could not be deleted.",
          );
        }
      } finally {
        if (mountedRef.current) setDeletingGraphId(null);
      }
    },
    [
      activeGraph?.id,
      clearGraphSecretStatuses,
      currentFingerprint,
      isDirty,
      liveHead,
      refreshGraphSummaries,
      refreshNodeRegistry,
      replacePresentation,
      routeApproval,
      router,
      showBlankGraph,
      workspaceId,
      workspaceSlug,
    ],
  );

  const setGraphName = React.useCallback(
    (name: string) => {
      updateDocumentName(name);
      setPersistenceError(null);
    },
    [updateDocumentName],
  );
  const clearPersistenceError = React.useCallback(() => {
    setPersistenceError(null);
  }, []);
  const dismissPersistenceError = React.useCallback((message: string) => {
    setPersistenceError((current) => (current === message ? null : current));
  }, []);
  const refreshSavedGraphs = React.useCallback(() => {
    void refreshGraphSummaries(workspaceId);
  }, [refreshGraphSummaries, workspaceId]);
  const savedGraphsError =
    savedGraphListError instanceof Error
      ? savedGraphListError.message
      : savedGraphListError
        ? "Saved graphs are unavailable."
        : null;

  return {
    activeGraph,
    graphName: document.name,
    setGraphName,
    currentFingerprint,
    isDirty,
    saving,
    openingGraphId,
    deletingGraphId,
    persistenceError,
    clearPersistenceError,
    dismissPersistenceError,
    persistenceOperationBusy,
    savedGraphs: savedGraphList?.projects ?? [],
    savedGraphsLoading,
    savedGraphsRefreshing,
    savedGraphsError,
    refreshSavedGraphs,
    requestNewGraph,
    saveCurrentGraph,
    createdFromDraftProjectId,
    draftScopeGeneration,
    openSavedGraph,
    removeSavedGraph,
    syncFromCollaborativeHead,
    openGraphId,
    openGraphInProject,
    purgeLocalGraphState,
    leaveRequest,
    guardLeave,
    resolveLeave,
    showsUnsavedDraft,
  };
}
