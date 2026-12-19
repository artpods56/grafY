"use client";

import * as React from "react";
import type { Toast } from "@base-ui/react/toast";
import type { useSWRConfig } from "swr";

import { type ArtifactRef, type NodeRegistry, type NodeSpec } from "@/lib/api";
import { listNodeFieldOptions } from "@/lib/api/node-fields";

import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type { ArtifactEditorSession } from "../../artifacts/editors/types";
import { isServicePortMeta } from "../../authoring/connection-routes";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import { SCHEMA_BUILDER_OPERATOR_ID } from "../../authoring/schema-builder";
import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
  nextBoundaryName,
} from "../../authoring/project-graphs";
import {
  createWorkflowNodeData,
  type WorkflowEdge,
  type XYPosition,
} from "../../authoring/types";
import type { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import type { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import type { useNodeCommands } from "../../authoring/workbench-node-commands";
import type {
  CellCanvasHandle,
  CellCanvasProps,
} from "../../cell-canvas/CellCanvas";
import type {
  CellContextualNodeDiscovery,
  ContextualDiscoverySession,
} from "../../cell-canvas/ContextualNodeDiscovery";
import type { CellExecutionAppendixOutput } from "../../cell-canvas/cell-contracts";
import { isAnnotationCard } from "../../cell-canvas/section-containment";
import {
  cellToWorldOrigin,
  type WorldPoint,
} from "../../cell-canvas/cell-model";
import type {
  PresentationRoomSync,
  useWorkbenchSyncReducer,
} from "../../collaboration/useWorkbenchSyncReducer";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { useWorkbenchRunReducer } from "../../execution/useWorkbenchRunReducer";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import type { CanvasPlacementTarget } from "../initiatingGraphPlacement";
import type { useServiceEnginePrompt } from "../use-service-engine-prompt";
import type { useArtifactCardCommands } from "../workbench-artifact-cards";
import type { useArtifactViewerCommands } from "../workbench-artifact-viewers";
import { discoveryAnchor } from "./canvas-controller-model";
import { useSchemaBuilderConversion } from "./useSchemaBuilderConversion";
import { useCardCommands } from "./card-commands";
import { useOutputPortClick } from "./output-port-click";
import type { CanvasScene } from "./useCanvasScene";
import type { ShellUi } from "../session/useShellUi";
import {
  useCanvasBindings,
  type CanvasHostCanvasProps,
} from "./useCanvasBindings";
import { useCanvasCleanup } from "./useCanvasCleanup";
import { useCanvasConnections } from "./useCanvasConnections";
import { useCanvasDeletion } from "./useCanvasDeletion";
import { useCanvasDiscovery } from "./useCanvasDiscovery";
import {
  useCanvasFilePlacement,
  type CanvasAddFilesRequest,
} from "./useCanvasFilePlacement";
import { useCanvasNodeSwap } from "./useCanvasNodeSwap";
import { useCanvasPipeInspector } from "./useCanvasPipeInspector";
import { useCanvasPlacement } from "./useCanvasPlacement";

export type { CanvasAddFilesRequest, CanvasHostCanvasProps };

type Authoring = ReturnType<typeof useWorkbenchAuthoringReducer>;
type CanvasShellUi = ShellUi<ContextualDiscoverySession, CanvasMenuRequest>;
type SyncState = ReturnType<typeof useWorkbenchSyncReducer>;
type RunState = ReturnType<typeof useWorkbenchRunReducer>;
type ViewerCommands = ReturnType<typeof useArtifactViewerCommands>;
type CardCommands = ReturnType<typeof useArtifactCardCommands>;
type EnginePrompt = ReturnType<typeof useServiceEnginePrompt>;
type NodeCommands = ReturnType<typeof useNodeCommands>;
type CanvasSelection = ReturnType<typeof useCanvasSelection>;
type ToastManager = ReturnType<typeof Toast.createToastManager>;
type MutateCache = ReturnType<typeof useSWRConfig>["mutate"];

/** The wire-drop discovery list over the canvas, keyed by where it opened. */
export interface CanvasDiscoveryOverlay {
  key: string;
  props: React.ComponentProps<typeof CellContextualNodeDiscovery>;
}

export interface CanvasControllerInput {
  workspaceId: string;
  projectId: string | null;
  /** Names the Library folder uploads are filed in. */
  projectName: string;
  /** Open the Add files dialog for several files or a folder. */
  requestAddFiles: (request: CanvasAddFilesRequest) => void;
  openGraphId: string | null;
  registry: NodeRegistry | undefined;
  mutateCache: MutateCache;
  toastManager: ToastManager;
  authoring: Authoring;
  /** Popovers, dialogs and card folds the canvas opens and closes. */
  shellUi: CanvasShellUi;
  authoredDocument: AuthoredGraphDocument;
  localAuthoringEnabled: boolean;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  localAuthoringBlockedMessage: string;
  canvasTargetRef: React.RefObject<CanvasPlacementTarget | null>;
  canEditProject: boolean;
  setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  clearRunError: () => void;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  nodesRef: React.RefObject<WorkflowNode[]>;
  edgesRef: React.RefObject<WorkflowEdge[]>;
  /** The artifact-card layer, its live ref, and its setter. */
  artifactViewers: ArtifactViewerCanvasState;
  artifactViewersRef: React.RefObject<ArtifactViewerCanvasState>;
  setArtifactViewers: React.Dispatch<
    React.SetStateAction<ArtifactViewerCanvasState>
  >;
  viewerCommands: ViewerCommands;
  cardCommands: CardCommands;
  nodeCommands: NodeCommands;
  canvasSelection: CanvasSelection;
  presentationRoomSyncRef: React.RefObject<PresentationRoomSync>;
  canvasSectionRef: React.RefObject<HTMLElement | null>;
  cellCanvasHandle: CellCanvasHandle | null;
  setCellCanvasHandle: (handle: CellCanvasHandle | null) => void;
  screenToCanvasPoint: (point: XYPosition) => WorldPoint | undefined;
  canvasReady: boolean;
  selectedNodeIds: readonly string[];
  running: boolean;
  runWorkflow: RunState["runWorkflow"];
  nodeInstanceStates: RunState["nodeInstanceStates"];
  engine: EnginePrompt;
  projectRoom: SyncState["projectRoom"];
  onDragCardsProgress: SyncState["onDragCardsProgress"];
  closeGridPanel: () => void;
  cleanupPanelOpen: boolean;
  setCleanupPanelOpen: React.Dispatch<React.SetStateAction<boolean>>;
  cleanupWrapRef: React.RefObject<HTMLDivElement | null>;
  scene: CanvasScene;
  look: NonNullable<CellCanvasProps["look"]>;
  routing: CellCanvasProps["routing"];
  updateConfig: (nodeId: string, name: string, value: unknown) => void;
  /** Opens Review of a step's output when Review reads it (§8.1). */
  openReview?: (stepId: string, output: CellExecutionAppendixOutput) => boolean;
  /** Opens Review in the editor at one item of a step's output (§8.1). */
  openReviewToEdit?: (stepId: string, port: string, index: number) => boolean;
  /** Opens the held cards or steps in the Stage. */
  onOpenInStage?: (ids: readonly string[]) => void;
}

/**
 * Thin coordinator composing the canvas domain sub-hooks: file/step placement,
 * connections, contextual discovery, deletion with undo, node swap, clean-up,
 * pipe inspection, and stable `CellCanvas` bindings.
 */
export function useCanvasController({
  workspaceId,
  projectId,
  projectName,
  requestAddFiles,
  openGraphId,
  registry,
  mutateCache,
  toastManager,
  authoring,
  shellUi,
  authoredDocument,
  localAuthoringEnabled,
  localAuthoringEnabledRef,
  localAuthoringBlockedMessage,
  canvasTargetRef,
  canEditProject,
  setRunError,
  clearRunError,
  nodes,
  edges,
  nodesRef,
  edgesRef,
  artifactViewers,
  artifactViewersRef,
  setArtifactViewers,
  viewerCommands,
  cardCommands,
  nodeCommands,
  canvasSelection,
  presentationRoomSyncRef,
  canvasSectionRef,
  cellCanvasHandle,
  setCellCanvasHandle,
  screenToCanvasPoint,
  canvasReady,
  selectedNodeIds,
  running,
  runWorkflow,
  nodeInstanceStates,
  engine,
  projectRoom,
  onDragCardsProgress,
  closeGridPanel,
  cleanupPanelOpen,
  setCleanupPanelOpen,
  cleanupWrapRef,
  scene,
  look: cellLook,
  routing: cellRouting,
  updateConfig,
  openReview,
  openReviewToEdit,
  onOpenInStage,
}: CanvasControllerInput) {
  const {
    authoredDocumentRef,
    selectedNodeIdSet,
    selectedEdgeIdSet,
    selectedAgentIds,
    applyAuthoringCommands,
  } = authoring;
  const {
    setCanvasUpload,
    collapsedAppendices,
    toggleAppendix,
    configSections,
    setConfigSection,
    libraryInsertAt,
    setLibraryOpen,
    setShapesMenuOpen,
    contextualDiscovery,
    openContextualDiscovery,
    closeContextualDiscovery,
    inspectedPipe,
    toggleInspectedPipe,
    closeInspectedPipe,
    pruneInspectedPipes,
    closeCanvasPopovers,
    setPendingConnectionRoute,
    pendingFolderDrop,
    setPendingFolderDrop,
  } = shellUi;
  const {
    commitArtifactViewers,
    removeAnnotation,
    removeArtifactViewer,
    updateAnnotationColor,
    updateAnnotationLayout,
    updateAnnotationText,
    updateAnnotationTitle,
    updateArtifactViewerEdge,
    updateArtifactViewerLayout,
    updateArtifactViewerTitle,
  } = viewerCommands;
  const {
    addArtifactCard,
    addArtifactCards,
    canMergeArtifactCards,
    duplicateArtifactCard,
    extractArtifactCardItem,
    insertArtifactCardIntoSequence,
    mergeArtifactCardRun,
    mergeArtifactCards,
    removeArtifactCardItem,
    reorderArtifactCardItem,
    replaceArtifactCardRef,
    ungroupArtifacts,
  } = cardCommands;
  const { addNodeInputPlug, removeNodeInputPlug } = nodeCommands;
  const {
    notice: engineConnectNotice,
    dismissNotice: dismissEngineConnectNotice,
    pickEngine,
    connectFromWireDrop,
    chooseProvider,
    closePrompt,
  } = engine;
  const {
    artifactOriginCanvasEdges,
    canvasEdges,
    artifactViewerCanvasEdges,
    cellImageNaturalSizes,
    onCellArtifactImageLoad,
    cellScene,
    libraryItemsByArtifactId,
  } = scene;

  const [artifactEditor, setArtifactEditor] =
    React.useState<ArtifactEditorSession | null>(null);
  const [inlineEditingCardId, setInlineEditingCardId] = React.useState<
    string | null
  >(null);

  const { updateEdge, addWorkflowEdge, isValidConnection, onConnect } =
    useCanvasConnections({
      nodes,
      edges,
      registry,
      authoredDocument,
      authoredDocumentRef,
      artifactViewers,
      applyAuthoringCommands,
      commitArtifactViewers,
      clearRunError,
      setPendingConnectionRoute,
    });

  const {
    placeArtifactGroups,
    visibleCanvasPoint,
    uploadFilesOntoCanvas,
    addFilesFrom,
    placeFolderDropGroups,
  } = useCanvasFilePlacement({
    workspaceId,
    projectName,
    requestAddFiles,
    registry,
    mutateCache,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    canvasTargetRef,
    canEditProject,
    setRunError,
    setCanvasUpload,
    applyAuthoringCommands,
    nodesRef,
    edgesRef,
    authoredDocumentRef,
    cellScene,
    addArtifactCards,
    canvasSectionRef,
    screenToCanvasPoint,
    pendingFolderDrop,
    setPendingFolderDrop,
  });

  /**
   * The middle of the canvas in flow coordinates — where a new item lands when
   * nothing says where. The canvas, not the window — the rail and the side
   * panel take the window's left.
   */
  const canvasCenter = React.useCallback(
    (fallback: { x: number; y: number }) => {
      const box = canvasSectionRef.current?.getBoundingClientRect();
      const client =
        box && box.width > 0
          ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
          : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      return screenToCanvasPoint(client) ?? fallback;
    },
    [canvasSectionRef, screenToCanvasPoint],
  );

  const openCreateArtifact = React.useCallback(
    (position?: { x: number; y: number }) => {
      if (!localAuthoringEnabled) return;
      setArtifactEditor({
        kind: "create",
        position: position ?? canvasCenter({ x: 80, y: 80 }),
      });
    },
    [canvasCenter, localAuthoringEnabled],
  );

  const handleInlineArtifactSaved = React.useCallback(
    (cardId: string, nextRef: ArtifactRef) => {
      replaceArtifactCardRef(cardId, nextRef);
      setInlineEditingCardId((current) =>
        current === cardId ? null : current,
      );
    },
    [replaceArtifactCardRef],
  );

  const handleArtifactEditorSaved = React.useCallback(
    (ref: ArtifactRef, session: ArtifactEditorSession) => {
      if (session.kind === "create") {
        addArtifactCard(ref, session.position);
      } else if (session.kind === "edit") {
        replaceArtifactCardRef(session.cardId, ref);
      } else {
        duplicateArtifactCard(session.sourceCardId, ref);
      }
      setArtifactEditor(null);
    },
    [addArtifactCard, duplicateArtifactCard, replaceArtifactCardRef],
  );

  const projectGraphs = projectRoom.head?.document.graphs;
  const newCatalogNodeData = React.useCallback(
    (spec: NodeSpec) => {
      const data = createWorkflowNodeData(spec);
      const graph = projectGraphs?.find(
        (candidate) => candidate.id === openGraphId,
      );
      if (graph && spec.operator_id === GRAPH_INPUT_OPERATOR_ID) {
        data.config = {
          ...data.config,
          public_name: nextBoundaryName(graph, "input"),
        };
      }
      if (graph && spec.operator_id === GRAPH_OUTPUT_OPERATOR_ID) {
        data.config = {
          ...data.config,
          public_name: nextBoundaryName(graph, "output"),
        };
      }
      return data;
    },
    [openGraphId, projectGraphs],
  );

  const {
    newStepBeside,
    placeLibraryItems,
    putFilesInStep,
    addCatalogNode,
    addTaskAssembly,
    placeOutputCard,
    addAnnotation,
  } = useCanvasPlacement({
    openGraphId,
    registry,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    selectedNodeIds,
    cellScene,
    canvasSectionRef,
    screenToCanvasPoint,
    nodesRef,
    edgesRef,
    artifactViewersRef,
    authoredDocumentRef,
    newCatalogNodeData,
    applyAuthoringCommands,
    commitArtifactViewers,
    canvasSelection,
    cellCanvasHandle,
    libraryInsertAt,
    setLibraryOpen,
    setShapesMenuOpen,
    setInlineEditingCardId,
    closeContextualDiscovery,
    setRunError,
    placeArtifactGroups,
    visibleCanvasPoint,
  });

  const discoveryObstacles = React.useMemo(
    () =>
      cellScene?.graph.cards.filter(
        (card) => !isAnnotationCard(card.id, cellScene.surfaceById),
      ),
    [cellScene],
  );

  const {
    handleConnectionDrop,
    pickDiscoveryValue,
    handleArtifactCardConnectionDrop,
    confirmContextualDiscovery,
    activeContextualDiscovery,
    activeServicePort,
  } = useCanvasDiscovery({
    workspaceId,
    openGraphId,
    registry,
    canEditProject,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    running,
    nodes,
    nodesRef,
    edgesRef,
    authoredDocumentRef,
    activeArtifactViewers: artifactViewers,
    cards: discoveryObstacles,
    libraryItemsByArtifactId,
    canvasTargetRef,
    contextualDiscovery,
    openContextualDiscovery,
    closeContextualDiscovery,
    addArtifactCard,
    setInlineEditingCardId,
    applyAuthoringCommands,
    canvasSelection,
    chooseProvider,
    connectFromWireDrop,
    setRunError,
    clearRunError,
  });

  const {
    duplicateSelectedNodes,
    removeCellElements,
    removeWithUndo,
    deleteSelectedNodes,
    deleteSelection,
    deleteUndo,
  } = useCanvasDeletion({
    authoredDocument,
    authoredDocumentRef,
    nodes,
    nodesRef,
    artifactViewers,
    artifactViewersRef,
    artifactOriginCanvasEdges,
    canvasSelection,
    applyAuthoringCommands,
    commitArtifactViewers,
    removeArtifactViewer,
    removeAnnotation,
    pruneInspectedPipes,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    canvasReady,
    selectedNodeIds,
    selectedEdgeIdSet,
    running,
    setPendingConnectionRoute,
    setRunError,
    toastManager,
  });

  const listCellFieldOptions = React.useCallback(
    async (cardId: string, fieldName: string, includeAll: boolean) => {
      if (!projectId || !openGraphId)
        throw new Error("Save this Graph before listing field options.");
      return listNodeFieldOptions({
        workspaceId,
        projectId,
        graphId: openGraphId,
        nodeId: cardId,
        fieldName,
        includeAll,
      });
    },
    [openGraphId, projectId, workspaceId],
  );

  const { openNodeSwap, swapNode } = useCanvasNodeSwap({
    registry,
    openGraphId,
    nodesRef,
    edgesRef,
    authoredDocumentRef,
    cellScene,
    canEditProject,
    running,
    canvasSelection,
    contextualDiscovery,
    openContextualDiscovery,
    closeContextualDiscovery,
    clearRunError,
    applyAuthoringCommands,
    newCatalogNodeData,
  });

  const cardVerbs = useCardCommands({
    workspaceId,
    canEditProject,
    localAuthoringEnabled,
    cellScene,
    artifactViewers,
    nodes,
    mutateCache,
    toastManager,
    setArtifactEditor,
    setInlineEditingCardId,
    duplicateArtifactCard,
    openReviewToEdit,
  });

  const cleanup = useCanvasCleanup({
    workspaceId,
    projectId,
    openGraphId,
    registry,
    running,
    localAuthoringEnabledRef,
    authoredDocumentRef,
    artifactViewersRef,
    nodesRef,
    applyAuthoringCommands,
    commitArtifactViewers,
    selectedNodeIdSet,
    selectedAgentIds,
    nodeInstanceStates,
    collapsedAppendices,
    configSections,
    cellImageNaturalSizes,
    canvasSectionRef,
    cellCanvasHandle,
    setPendingConnectionRoute,
    engineConnectNotice,
    dismissEngineConnectNotice,
    cleanupPanelOpen,
    setCleanupPanelOpen,
    cleanupWrapRef,
  });

  const { inspectedPipeId, pipeInspector, livePreview } =
    useCanvasPipeInspector({
      projectId,
      openGraphId,
      localAuthoringEnabled,
      running,
      inspectedPipe,
      closeInspectedPipe,
      authoredDocument,
      artifactViewers,
      nodes,
      canvasEdges,
      artifactOriginCanvasEdges,
      artifactViewerCanvasEdges,
      updateEdge,
      applyAuthoringCommands,
      updateArtifactViewerEdge,
      removeWithUndo,
    });

  const schemaBuilderConversion = useSchemaBuilderConversion({
    workspaceId,
    spec: registry?.nodes.find(
      (node) => node.operator_id === SCHEMA_BUILDER_OPERATOR_ID,
    ),
    document: authoredDocument,
    authoredDocumentRef,
    artifactViewers,
    artifactViewersRef,
    canvasTargetRef,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    applyAuthoringCommands,
    commitArtifactViewers,
    selectOnly: canvasSelection.selectOnly,
    onConverted: (cardId) => {
      setInlineEditingCardId((current) =>
        current === cardId ? null : current,
      );
    },
    toastManager,
  });

  const sceneCards = cellScene?.graph.cards ?? null;
  const onOutputPortClick = useOutputPortClick({
    artifactViewers,
    cards: sceneCards,
    canvasSelection,
    cellCanvasHandle,
    placeOutputCard,
    openReview,
  });

  const { canvasProps, pickServiceEngine, selectEdgeAttachment } =
    useCanvasBindings({
      openGraphId,
      projectRoom,
      cellScene,
      onCellArtifactImageLoad,
      look: cellLook,
      routing: cellRouting,
      localAuthoringEnabled,
      localAuthoringEnabledRef,
      canEditProject,
      authoredDocumentRef,
      nodes,
      artifactViewers,
      setArtifactViewers,
      presentationRoomSyncRef,
      selectedNodeIds,
      selectedEdgeIdSet,
      inspectedPipeId,
      activeContextualDiscovery,
      activeServicePort,
      setCellCanvasHandle,
      onOpenInStage,
      onDragCardsProgress,
      openNodeSwap,
      updateConfig,
      listCellFieldOptions,
      setConfigSection,
      addNodeInputPlug,
      removeNodeInputPlug,
      toggleAppendix,
      onOutputPortClick,
      updateAnnotationColor,
      updateAnnotationText,
      updateAnnotationTitle,
      updateAnnotationLayout,
      updateArtifactViewerLayout,
      updateArtifactViewerTitle,
      canMergeArtifactCards,
      mergeArtifactCards,
      reorderArtifactCardItem,
      mergeArtifactCardRun,
      insertArtifactCardIntoSequence,
      extractArtifactCardItem,
      removeArtifactCardItem,
      ungroupArtifacts,
      cardVerbs,
      onConvertToSchemaBuilderOpen: schemaBuilderConversion.open,
      inlineEditingCardId,
      setInlineEditingCardId,
      handleInlineArtifactSaved,
      canvasCenter,
      removeWithUndo,
      runWorkflow,
      isValidConnection,
      onConnect,
      canvasSelection,
      closeGridPanel,
      closeContextualDiscovery,
      closeCanvasPopovers,
      closeInspectedPipe,
      toggleInspectedPipe,
      applyAuthoringCommands,
      pickEngine,
      closePrompt,
      handleConnectionDrop,
      handleArtifactCardConnectionDrop,
    });

  const anchor =
    cellScene && activeContextualDiscovery
      ? discoveryAnchor(
          cellScene.graph.cards,
          activeContextualDiscovery,
          cellLook.well === "punched",
        )
      : null;

  const placeDiscoveredOutputCard =
    activeContextualDiscovery?.direction === "downstream" &&
    activeContextualDiscovery.sourceEndpoint.kind === "port" &&
    !isServicePortMeta(activeContextualDiscovery.sourceEndpoint.meta)
      ? () => {
          if (activeContextualDiscovery.sourceEndpoint.kind === "port") {
            placeOutputCard(
              activeContextualDiscovery.sourceNodeId,
              activeContextualDiscovery.sourceEndpoint.portName,
              cellToWorldOrigin(
                activeContextualDiscovery.slot.col,
                activeContextualDiscovery.slot.row,
              ),
            );
          }
        }
      : undefined;

  const discovery: CanvasDiscoveryOverlay | null =
    registry && activeContextualDiscovery
      ? {
          key: `${activeContextualDiscovery.sourceNodeId}:${JSON.stringify(activeContextualDiscovery.sourceEndpoint)}:${activeContextualDiscovery.slot.col}:${activeContextualDiscovery.slot.row}`,
          props: {
            session: activeContextualDiscovery,
            registry,
            sourcePoint: anchor?.point ?? null,
            sourcePort: anchor?.port,
            cards: discoveryObstacles,
            makeNodeData: newCatalogNodeData,
            look: cellLook,
            canInsert: localAuthoringEnabled,
            insertDisabledReason: localAuthoringBlockedMessage,
            onClose: () => {
              if (activeContextualDiscovery.trigger === "port_prompt") {
                closePrompt();
              }
              closeContextualDiscovery();
            },
            onConfirm: confirmContextualDiscovery,
            onSwap: swapNode,
            onPickValue: pickDiscoveryValue,
            onPlaceOutputCard:
              activeContextualDiscovery.sourceEndpoint.kind === "node"
                ? undefined
                : placeDiscoveredOutputCard,
          },
        }
      : null;

  return {
    canvasProps,
    discovery,
    pipeInspector,
    canvasCenter,
    addCatalogNode,
    addTaskAssembly,
    newStepBeside,
    replaceArtifactCardRef,
    addAnnotation,
    uploadFilesOntoCanvas,
    duplicateSelectedNodes,
    deleteSelectedNodes,
    deleteSelection,
    removeCellElements,
    removeWithUndo,
    deleteUndo,
    updateEdge,
    addWorkflowEdge,
    placeFolderDropGroups,
    placeLibraryItems,
    putFilesInStep,
    addFilesFrom,
    pickServiceEngine,
    openOutputPort: cellScene ? onOutputPortClick : undefined,
    ungroupArtifactCard: cellScene ? ungroupArtifacts : undefined,
    downloadArtifactCard: cellScene ? cardVerbs.onArtifactDownload : undefined,
    saveArtifactCardToLibrary: cellScene
      ? cardVerbs.onArtifactSaveToLibrary
      : undefined,
    selectEdgeAttachment,
    artifactEditor: {
      session: artifactEditor,
      openCreate: openCreateArtifact,
      onSaved: handleArtifactEditorSaved,
      close: () => setArtifactEditor(null),
    },
    schemaBuilderConversion: schemaBuilderConversion.dialog,
    livePreview,
    cleanup,
  };
}

export type CanvasController = ReturnType<typeof useCanvasController>;
