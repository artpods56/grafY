"use client";

import type { AddPythonInput } from "../../authoring/python-editor/python-input";
import * as React from "react";
import type { Toast } from "@base-ui/react/toast";
import type { useSWRConfig } from "swr";

import type { ArtifactRef, NodeRegistry } from "@/lib/api";
import { listNodeFieldOptions } from "@/lib/api/node-fields";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { ArtifactEditorSession } from "../../artifacts/editors/types";
import { isServicePortMeta } from "../../authoring/connection-routes";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import { SCHEMA_BUILDER_OPERATOR_ID } from "../../authoring/schema-builder";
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
import type { CellSelectionSnapshot } from "../../cell-canvas/cell-contracts";
import { isBackdropCard } from "../../cell-canvas/graph-membership";
import {
  cellToWorldOrigin,
  type CellCoord,
  type WorldPoint,
} from "../../cell-canvas/cell-model";
import type { useWorkbenchSyncReducer } from "../../collaboration/useWorkbenchSyncReducer";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { useWorkbenchRunReducer } from "../../execution/useWorkbenchRunReducer";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import type { CanvasPlacementTarget } from "../initiatingGraphPlacement";
import type { useServiceEnginePrompt } from "../use-service-engine-prompt";
import type { useArtifactCardCommands } from "../workbench-artifact-cards";
import type { useCardLayerCommands } from "../workbench-card-layer";
import { discoveryAnchor } from "./canvas-controller-model";
import { useSchemaBuilderConversion } from "./useSchemaBuilderConversion";
import { useCardCommands } from "./card-commands";
import { usePlaceOutputPort } from "./output-port-click";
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
  graphIdAtPoint,
  graphIdOfCard,
  type PlacedCard,
} from "./graph-placement";
import { useGisLayerPlacement } from "./useGisLayerPlacement";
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
type CardLayerCommands = ReturnType<typeof useCardLayerCommands>;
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
  addPythonInput?: AddPythonInput;
  workspaceId: string;
  projectId: string | null;
  /** Names the Library folder uploads are filed in. */
  projectName: string;
  /** Open the Add files dialog for several files or a folder. */
  requestAddFiles: (request: CanvasAddFilesRequest) => void;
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
  /** The artifact-card layer and its live ref. */
  cardLayer: ArtifactCardCanvasState;
  cardLayerRef: React.RefObject<ArtifactCardCanvasState>;
  cardLayerCommands: CardLayerCommands;
  cardCommands: CardCommands;
  nodeCommands: NodeCommands;
  canvasSelection: CanvasSelection;
  canvasSectionRef: React.RefObject<HTMLElement | null>;
  cellCanvasHandle: CellCanvasHandle | null;
  setCellCanvasHandle: (handle: CellCanvasHandle | null) => void;
  screenToCanvasPoint: (point: XYPosition) => WorldPoint | undefined;
  canvasReady: boolean;
  selectedNodeIds: readonly string[];
  selectedEdgeIdSet: ReadonlySet<string>;
  selectionScope: CellSelectionSnapshot;
  running: boolean;
  runWorkflow: RunState["runWorkflow"];
  nodeInstanceStates: RunState["nodeInstanceStates"];
  engine: EnginePrompt;
  projectRoom: SyncState["projectRoom"];
  onDragCardsProgress: SyncState["onDragCardsProgress"];
  setAutosaveHold: SyncState["setAutosaveHold"];
  closeGridPanel: () => void;
  cleanupPanelOpen: boolean;
  setCleanupPanelOpen: React.Dispatch<React.SetStateAction<boolean>>;
  cleanupWrapRef: React.RefObject<HTMLDivElement | null>;
  scene: CanvasScene;
  look: NonNullable<CellCanvasProps["look"]>;
  routing: CellCanvasProps["routing"];
  updateConfig: (nodeId: string, name: string, value: unknown) => void;
  onOutputPortClick: NonNullable<CellCanvasProps["onOutputPortClick"]>;
  revealCanvasCard: (id: string) => void;
  visibleCards?: readonly PlacedCard[];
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
  addPythonInput,
  workspaceId,
  projectId,
  projectName,
  requestAddFiles,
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
  cardLayer,
  cardLayerRef,
  cardLayerCommands,
  cardCommands,
  nodeCommands,
  canvasSelection,
  canvasSectionRef,
  cellCanvasHandle,
  setCellCanvasHandle,
  screenToCanvasPoint,
  canvasReady,
  selectedNodeIds,
  selectedEdgeIdSet,
  selectionScope,
  running,
  runWorkflow,
  nodeInstanceStates,
  engine,
  projectRoom,
  onDragCardsProgress,
  setAutosaveHold,
  closeGridPanel,
  cleanupPanelOpen,
  setCleanupPanelOpen,
  cleanupWrapRef,
  scene,
  look: cellLook,
  routing: cellRouting,
  updateConfig,
  onOutputPortClick,
  revealCanvasCard,
  visibleCards,
  openReviewToEdit,
  onOpenInStage,
}: CanvasControllerInput) {
  const { authoredDocumentRef, applyAuthoringCommands } = authoring;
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
    commitCardLayer,
    updateNoteColor,
    updateNoteText,
    updateArtifactCardEdge,
    updateArtifactCardTitle,
  } = cardLayerCommands;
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
  const { addNodeInputPlug, removeNodeInputPlug, reorderNodeInputPlug } =
    nodeCommands;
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
    artifactCardCanvasEdges,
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
      addPythonInput,
      nodes,
      edges,
      registry,
      authoredDocument,
      authoredDocumentRef,
      cardLayer,
      applyAuthoringCommands,
      commitCardLayer,
      clearRunError,
      setPendingConnectionRoute,
    });

  // A card open for typing holds the draft autosave: saving pauses editing,
  // which unmounts the field and its words. A card that is gone holds nothing.
  const inlineEditorOpen =
    inlineEditingCardId !== null &&
    (cardLayer.notes.some((note) => note.id === inlineEditingCardId) ||
      cardLayer.nodes.some((card) => card.id === inlineEditingCardId));
  React.useLayoutEffect(() => {
    setAutosaveHold("textDraft", "inline-editor", inlineEditorOpen);
    return () => setAutosaveHold("textDraft", "inline-editor", false);
  }, [inlineEditorOpen, setAutosaveHold]);

  const onUploadActiveChange = React.useCallback(
    (uploadId: string, active: boolean) => {
      setAutosaveHold("upload", uploadId, active);
    },
    [setAutosaveHold],
  );

  const graphAtPoint = React.useCallback(
    (point: { x: number; y: number }) =>
      cellScene
        ? graphIdAtPoint(
            point,
            visibleCards ?? cellScene.graph.cards,
            cellScene.surfaceById,
          )
        : null,
    [cellScene, visibleCards],
  );

  const {
    placeArtifactGroups,
    visibleCanvasPoint,
    uploadFilesOntoCanvas,
    addFilesFrom,
    placeFolderDropGroups,
  } = useCanvasFilePlacement({
    addPythonInput,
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
    graphAtPoint,
    addArtifactCards,
    canvasSectionRef,
    screenToCanvasPoint,
    pendingFolderDrop,
    setPendingFolderDrop,
    onUploadActiveChange,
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
        addArtifactCard(
          ref,
          session.position,
          null,
          graphAtPoint(session.position),
        );
      } else if (session.kind === "edit") {
        replaceArtifactCardRef(session.cardId, ref);
      } else {
        duplicateArtifactCard(session.sourceCardId, ref);
      }
      setArtifactEditor(null);
    },
    [
      addArtifactCard,
      duplicateArtifactCard,
      graphAtPoint,
      replaceArtifactCardRef,
    ],
  );

  const extractItem = React.useCallback(
    (cardId: string, index: number, cell?: CellCoord) =>
      extractArtifactCardItem(
        cardId,
        index,
        cell,
        cell && graphAtPoint(cellToWorldOrigin(cell.col, cell.row)),
      ),
    [extractArtifactCardItem, graphAtPoint],
  );

  const {
    placeTiffWindow,
    newStepBeside,
    placeLibraryItems,
    putFilesInStep,
    addCatalogNode,
    addTaskAssembly,
    placeOutputCard,
    addAnnotation,
    addComment,
  } = useCanvasPlacement({
    openGraphId: projectId,
    registry,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    selectedNodeIds,
    cellScene,
    graphAtPoint,
    canvasSectionRef,
    screenToCanvasPoint,
    nodesRef,
    edgesRef,
    cardLayerRef,
    authoredDocumentRef,
    newCatalogNodeData: createWorkflowNodeData,
    commitAuthoringCommands: authoring.commitAuthoringCommands,
    applyAuthoringCommands,
    commitCardLayer,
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

  const { addGisLayer } = useGisLayerPlacement({
    registry,
    localAuthoringEnabledRef,
    nodesRef,
    edgesRef,
    authoredDocumentRef,
    cellScene,
    graphAtPoint,
    applyAuthoringCommands,
    commitCardLayer,
    canvasSelection,
    cellCanvasHandle,
    visibleCanvasPoint,
  });

  const discoveryObstacles = React.useMemo(
    () =>
      cellScene?.graph.cards.filter(
        (card) => !isBackdropCard(card.id, cellScene.surfaceById),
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
    openGraphId: projectId,
    registry,
    canEditProject,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    running,
    nodes,
    nodesRef,
    edgesRef,
    authoredDocumentRef,
    activeCardLayer: cardLayer,
    cards: discoveryObstacles,
    graphAtPoint,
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
    deleteGraph,
    deleteSelectedNodes,
    deleteSelection,
    deleteUndo,
  } = useCanvasDeletion({
    canvasTargetRef,
    authoredDocument,
    authoredDocumentRef,
    nodes,
    nodesRef,
    cardLayer,
    cardLayerRef,
    artifactOriginCanvasEdges,
    canvasSelection,
    applyAuthoringCommands,
    commitCardLayer,
    updateArtifactCardActivity: cardLayerCommands.updateArtifactCardActivity,
    pruneInspectedPipes,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    canvasReady,
    selectedNodeIds,
    selectedEdgeIdSet,
    selectionScope,
    running,
    setPendingConnectionRoute,
    setRunError,
    toastManager,
  });

  const listCellFieldOptions = React.useCallback(
    async (cardId: string, fieldName: string, includeAll: boolean) => {
      if (!projectId)
        throw new Error("Save this Project before listing field options.");
      return listNodeFieldOptions({
        workspaceId,
        projectId,
        nodeId: cardId,
        fieldName,
        includeAll,
      });
    },
    [projectId, workspaceId],
  );

  const { openNodeSwap, swapNode } = useCanvasNodeSwap({
    registry,
    openGraphId: projectId,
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
    newCatalogNodeData: createWorkflowNodeData,
  });

  const cardVerbs = useCardCommands({
    workspaceId,
    canEditProject,
    localAuthoringEnabled,
    cellScene,
    cardLayer,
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
    registry,
    running,
    localAuthoringEnabledRef,
    authoredDocumentRef,
    cardLayerRef,
    nodesRef,
    applyAuthoringCommands,
    selectedIds: [...selectionScope.cardIds],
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
      localAuthoringEnabled,
      running,
      inspectedPipe,
      closeInspectedPipe,
      authoredDocument,
      cardLayer,
      nodes,
      canvasEdges,
      artifactOriginCanvasEdges,
      artifactCardCanvasEdges,
      updateEdge,
      applyAuthoringCommands,
      updateArtifactCardEdge,
      removeWithUndo,
    });

  const schemaBuilderConversion = useSchemaBuilderConversion({
    workspaceId,
    spec: registry?.nodes.find(
      (node) => node.operator_id === SCHEMA_BUILDER_OPERATOR_ID,
    ),
    document: authoredDocument,
    authoredDocumentRef,
    cardLayer,
    cardLayerRef,
    canvasTargetRef,
    localAuthoringEnabled,
    localAuthoringEnabledRef,
    applyAuthoringCommands,
    selectOnly: canvasSelection.selectOnly,
    onConverted: (cardId) => {
      setInlineEditingCardId((current) =>
        current === cardId ? null : current,
      );
    },
    toastManager,
  });

  const sceneCards = cellScene?.graph.cards ?? null;
  const onPlaceOutputPort = usePlaceOutputPort({
    cardLayer,
    cards: sceneCards,
    graphOf: (cardId) => graphIdOfCard(authoredDocumentRef.current, cardId),
    canvasSelection,
    cellCanvasHandle,
    placeOutputCard,
    reveal: revealCanvasCard,
    visibleCards,
  });

  const onCanvasGestureActiveChange = React.useCallback(
    (active: boolean) => {
      setAutosaveHold("gesture", "canvas", active);
    },
    [setAutosaveHold],
  );
  const onSpreadGestureActiveChange = React.useCallback(
    (active: boolean) => {
      setAutosaveHold("gesture", "spread-gesture", active);
    },
    [setAutosaveHold],
  );

  const { canvasProps, pickServiceEngine, selectEdgeAttachment } =
    useCanvasBindings({
      projectId,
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
      cardLayer,
      selectedNodeIds,
      selectedEdgeIdSet,
      inspectedPipeId,
      activeContextualDiscovery,
      activeServicePort,
      setCellCanvasHandle,
      onOpenInStage,
      onDragCardsProgress,
      onGestureActiveChange: onCanvasGestureActiveChange,
      onSpreadGestureActiveChange,
      openNodeSwap,
      updateConfig,
      listCellFieldOptions,
      setConfigSection,
      addNodeInputPlug,
      removeNodeInputPlug,
      reorderNodeInputPlug,
      toggleAppendix,
      onOutputPortClick,
      onPlaceOutputPort,
      updateNoteColor,
      updateNoteText,
      updateArtifactCardTitle,
      canMergeArtifactCards,
      mergeArtifactCards,
      reorderArtifactCardItem,
      mergeArtifactCardRun,
      insertArtifactCardIntoSequence,
      extractArtifactCardItem: extractItem,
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
            makeNodeData: createWorkflowNodeData,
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
    visibleCanvasPoint,
    addCatalogNode,
    addTaskAssembly,
    placeTiffWindow,
    newStepBeside,
    replaceArtifactCardRef,
    addAnnotation,
    addComment,
    uploadFilesOntoCanvas,
    duplicateSelectedNodes,
    deleteSelectedNodes,
    deleteSelection,
    deleteGraph,
    removeCellElements,
    removeWithUndo,
    deleteUndo,
    updateEdge,
    addWorkflowEdge,
    placeFolderDropGroups,
    placeLibraryItems,
    putFilesInStep,
    addGisLayer,
    addFilesFrom,
    pickServiceEngine,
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
