"use client";

import * as React from "react";
import type { Toast } from "@base-ui/react/toast";
import type { useSWRConfig } from "swr";

import {
  createArtifact,
  createdArtifactToRef,
  listNodeFieldOptions,
  saveUploadedArtifactToLibrary,
  uploadFile,
  libraryFoldersApi,
  type ArtifactRef,
  type ArtifactTypeKey,
  type NodeRegistry,
  type NodeSpec,
  type PlacedLibraryItem,
  type Port,
  type RunEdgeCollectionMode,
} from "@/lib/api";
import { createUuid } from "@/features/workbench/authoring/uuid";

import { formatArtifactTypeLabel } from "../../artifacts/artifact-type-label";
import {
  duplicateArtifactViewers,
  withViewerArtifactRefs,
} from "../../artifacts/artifact-viewer-edits";
import {
  DEFAULT_ARTIFACT_CARD_WIDTH,
  DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
  DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
  DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
  DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
  artifactCardContract,
  cardArtifactRefs,
  isGeoMapArtifact,
  isTableArtifact,
} from "../../artifacts/artifact-card";
import {
  ARTIFACT_CARD_OUTPUT_HANDLE,
  artifactCardConnectionValue,
  artifactCardOutputPort,
  artifactDiscoverySourceTitle,
  resolveArtifactCardConnection,
} from "../../artifacts/artifact-connections";
import {
  artifactDropCommands,
  artifactDropPayload,
  artifactDropTargetFromRow,
  isArtifactDrop,
  readArtifactDrop,
  readArtifactDropFolder,
  readArtifactDropGroups,
  resolveArtifactDrop,
  type ArtifactDropPayload,
  type ArtifactDropTarget,
} from "../../artifacts/artifact-drop";
import {
  artifactDropRowAt,
  artifactDropTargetFitsNode,
  canvasAtPoint,
} from "../../artifacts/artifact-drop-hit-test";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  ARTIFACT_VIEWER_NODE_TYPE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type { NodeLivePreviewTarget } from "../../artifacts/NodeLivePreviewModal";
import type { ArtifactEditorSession } from "../../artifacts/editors/types";
import {
  artifactDropGroups,
  libraryDragKind,
} from "../../artifacts/side-panel/library-drag";
import {
  createAnnotationNode,
  type AnnotationKind,
} from "../../authoring/annotations";
import { COLLECTION_PORT } from "../../authoring/collection";
import {
  orderFeedRoutes,
  preferredWholeFeedRoute,
  routesForHandleFeed,
} from "../../authoring/connection-feeds";
import {
  connectionRouteSelection,
  connectionRoutesForPorts,
  isServicePortMeta,
  portMetaArtifactType,
  type ConnectionRoute,
} from "../../authoring/connection-routes";
import {
  addEdgeCommand,
  addNodeCommand,
} from "../../authoring/graph-document-adapter";
import {
  collectionModeForConnection,
  isConnectionAccepted,
  resolveConnectionPortMeta,
} from "../../authoring/graph-authoring";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import {
  catalogNodeKey,
  catalogNodeSpecs,
  downstreamCandidatesFromOutput,
  upstreamCandidatesFromInput,
  type ContextualCandidate,
  type ContextualRouteChoice,
} from "../../authoring/node-catalog";
import {
  isAssemblyDrag,
  isNodeDrag,
  readAssemblyDrag,
  readNodeDrag,
} from "../../authoring/node-drag";
import { taskAssembly, type TaskAssembly } from "../../authoring/task-assembly";
import { SCHEMA_BUILDER_OPERATOR_ID } from "../../authoring/schema-builder";
import { swapCandidates, type SwapLink } from "../../authoring/node-swap";
import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
  nextBoundaryName,
} from "../../authoring/project-graphs";
import {
  createWorkflowNodeData,
  portMetaForPort,
  portArtifactTypeVariable,
  workflowNodeIsSupported,
  type GraphConnection,
  type PortMeta,
  type WorkflowEdge,
  type WorkflowEdgeUpdate,
  type XYPosition,
} from "../../authoring/types";
import type { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import {
  withoutPresentationSelection,
  type useCanvasSelection,
} from "../../authoring/workbench-canvas-selection";
import type { useNodeCommands } from "../../authoring/workbench-node-commands";
import type {
  CellCanvasHandle,
  CellCanvasProps,
} from "../../cell-canvas/CellCanvas";
import type {
  CellContextualNodeDiscovery,
  ContextualDiscoverySession,
  DiscoveryPlacement,
} from "../../cell-canvas/ContextualNodeDiscovery";
import {
  discoveryValuesForPort,
  type DiscoveryValueOption,
} from "../../cell-canvas/discovery-values";
import { getDefaultPayloadForType } from "../../artifacts/editors/registry";
import type {
  CellInspectedPipe,
  CellPipeInspectorProps,
} from "../../cell-canvas/CellPipeInspector";
import type { CellExecutionAppendixOutput } from "../../cell-canvas/cell-contracts";
import { isAnnotationCard } from "../../cell-canvas/section-containment";
import { graphCommandsFromConfigUnbind } from "../../cell-canvas/cell-operator-adapter";
import { graphCommandsFromCellResizeForDocument } from "../../cell-canvas/cell-document-adapter";
import { DEFAULT_ARTIFACT_HEIGHT_CELLS } from "../../cell-canvas/cell-adapter-shared";
import {
  CELL_SIZE,
  cellToWorldOrigin,
  type CellRect,
  type WorldPoint,
} from "../../cell-canvas/cell-model";
import type {
  PresentationRoomSync,
  useWorkbenchSyncReducer,
} from "../../collaboration/useWorkbenchSyncReducer";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { useWorkbenchRunReducer } from "../../execution/useWorkbenchRunReducer";
import type { CanvasMenuRequest } from "../canvas-menu/canvas-menu-target";
import {
  mayPlaceOnInitiatingCanvas,
  type CanvasPlacementTarget,
} from "../initiatingGraphPlacement";
import type { useServiceEnginePrompt } from "../use-service-engine-prompt";
import {
  artifactCardDropPositions,
  type useArtifactCardCommands,
} from "../workbench-artifact-cards";
import type { useArtifactViewerCommands } from "../workbench-artifact-viewers";
import {
  buildCleanupUndoPlan,
  cellConnectionToWorkbenchConnection,
  mergeCleanupUndoSnapshots,
  partitionCellMoves,
  classifyViewerEdgeRemoval,
  partitionCellRemovals,
  partitionCellSelection,
  planWorkbenchCanvasCleanup,
  resolveCellPortEndpoint,
  viewerRemoveActionFor,
  DEFAULT_CELL_CLEANUP_PARAMS,
  type CellCleanupParams,
  type CellCleanupUndoSnapshot,
  type CellResolvedConnection,
} from "../workbench-cell-canvas";
import {
  artifactViewerLayerChanged,
  cleanupLead,
  cleanupUndoLead,
  discoveryAnchor,
  plugIdOnPort,
} from "./canvas-controller-model";
import { isOnCanvasPane } from "./canvas-dom-contract";
import { fitObstacles } from "./fit-obstacles";
import {
  addFilesPlacement,
  entriesFolderName,
  needsAddFilesDialog,
  resolveAddFilesFolder,
  type AddFilesEntry,
  type AddFilesFolder,
  type AddFilesLayout,
} from "../dialogs/add-files-reducer";
import { readDroppedFiles, type FileSource } from "../dialogs/dropped-files";
import type { UseInStepChoice } from "../dialogs/UseInStepDialog";
import {
  NEW_STEP_FOOTPRINT_CELLS,
  planStepPlacement,
  shiftOntoFreeCells,
  visibleCentre,
} from "./placement";
import { planUseInStep } from "./use-in-step-commands";
import type { PresenceAwareCellCanvasProps } from "./PresenceAwareCellCanvas";
import { useSchemaBuilderConversion } from "./useSchemaBuilderConversion";
import { useCardCommands } from "./card-commands";
import { t } from "@/lib/i18n";
import {
  headAfterDelete,
  snapshotDelete,
  undoBatch,
  deleteNoticeFor,
  type DeleteSnapshot,
} from "../commands/delete-undo";
import { useOutputPortClick } from "./output-port-click";
import type { CanvasScene } from "./useCanvasScene";
import type { ShellUi } from "../session/useShellUi";
import {
  configPortSectionKey,
  findInputPort,
} from "../../authoring/config-input-ports";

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

/** The canvas's props, less what the host itself passes. */
export type CanvasHostCanvasProps = Omit<
  PresenceAwareCellCanvasProps,
  "children"
>;

/** The wire-drop discovery list over the canvas, keyed by where it opened. */
export interface CanvasDiscoveryOverlay {
  key: string;
  props: React.ComponentProps<typeof CellContextualNodeDiscovery>;
}

interface CleanupHistory {
  targetKey: string;
  stack: readonly CellCleanupUndoSnapshot[];
  initialSnapshot: CellCleanupUndoSnapshot;
  toast: { key: string; lead: string } | null;
}

/** Files that ask how to be added: the Add files dialog's request. */
export interface CanvasAddFilesRequest {
  readonly entries: readonly AddFilesEntry[];
  readonly folderName: string | null;
  readonly point: XYPosition | null;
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
 * Everything a person does on the canvas: placing nodes, cards and notes,
 * uploads and Library drops, wiring and the discovery list a dropped wire
 * opens, swapping a node, inspecting a pipe, moving, resizing and removing,
 * and the clean-up with its undo. It hands back the props the canvas takes and
 * the overlays drawn over it, plus the actions the rest of the shell reuses.
 */
/** Canvas units between the corners of two nodes an assembly places side by side. */
const ASSEMBLY_COLUMN_STEP = 360;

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
  /**
   * The artifact-card layer is replaced whole whenever the active graph
   * changes; the canvas and every gesture below read this one value.
   */
  const activeArtifactViewers = artifactViewers;

  const [artifactEditor, setArtifactEditor] =
    React.useState<ArtifactEditorSession | null>(null);
  const [inlineEditingCardId, setInlineEditingCardId] = React.useState<
    string | null
  >(null);
  const [livePreviewTarget, setLivePreviewTarget] =
    React.useState<NodeLivePreviewTarget | null>(null);

  const updateEdge = React.useCallback(
    (edgeId: string, update: WorkflowEdgeUpdate) => {
      const changedEdge = edges.find((edge) => edge.id === edgeId);
      if (!changedEdge) return;
      applyAuthoringCommands([
        {
          kind: "update_edge",
          edge_id: edgeId,
          update: {
            enabled: update.enabled ?? changedEdge.data?.enabled ?? true,
            collection_mode:
              update.collectionMode ??
              changedEdge.data?.collectionMode ??
              "direct",
            projection: update.route
              ? update.route.projection
                ? { path: [...update.route.projection.path] }
                : null
              : changedEdge.data?.projection
                ? { path: [...changedEdge.data.projection.path] }
                : null,
            conversion_path: update.route
              ? update.route.conversionPath.map((conversion) => ({
                  id: conversion.id,
                  version: conversion.version,
                }))
              : (changedEdge.data?.conversionPath ?? []).map((conversion) => ({
                  id: conversion.id,
                  version: conversion.version,
                })),
          },
        },
      ]);
    },
    [applyAuthoringCommands, edges],
  );

  /**
   * One card per group, laid side by side from `point` in one commit. A drop
   * lands where it was let go; `onFreeCells` (a button's placement at the
   * visible centre) moves the row off the cards already there.
   */
  const placeArtifactGroups = React.useCallback(
    (
      groups: readonly ArtifactDropPayload[],
      point: XYPosition,
      onFreeCells = false,
    ) => {
      const sizes = groups.map((group) =>
        isTableArtifact(group.value)
          ? {
              width: DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
              height: DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
            }
          : isGeoMapArtifact(group.value)
            ? {
                width: DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
                height: DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
              }
            : {
                width: DEFAULT_ARTIFACT_CARD_WIDTH,
                height: DEFAULT_ARTIFACT_HEIGHT_CELLS * CELL_SIZE,
              },
      );
      const dropped = artifactCardDropPositions(
        point,
        groups.map((group, index) => ({
          artifactCount: cardArtifactRefs(group.value).length,
          width: sizes[index]?.width ?? DEFAULT_ARTIFACT_CARD_WIDTH,
        })),
      );
      const positions = onFreeCells
        ? shiftOntoFreeCells(
            dropped.map((position, index) => ({
              ...position,
              width: sizes[index]?.width ?? DEFAULT_ARTIFACT_CARD_WIDTH,
              height:
                sizes[index]?.height ??
                DEFAULT_ARTIFACT_HEIGHT_CELLS * CELL_SIZE,
            })),
            cellScene?.graph.cards ?? [],
          )
        : dropped;
      addArtifactCards(
        groups.map((group, index) => ({
          value: group.value,
          position: positions[index] ?? point,
        })),
      );
    },
    [addArtifactCards, cellScene],
  );

  /** The middle of the part of the canvas a person can see, in world space. */
  const visibleCanvasPoint = React.useCallback((): XYPosition => {
    const box = canvasSectionRef.current?.getBoundingClientRect();
    const screen =
      box && box.width > 0
        ? visibleCentre(
            {
              left: box.left,
              top: box.top,
              right: box.right,
              bottom: box.bottom,
            },
            fitObstacles(),
          )
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    return screenToCanvasPoint(screen) ?? { x: 600, y: 280 };
  }, [canvasSectionRef, screenToCanvasPoint]);

  /**
   * Upload files through the Library (§9.3), file them in a Library folder
   * (the Project's by default, created when missing), then lay them on the
   * canvas as one drop, at `point` or the visible centre, selected.
   */
  const uploadFilesOntoCanvas = React.useCallback(
    async (
      files: readonly File[],
      point?: XYPosition | null,
      options?: {
        readonly layout?: AddFilesLayout;
        readonly folder?: AddFilesFolder;
      },
    ) => {
      if (files.length === 0 || !localAuthoringEnabledRef.current) return;
      const initiating = canvasTargetRef.current;
      const items: PlacedLibraryItem[] = [];
      const failed: string[] = [];
      let reason = "";
      try {
        for (const [index, file] of files.entries()) {
          setCanvasUpload(
            t("upload.progress", { done: index + 1, count: files.length }),
          );
          try {
            const uploaded = await uploadFile(workspaceId, file);
            if (!uploaded.artifact_id) {
              throw new Error(
                `Upload of ${file.name} completed without an artifact.`,
              );
            }
            const item = await saveUploadedArtifactToLibrary(workspaceId, {
              artifact_id: uploaded.artifact_id,
              original_filename: uploaded.filename || file.name,
            });
            items.push({ ...item, folder_id: null });
          } catch (error) {
            failed.push(file.name);
            if (!reason)
              reason = error instanceof Error ? error.message : "failed";
          }
        }
        const folder = options?.folder ?? {
          kind: "named" as const,
          name: projectName,
        };
        if (items.length > 0) {
          try {
            const tree = await libraryFoldersApi.listTree(workspaceId);
            const target = resolveAddFilesFolder(folder, tree.folders);
            const folderId =
              target?.kind === "id"
                ? target.id
                : target?.kind === "create"
                  ? (
                      await libraryFoldersApi.createFolder({
                        workspaceId,
                        name: target.name,
                        parentId: null,
                      })
                    ).folder_id
                  : null;
            if (folderId) {
              await libraryFoldersApi.moveItems({
                workspaceId,
                artifactIds: items.map((item) => item.artifact.artifact_id),
                folderId,
              });
            }
          } catch {
            // Filing is a convenience: the files are in the Library already.
          }
          void mutateCache(["library-tree", workspaceId]);
        }
      } finally {
        if (
          items.length &&
          mayPlaceOnInitiatingCanvas({
            authoringEnabled: localAuthoringEnabledRef.current,
            active: canvasTargetRef.current,
            initiating,
          })
        ) {
          placeArtifactGroups(
            addFilesPlacement(options?.layout ?? "perKind", items).map(
              artifactDropPayload,
            ),
            point ?? visibleCanvasPoint(),
            !point,
          );
        }
        setCanvasUpload(null);
        if (failed.length > 0) {
          setRunError(
            failed
              .map((file) => t("upload.failed", { file, reason }))
              .join(" "),
          );
        }
      }
    },
    [
      canvasTargetRef,
      localAuthoringEnabledRef,
      mutateCache,
      placeArtifactGroups,
      projectName,
      setCanvasUpload,
      setRunError,
      visibleCanvasPoint,
      workspaceId,
    ],
  );

  /**
   * Files from the operating system: one goes straight on the canvas, several
   * or a folder ask how first (the Add files dialog).
   */
  const addFilesFrom = React.useCallback(
    (source: FileSource, point?: XYPosition | null) => {
      if (needsAddFilesDialog(source.entries, source.fromFolder)) {
        requestAddFiles({
          entries: source.entries,
          folderName: source.fromFolder
            ? entriesFolderName(source.entries)
            : null,
          point: point ?? null,
        });
        return;
      }
      void uploadFilesOntoCanvas(
        source.entries.map((entry) => entry.file),
        point,
      );
    },
    [requestAddFiles, uploadFilesOntoCanvas],
  );

  /**
   * Drop the carried artifacts on empty canvas: one card per group they form.
   *
   * A Library drag of several artifacts arrives as one group per artifact type,
   * so a same-type selection lands as one sequence card and a mixed selection as
   * several cards laid side by side. A drop that asks for more than one card and
   * lands on empty canvas is still one drop: one commit places all of them. A
   * whole folder holding several types is the exception: it asks first, because
   * the user dragged one thing and may want only one of its groups.
   */
  const dropArtifactOnCanvas = React.useCallback(
    (event: DragEvent | React.DragEvent<HTMLElement>) => {
      if (!event.dataTransfer || !canvasAtPoint(event.clientX, event.clientY)) {
        return;
      }
      const groups = readArtifactDropGroups(event.dataTransfer);
      if (groups.length === 0) return;
      event.preventDefault();
      const point = screenToCanvasPoint({
        x: event.clientX,
        y: event.clientY,
      }) ?? { x: 0, y: 0 };
      const folder = readArtifactDropFolder(event.dataTransfer);
      if (folder && groups.length > 1) {
        setPendingFolderDrop({
          drop: { folderName: folder.name, groups, canPlaceAll: true },
          destination: { kind: "canvas", point },
        });
        return;
      }
      placeArtifactGroups(groups, point);
    },
    [screenToCanvasPoint, placeArtifactGroups, setPendingFolderDrop],
  );

  /**
   * The card owns the order its artifacts are passed in, and an origin carries
   * what it was handed, so a reorder rewrites the origin beside the card.
   */
  const dragOverArtifactDrop = React.useCallback(
    (event: DragEvent | React.DragEvent<HTMLElement>) => {
      if (!event.dataTransfer) return;
      if (libraryDragKind(event.dataTransfer) === "upload") {
        if (
          canEditProject &&
          localAuthoringEnabled &&
          canvasAtPoint(event.clientX, event.clientY)
        ) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
        return;
      }
      if (!isArtifactDrop(event.dataTransfer)) return;
      if (artifactDropRowAt(event.clientX, event.clientY)) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        return;
      }
      if (!canvasAtPoint(event.clientX, event.clientY)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    [canEditProject, localAuthoringEnabled],
  );

  /** Put one artifact value on an input row, or say why the input refuses it. */
  const placeArtifactOnInput = React.useCallback(
    (payload: ArtifactDropPayload, target: ArtifactDropTarget) => {
      // Read the graph at drop time: a drag captures its state when it starts,
      // so acting on that snapshot would miss an earlier drop.
      const node = nodesRef.current.find(
        (candidate) => candidate.id === target.nodeId,
      );
      if (!node || !workflowNodeIsSupported(node.data)) return;
      const port = findInputPort(node.data.spec, target.portName);
      if (!port || !artifactDropTargetFitsNode(target, node.data, port)) return;
      const commands = artifactDropCommands(
        payload,
        target,
        port,
        node.data.artifactTypeBindings,
        {
          edges: edgesRef.current,
          origins: authoredDocumentRef.current.origins,
          conversions: registry?.artifact_conversions ?? [],
        },
      );
      if (commands?.length) {
        applyAuthoringCommands(commands);
        return;
      }
      setRunError(
        `That input will not take ${artifactCardContract(payload.value, registry?.artifact_types ?? null)}: the port refuses the type, or two conversions tie.`,
      );
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      edgesRef,
      nodesRef,
      registry?.artifact_conversions,
      registry?.artifact_types,
      setRunError,
    ],
  );

  const dropArtifact = React.useCallback(
    (event: DragEvent | React.DragEvent<HTMLElement>) => {
      if (!event.dataTransfer) return;
      if (libraryDragKind(event.dataTransfer) === "upload") {
        if (
          !canEditProject ||
          !localAuthoringEnabled ||
          !canvasAtPoint(event.clientX, event.clientY)
        )
          return;
        const point = screenToCanvasPoint({
          x: event.clientX,
          y: event.clientY,
        });
        if (!point) return;
        event.preventDefault();
        void readDroppedFiles(event.dataTransfer).then((source) =>
          addFilesFrom(source, point),
        );
        return;
      }
      if (!isArtifactDrop(event.dataTransfer)) return;
      const row = artifactDropRowAt(event.clientX, event.clientY);
      if (!row) {
        dropArtifactOnCanvas(event);
        return;
      }
      event.preventDefault();
      const groups = readArtifactDropGroups(event.dataTransfer);
      const target = artifactDropTargetFromRow(row);
      // One input row takes one artifact value. A whole folder of several types
      // asks which group to place; any other drag of several types has no
      // honest reading here — filling the row with the first group and silently
      // dropping the rest would lose what the user picked up — so it is refused
      // and said.
      if (groups.length > 1) {
        const folder = readArtifactDropFolder(event.dataTransfer);
        if (folder && target) {
          setPendingFolderDrop({
            drop: { folderName: folder.name, groups, canPlaceAll: false },
            destination: { kind: "input", target },
          });
          return;
        }
        setRunError(
          `Drop one artifact type at a time onto an input: this drag carries ${groups.length} kinds of artifact.`,
        );
        return;
      }
      const payload = readArtifactDrop(event.dataTransfer);
      if (!payload || !target) return;
      placeArtifactOnInput(payload, target);
    },
    [
      canEditProject,
      localAuthoringEnabled,
      dropArtifactOnCanvas,
      placeArtifactOnInput,
      screenToCanvasPoint,
      setPendingFolderDrop,
      setRunError,
      addFilesFrom,
    ],
  );

  const placeFolderDropGroups = React.useCallback(
    (groups: readonly ArtifactDropPayload[]) => {
      const pending = pendingFolderDrop;
      setPendingFolderDrop(null);
      if (!pending) return;
      if (pending.destination.kind === "canvas") {
        placeArtifactGroups(groups, pending.destination.point);
        return;
      }
      if (groups.length === 1) {
        const [only] = groups;
        if (only) placeArtifactOnInput(only, pending.destination.target);
      }
    },
    [
      pendingFolderDrop,
      placeArtifactGroups,
      placeArtifactOnInput,
      setPendingFolderDrop,
    ],
  );

  React.useEffect(() => {
    const onDragOver = (event: DragEvent) => dragOverArtifactDrop(event);
    const onDrop = (event: DragEvent) => dropArtifact(event);
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("drop", onDrop);
    };
  }, [dragOverArtifactDrop, dropArtifact]);

  const addWorkflowEdge = React.useCallback(
    (
      connection: GraphConnection,
      collectionMode: RunEdgeCollectionMode,
      route: ConnectionRoute,
    ): string | null => {
      let newlyBoundNodeId: string | null = null;
      const binding = route.artifactTypeBinding;
      if (binding) {
        const nodeId =
          binding.endpoint === "source" ? connection.source : connection.target;
        const portName =
          binding.endpoint === "source"
            ? connection.sourcePort
            : connection.targetPort;
        const node = nodes.find((candidate) => candidate.id === nodeId);
        const port =
          binding.endpoint === "source"
            ? node?.data.spec.outputs.find(
                (candidate) => candidate.name === portName,
              )
            : findInputPort(node?.data.spec, portName);
        const existingBinding =
          node?.data.artifactTypeBindings[binding.variable];
        if (
          !node ||
          !port ||
          portArtifactTypeVariable(port) !== binding.variable ||
          (existingBinding &&
            (existingBinding.id !== binding.artifactType.id ||
              existingBinding.schema_version !==
                binding.artifactType.schema_version))
        ) {
          return null;
        }
        if (!existingBinding) newlyBoundNodeId = nodeId;
      }

      const edgeId = `edge-${createUuid()}`;
      const selection = connectionRouteSelection(route);
      const commands: GraphCommand[] = [];
      if (binding && newlyBoundNodeId) {
        // The port and pipe are both derived from the same document update.
        commands.push({
          kind: "bind_artifact_type",
          node_id: newlyBoundNodeId,
          variable: binding.variable,
          artifact_type: binding.artifactType,
        });
      }
      commands.push(
        addEdgeCommand(
          connection,
          {
            enabled: true,
            collectionMode,
            projection: selection.projection
              ? { path: [...selection.projection.path] }
              : undefined,
            conversionPath: selection.conversionPath.map((conversion) => ({
              id: conversion.id,
              version: conversion.version,
            })),
          },
          edgeId,
        ),
      );
      applyAuthoringCommands(commands);
      clearRunError();
      return edgeId;
    },
    [applyAuthoringCommands, clearRunError, nodes],
  );

  const isValidConnection = React.useCallback(
    (candidate: CellResolvedConnection) => {
      if (candidate.kind === "artifact-card") {
        const resolved = resolveArtifactCardConnection(
          candidate,
          activeArtifactViewers.nodes,
          activeArtifactViewers.edges,
          nodes,
          registry?.artifact_conversions ?? [],
        );
        return resolved !== null;
      }
      if (candidate.kind === "artifact-viewer") {
        const sourceNode = nodes.find(
          (node) => node.id === candidate.sourceNodeId,
        );
        return Boolean(
          activeArtifactViewers.nodes.some(
            (node) => node.id === candidate.targetViewerId,
          ) &&
          sourceNode?.data.spec.outputs.some(
            (port) => port.name === candidate.sourcePort,
          ),
        );
      }
      return isConnectionAccepted(
        candidate,
        nodes,
        edges,
        registry?.artifact_types ?? [],
        registry?.artifact_conversions ?? [],
        null,
        authoredDocument.origins,
      );
    },
    [
      authoredDocument.origins,
      activeArtifactViewers.nodes,
      activeArtifactViewers.edges,
      edges,
      nodes,
      registry?.artifact_conversions,
      registry?.artifact_types,
    ],
  );

  const onConnect = React.useCallback(
    (connection: CellResolvedConnection) => {
      if (!isValidConnection(connection)) return;
      if (connection.kind === "artifact-card") {
        const resolved = resolveArtifactCardConnection(
          connection,
          activeArtifactViewers.nodes,
          activeArtifactViewers.edges,
          nodes,
          registry?.artifact_conversions ?? [],
        );
        if (!resolved) {
          return;
        }
        const commands = artifactDropCommands(
          resolved.payload,
          resolved.target,
          resolved.port,
          resolved.bindings,
          {
            edges,
            origins: authoredDocumentRef.current.origins,
            conversions: registry?.artifact_conversions ?? [],
          },
          connection.sourceCardId,
        );
        if (!commands) return;
        if (resolved.binding) {
          commands.unshift({
            kind: "bind_artifact_type",
            node_id: resolved.target.nodeId,
            variable: resolved.binding.variable,
            artifact_type: resolved.binding.artifactType,
          });
        }
        applyAuthoringCommands(commands);
        clearRunError();
        setPendingConnectionRoute(null);
        return;
      }
      if (connection.kind === "artifact-viewer") {
        const edge: ArtifactViewerEdge = {
          id: `artifact-viewer-edge-${createUuid()}`,
          type: ARTIFACT_VIEWER_EDGE_TYPE,
          source: connection.sourceNodeId,
          target: connection.targetViewerId,
          targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
          data: { sourcePortName: connection.sourcePort },
        };
        commitArtifactViewers((current) => ({
          ...current,
          edges: [
            ...current.edges.filter(
              (candidate) => candidate.target !== connection.targetViewerId,
            ),
            edge,
          ],
        }));
        setPendingConnectionRoute(null);
        return;
      }
      const collectionMode = collectionModeForConnection(
        connection,
        nodes,
        edges,
        authoredDocument.origins,
      );
      if (!collectionMode) return;

      const endpoints = resolveConnectionPortMeta(
        connection,
        nodes,
        edges,
        authoredDocument.origins,
      );
      if (!endpoints) return;

      const allCandidates = connectionRoutesForPorts(
        endpoints.source,
        endpoints.target,
        registry?.artifact_types ?? [],
        registry?.artifact_conversions ?? [],
      );
      const candidates = orderFeedRoutes(
        routesForHandleFeed(allCandidates, endpoints.source.feed),
      );
      const preferred = preferredWholeFeedRoute(candidates);
      if (!preferred) return;

      // Connect first with the whole output (or sole route), then offer fields.
      const edgeId = addWorkflowEdge(connection, collectionMode, preferred);
      if (!edgeId || candidates.length <= 1) return;

      const sourceNode = nodes.find((node) => node.id === connection.source);
      const targetNode = nodes.find((node) => node.id === connection.target);
      if (!sourceNode || !targetNode) return;
      const sourceArtifactType = portMetaArtifactType(endpoints.source);
      const targetArtifactType = portMetaArtifactType(endpoints.target);

      const sourcePort = sourceNode.data.spec.outputs.find(
        (port) => port.name === endpoints.source.portName,
      );
      const targetPort = findInputPort(
        targetNode.data.spec,
        endpoints.target.portName,
      );
      setPendingConnectionRoute({
        connection,
        collectionMode,
        candidates,
        refineEdgeId: edgeId,
        preferredProjectionPath:
          endpoints.source.feed?.kind === "projection"
            ? endpoints.source.feed.path
            : undefined,
        source: {
          nodeTitle: sourceNode.data.spec.title,
          portName: sourcePort?.title ?? endpoints.source.portName,
          artifactType: sourceArtifactType
            ? formatArtifactTypeLabel(
                sourceArtifactType,
                registry?.artifact_types ?? null,
              )
            : `Any artifact · ${endpoints.source.artifactTypeVariable}`,
        },
        target: {
          nodeTitle: targetNode.data.spec.title,
          portName: targetPort?.title ?? endpoints.target.portName,
          artifactType: targetArtifactType
            ? formatArtifactTypeLabel(
                targetArtifactType,
                registry?.artifact_types ?? null,
              )
            : `Any artifact · ${endpoints.target.artifactTypeVariable}`,
        },
      });
    },
    [
      authoredDocument.origins,
      authoredDocumentRef,
      activeArtifactViewers.nodes,
      activeArtifactViewers.edges,
      applyAuthoringCommands,
      clearRunError,
      addWorkflowEdge,
      commitArtifactViewers,
      edges,
      isValidConnection,
      nodes,
      registry?.artifact_conversions,
      registry?.artifact_types,
      setPendingConnectionRoute,
    ],
  );

  /**
   * The middle of the canvas, in flow coordinates: where new things land when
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
    [canvasCenter, localAuthoringEnabled, setArtifactEditor],
  );

  const handleInlineArtifactSaved = React.useCallback(
    (cardId: string, nextRef: ArtifactRef) => {
      replaceArtifactCardRef(cardId, nextRef);
      setInlineEditingCardId((current) =>
        current === cardId ? null : current,
      );
    },
    [replaceArtifactCardRef, setInlineEditingCardId],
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
    [
      addArtifactCard,
      duplicateArtifactCard,
      replaceArtifactCardRef,
      setArtifactEditor,
    ],
  );

  /**
   * The data a freshly placed catalog node starts with. A Graph's boundary node
   * is addressed by its public name, which must be unique among its siblings, so
   * a new one takes the next free name instead of one every other would share.
   */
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

  /**
   * Where a step added without a point lands: one cell right of the one
   * selected card, else the visible centre of the canvas, on free cells.
   */
  const newStepPosition = React.useCallback((): XYPosition => {
    const box = canvasSectionRef.current?.getBoundingClientRect();
    const screen =
      box && box.width > 0
        ? visibleCentre(
            {
              left: box.left,
              top: box.top,
              right: box.right,
              bottom: box.bottom,
            },
            fitObstacles(),
          )
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const centre = screenToCanvasPoint(screen) ?? { x: 600, y: 280 };
    const [only] = selectedNodeIds;
    return planStepPlacement({
      centre,
      cards:
        cellScene?.graph.cards.map((card) => ({
          id: card.id,
          col: card.col,
          row: card.row,
          widthCells: card.widthCells,
          heightCells: card.heightCells,
        })) ?? [],
      selectedCardId:
        selectedNodeIds.length === 1 && only !== undefined ? only : null,
    });
  }, [canvasSectionRef, cellScene, screenToCanvasPoint, selectedNodeIds]);

  /**
   * A new step placed one cell right of `besideNodeId` on free cells, bound
   * to `bindings` (Review's Corrections step, §8.3). The node only: the
   * caller puts it in its batch.
   */
  const newStepBeside = React.useCallback(
    (
      spec: NodeSpec,
      besideNodeId: string,
      bindings: Readonly<
        Record<string, { id: string; schema_version: number }>
      >,
    ) => {
      const id = `node-${createUuid()}`;
      const data = newCatalogNodeData(spec);
      data.artifactTypeBindings = { ...data.artifactTypeBindings, ...bindings };
      const beside = nodesRef.current.find((node) => node.id === besideNodeId);
      const position = planStepPlacement({
        centre: beside?.position ?? { x: 600, y: 280 },
        cards:
          cellScene?.graph.cards.map((card) => ({
            id: card.id,
            col: card.col,
            row: card.row,
            widthCells: card.widthCells,
            heightCells: card.heightCells,
          })) ?? [],
        selectedCardId: besideNodeId,
      });
      return addNodeCommand(id, data, position).node;
    },
    [cellScene, newCatalogNodeData, nodesRef],
  );

  /**
   * Place on canvas (§9.1 `files.place`): Library files land at the visible
   * centre, one card per type, and take the selection.
   */
  const placeLibraryItems = React.useCallback(
    (items: readonly PlacedLibraryItem[]) => {
      if (items.length === 0 || !localAuthoringEnabledRef.current) return;
      placeArtifactGroups(
        artifactDropGroups(items).map(artifactDropPayload),
        visibleCanvasPoint(),
        true,
      );
    },
    [localAuthoringEnabledRef, placeArtifactGroups, visibleCanvasPoint],
  );

  /**
   * Use {n} files in a step (§9.4): one list card, the new step when one is
   * asked for, and the origin into its input, in one batch; the card and the
   * step take the selection and the camera fits both. Returns the step's id,
   * or null when nothing was changed.
   */
  const putFilesInStep = React.useCallback(
    (choice: UseInStepChoice): string | null => {
      if (!localAuthoringEnabledRef.current) return null;
      const { target } = choice;
      const cards = artifactViewersRef.current.nodes;
      const gap = 2 * CELL_SIZE;
      let nodeId: string;
      let port: Port | undefined;
      let bindings: Readonly<Record<string, ArtifactTypeKey>>;
      let stepPosition: XYPosition | null = null;
      let addNode: GraphCommand | null = null;
      let newStepData: ReturnType<typeof newCatalogNodeData> | null = null;
      if (target.kind === "step" && target.nodeId) {
        const node = nodesRef.current.find(
          (candidate) => candidate.id === target.nodeId,
        );
        if (!node || !workflowNodeIsSupported(node.data)) return null;
        nodeId = node.id;
        port = node.data.spec.inputs.find(
          (candidate) => candidate.name === target.portName,
        );
        bindings = node.data.artifactTypeBindings;
        stepPosition = node.position;
      } else if (target.spec) {
        nodeId = `node-${createUuid()}`;
        newStepData = newCatalogNodeData(target.spec);
        port = newStepData.spec.inputs.find(
          (candidate) => candidate.name === target.portName,
        );
        bindings = newStepData.artifactTypeBindings;
      } else {
        return null;
      }
      if (!port) return null;
      const newCardId = `artifact-viewer-${createUuid()}`;
      // Where the step lands, when new: two cells right of the list card.
      const sourceCard = choice.sourceCardId
        ? cards.find((card) => card.id === choice.sourceCardId)
        : undefined;
      const plan = planUseInStep({
        refs: choice.refs,
        how: choice.how,
        nodeId,
        port,
        bindings,
        addNode: null,
        sourceCardId: sourceCard?.id ?? null,
        cards: cards.map((card) => ({
          id: card.id,
          value: card.data.artifactRef ?? null,
        })),
        origins: authoredDocumentRef.current.origins,
        edges: edgesRef.current,
        conversions: registry?.artifact_conversions ?? [],
        newCardId,
      });
      if (!plan) {
        setRunError(t("useIn.failed"));
        return null;
      }
      const listCard = cards.find((card) => card.id === plan.card.id);
      const cardWidth =
        listCard?.data.layout?.width ?? DEFAULT_ARTIFACT_CARD_WIDTH;
      let cardPosition: XYPosition;
      if (listCard) {
        cardPosition = listCard.position;
      } else if (stepPosition) {
        cardPosition = {
          x: stepPosition.x - cardWidth - gap,
          y: stepPosition.y,
        };
      } else {
        const centre = visibleCanvasPoint();
        cardPosition = { x: centre.x - cardWidth - gap / 2, y: centre.y };
      }
      if (newStepData) {
        stepPosition = {
          x: cardPosition.x + cardWidth + gap,
          y: cardPosition.y,
        };
        addNode = addNodeCommand(nodeId, newStepData, stepPosition);
      }
      const committed = commitArtifactViewers((current) => {
        const cleared = withoutPresentationSelection(current);
        if (plan.card.kind === "update") {
          return {
            ...cleared,
            nodes: cleared.nodes.map((node) =>
              node.id === plan.card.id
                ? {
                    ...node,
                    selected: true,
                    data: { ...node.data, artifactRef: plan.card.value },
                  }
                : node,
            ),
          };
        }
        const added: ArtifactViewerNode = {
          id: plan.card.id,
          type: ARTIFACT_VIEWER_NODE_TYPE,
          position: cardPosition,
          selected: true,
          data: { layout: null, mode: null, artifactRef: plan.card.value },
        };
        return { ...cleared, nodes: [...cleared.nodes, added] };
      });
      if (!committed) return null;
      applyAuthoringCommands([...(addNode ? [addNode] : []), ...plan.commands]);
      canvasSelection.selectOnly({
        nodeIds: [nodeId],
        viewerIds: [plan.card.id],
      });
      if (cellCanvasHandle && stepPosition) {
        const footprintWidth = NEW_STEP_FOOTPRINT_CELLS.widthCells * CELL_SIZE;
        const footprintHeight =
          NEW_STEP_FOOTPRINT_CELLS.heightCells * CELL_SIZE;
        const left = Math.min(cardPosition.x, stepPosition.x);
        const top = Math.min(cardPosition.y, stepPosition.y);
        const right = Math.max(
          cardPosition.x + cardWidth,
          stepPosition.x + footprintWidth,
        );
        const bottom = Math.max(
          cardPosition.y + footprintHeight,
          stepPosition.y + footprintHeight,
        );
        cellCanvasHandle.viewportHandle.fitBounds(
          { x: left, y: top, width: right - left, height: bottom - top },
          0.2,
          1,
        );
      }
      return nodeId;
    },
    [
      applyAuthoringCommands,
      artifactViewersRef,
      authoredDocumentRef,
      canvasSelection,
      cellCanvasHandle,
      commitArtifactViewers,
      edgesRef,
      localAuthoringEnabledRef,
      newCatalogNodeData,
      nodesRef,
      registry?.artifact_conversions,
      setRunError,
      visibleCanvasPoint,
    ],
  );

  /** Adds a node with its corner at `at`, else by `newStepPosition`. */
  const addCatalogNode = React.useCallback(
    (spec: NodeSpec, at?: XYPosition) => {
      const id = `node-${createUuid()}`;
      const place = at ?? libraryInsertAt;
      const position = place ?? newStepPosition();
      const data = newCatalogNodeData(spec);
      applyAuthoringCommands([addNodeCommand(id, data, position)]);
      canvasSelection.selectOnly({ nodeIds: [id] });
      setLibraryOpen(false);
      closeContextualDiscovery();
    },
    [
      applyAuthoringCommands,
      canvasSelection,
      closeContextualDiscovery,
      libraryInsertAt,
      newCatalogNodeData,
      newStepPosition,
      setLibraryOpen,
    ],
  );

  /**
   * Places a Task's assembly with its corner at `at`: every node and engine in
   * a row, left to right in the order the Nodes tab stacks them, wired as it
   * showed them. A file slot is left out, so its input stays open for a file.
   */
  const addTaskAssembly = React.useCallback(
    (assembly: TaskAssembly, at?: XYPosition) => {
      const origin = at ?? libraryInsertAt ?? newStepPosition();
      const ids = new Map<string, string>();
      const commands: GraphCommand[] = [];
      let column = 0;
      for (const part of assembly.parts) {
        if (!part.spec) continue;
        const id = `node-${createUuid()}`;
        ids.set(part.key, id);
        commands.push(
          addNodeCommand(id, newCatalogNodeData(part.spec), {
            x: origin.x + column * ASSEMBLY_COLUMN_STEP,
            y: origin.y,
          }),
        );
        column += 1;
      }
      for (const wire of assembly.wires) {
        const source = ids.get(wire.source);
        const target = ids.get(wire.target);
        if (!source || !target) continue;
        commands.push(
          addEdgeCommand(
            {
              source,
              sourcePort: wire.sourcePort,
              target,
              targetPort: wire.targetPort,
              targetPlug: null,
            },
            { enabled: true, collectionMode: "direct" },
            `edge-${createUuid()}`,
          ),
        );
      }
      if (commands.length === 0) return;
      applyAuthoringCommands(commands);
      canvasSelection.selectOnly({ nodeIds: [...ids.values()] });
      setLibraryOpen(false);
      closeContextualDiscovery();
    },
    [
      applyAuthoringCommands,
      canvasSelection,
      closeContextualDiscovery,
      libraryInsertAt,
      newCatalogNodeData,
      newStepPosition,
      setLibraryOpen,
    ],
  );

  // A node dragged from the Nodes tab lands where it is dropped. The listeners
  // sit on the document, as the artifact drop's do, so a drop anywhere over
  // the canvas is seen whichever layer is under the pointer.
  React.useEffect(() => {
    const overCanvas = (event: DragEvent) =>
      event.dataTransfer !== null &&
      (isNodeDrag(event.dataTransfer) || isAssemblyDrag(event.dataTransfer)) &&
      localAuthoringEnabled &&
      canvasAtPoint(event.clientX, event.clientY);
    const onDragOver = (event: DragEvent) => {
      if (!overCanvas(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
    };
    const onDrop = (event: DragEvent) => {
      if (!overCanvas(event)) return;
      const point = screenToCanvasPoint({ x: event.clientX, y: event.clientY });
      if (!point) return;
      const carried = readAssemblyDrag(event.dataTransfer!);
      if (carried) {
        const task = registry?.tasks.find((t) => t.slug === carried.task);
        const assembly =
          task && registry
            ? taskAssembly(
                task,
                catalogNodeSpecs(registry, openGraphId),
                carried.engines,
              )
            : null;
        if (!assembly) return;
        event.preventDefault();
        addTaskAssembly(assembly, point);
        return;
      }
      const spec = readNodeDrag(event.dataTransfer!, registry?.nodes ?? []);
      if (!spec) return;
      event.preventDefault();
      addCatalogNode(spec, point);
    };
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("drop", onDrop);
    };
  }, [
    addCatalogNode,
    addTaskAssembly,
    localAuthoringEnabled,
    openGraphId,
    registry,
    screenToCanvasPoint,
  ]);

  /** Places an output card fed by one port; its id once committed, else null. */
  const placeOutputCard = React.useCallback(
    (
      sourceNodeId: string,
      portName: string,
      flowPosition: XYPosition,
      avoidDuplicate = false,
      avoidWorkflowEdges = false,
    ): string | null => {
      const viewerId = `artifact-viewer-${createUuid()}`;
      const link: ArtifactViewerEdge = {
        id: `artifact-viewer-edge-${createUuid()}`,
        type: ARTIFACT_VIEWER_EDGE_TYPE,
        source: sourceNodeId,
        target: viewerId,
        targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
        data: { sourcePortName: portName },
      };
      const placedCard: ArtifactViewerNode = {
        id: viewerId,
        type: ARTIFACT_VIEWER_NODE_TYPE,
        position: flowPosition,
        selected: true,
        data: {
          layout: null,
          mode: "artifact",
          artifactRef: null,
        },
      };
      const committed = commitArtifactViewers((current) => {
        if (
          avoidDuplicate &&
          (current.edges.some((edge) => edge.source === sourceNodeId) ||
            (avoidWorkflowEdges &&
              edgesRef.current.some(
                (edge) =>
                  edge.source === sourceNodeId && edge.data?.enabled !== false,
              )))
        )
          return current;
        const cleared = withoutPresentationSelection(current);
        return {
          ...cleared,
          nodes: [...cleared.nodes, placedCard],
          edges: [...cleared.edges, link],
        };
      });
      // The card the person just pulled out is what they hold next, not the
      // node it came from.
      if (committed) canvasSelection.clearWorkflowSelection();
      setLibraryOpen(false);
      closeContextualDiscovery();
      return committed ? viewerId : null;
    },
    [
      canvasSelection,
      closeContextualDiscovery,
      commitArtifactViewers,
      edgesRef,
      setLibraryOpen,
    ],
  );

  const handleConnectionDrop = React.useCallback(
    ({
      fromNode,
      port,
      portName,
      plugId,
      meta,
      slot,
      enterFrom,
    }: {
      fromNode: WorkflowNode;
      port: Port;
      portName: string;
      plugId?: string;
      meta: PortMeta;
      slot: CellRect;
      enterFrom?: XYPosition;
    }) => {
      if (!registry) return;
      const upstream = meta.direction === "input";
      const catalogNodes = catalogNodeSpecs(registry, openGraphId);
      const candidates =
        port.direction === "input"
          ? upstreamCandidatesFromInput({
              targetPort: { ...port, direction: "input" },
              targetMeta: meta,
              registry,
              nodes: catalogNodes,
            })
          : downstreamCandidatesFromOutput({
              sourcePort: {
                ...port,
                shape: meta.shape,
                direction: "output",
              },
              sourceMeta: meta,
              sourceFeed: meta.feed ?? null,
              registry,
              nodes: catalogNodes,
            });
      // An input also takes a value: a new one of its scalar type, or one
      // from the Library, either placed as a card and wired in as an origin.
      const values =
        port.direction === "input" && !isServicePortMeta(meta)
          ? discoveryValuesForPort({
              port,
              libraryItems: libraryItemsByArtifactId.values(),
              bindings: fromNode.data.artifactTypeBindings,
              conversions: registry.artifact_conversions,
              catalog: registry.artifact_types,
            })
          : undefined;
      openContextualDiscovery({
        graphId: openGraphId,
        sourceNodeId: fromNode.id,
        sourceEndpoint: {
          kind: "port",
          portName,
          plugId,
          direction: meta.direction,
          meta,
        },
        sourcePortTitle: port.title ?? port.name,
        direction: upstream ? "upstream" : "downstream",
        slot,
        enterFrom,
        candidates,
        ...(values ? { values } : {}),
      });
    },
    [libraryItemsByArtifactId, openGraphId, openContextualDiscovery, registry],
  );

  /**
   * A value picked from a wire dropped off an input: its card lands in the
   * drop slot, its right edge where the slot's is so it stays clear of the
   * node, and an origin from that card fills the input. A new value is
   * created first, from the starter its type's editor gives.
   */
  const pickDiscoveryValue = React.useCallback(
    (option: DiscoveryValueOption) => {
      const session = contextualDiscovery;
      if (!session || !registry || !localAuthoringEnabled || running) return;
      const endpoint = session.sourceEndpoint;
      if (endpoint.kind !== "port" || endpoint.direction !== "input") return;
      const target = {
        nodeId: session.sourceNodeId,
        portName: endpoint.portName,
        plugId: endpoint.plugId ?? null,
      };
      const slotOrigin = cellToWorldOrigin(session.slot.col, session.slot.row);
      const position = {
        x:
          slotOrigin.x +
          session.slot.widthCells * CELL_SIZE -
          DEFAULT_ARTIFACT_CARD_WIDTH,
        y: slotOrigin.y,
      };
      closeContextualDiscovery();
      const place = (value: Parameters<typeof artifactDropPayload>[0]) => {
        const node = nodesRef.current.find(
          (candidate) => candidate.id === target.nodeId,
        );
        if (!node || !workflowNodeIsSupported(node.data)) return;
        const port = findInputPort(node.data.spec, target.portName);
        const payload = artifactDropPayload(value);
        const fits =
          port &&
          resolveArtifactDrop(
            payload,
            port,
            node.data.artifactTypeBindings,
            registry.artifact_conversions,
          );
        if (!port || !fits) {
          setRunError(
            "That input no longer takes this value: the port refuses the type, or two conversions tie.",
          );
          return;
        }
        const cardId = addArtifactCard(value, position);
        if (!cardId) return;
        const commands = artifactDropCommands(
          payload,
          target,
          port,
          node.data.artifactTypeBindings,
          {
            edges: edgesRef.current,
            origins: authoredDocumentRef.current.origins,
            conversions: registry.artifact_conversions,
          },
          cardId,
        );
        if (commands?.length) applyAuthoringCommands(commands);
        clearRunError();
      };
      if (option.kind === "library") {
        place(option.value);
        return;
      }
      const initiating = canvasTargetRef.current;
      const { id, schema_version } = option.artifactType;
      void createArtifact(workspaceId, {
        artifact_type: id,
        schema_version,
        payload: getDefaultPayloadForType(id, schema_version),
      })
        .then((created) => {
          if (
            !mayPlaceOnInitiatingCanvas({
              authoringEnabled: localAuthoringEnabledRef.current,
              active: canvasTargetRef.current,
              initiating,
            })
          )
            return;
          place(createdArtifactToRef(created));
        })
        .catch((error: unknown) =>
          setRunError(
            error instanceof Error
              ? error.message
              : "The new value could not be created.",
          ),
        );
    },
    [
      addArtifactCard,
      applyAuthoringCommands,
      authoredDocumentRef,
      canvasTargetRef,
      clearRunError,
      closeContextualDiscovery,
      contextualDiscovery,
      edgesRef,
      localAuthoringEnabled,
      localAuthoringEnabledRef,
      nodesRef,
      registry,
      running,
      setRunError,
      workspaceId,
    ],
  );

  const handleArtifactCardConnectionDrop = React.useCallback(
    ({
      cardId,
      slot,
      enterFrom,
    }: {
      cardId: string;
      slot: CellRect;
      enterFrom?: XYPosition;
    }): boolean => {
      if (!registry || !canEditProject || running) return false;
      const card = activeArtifactViewers.nodes.find(
        (node) => node.id === cardId,
      );
      const value =
        card &&
        artifactCardConnectionValue(card, activeArtifactViewers.edges, nodes);
      if (!card || !value || !cardArtifactRefs(value).length) return false;
      const port = artifactCardOutputPort(value);
      const candidates = downstreamCandidatesFromOutput({
        sourcePort: port,
        sourceMeta: portMetaForPort(port, port.shape),
        sourceFeed: null,
        registry,
        nodes: catalogNodeSpecs(registry, openGraphId),
      })
        .map((candidate) => ({
          ...candidate,
          choices: candidate.choices.filter((choice) => {
            if (
              choice.route.kind === "projection" ||
              choice.route.kind === "projection-conversion"
            )
              return false;
            const binding = choice.route.artifactTypeBinding;
            const bindings =
              binding?.endpoint === "target"
                ? { [binding.variable]: binding.artifactType }
                : {};
            const resolution = resolveArtifactDrop(
              artifactDropPayload(value),
              choice.candidatePort,
              bindings,
              registry.artifact_conversions,
            );
            return (
              resolution !== null &&
              resolution.collectionMode === choice.collectionMode &&
              JSON.stringify(resolution.conversionPath) ===
                JSON.stringify(
                  choice.route.conversionPath.map((conversion) => ({
                    id: conversion.key.id,
                    version: conversion.key.version,
                  })),
                )
            );
          }),
        }))
        .filter((candidate) => candidate.choices.length > 0);
      openContextualDiscovery({
        graphId: openGraphId,
        sourceNodeId: card.id,
        sourceEndpoint: { kind: "artifact-card" },
        sourcePortTitle: artifactDiscoverySourceTitle(
          value,
          registry.artifact_types,
        ),
        direction: "downstream",
        slot,
        enterFrom,
        candidates,
      });
      return true;
    },
    [
      activeArtifactViewers.edges,
      activeArtifactViewers.nodes,
      canEditProject,
      nodes,
      openGraphId,
      openContextualDiscovery,
      registry,
      running,
    ],
  );

  const confirmContextualDiscovery = React.useCallback(
    (
      candidate: ContextualCandidate,
      choice: ContextualRouteChoice,
      placement: DiscoveryPlacement,
    ) => {
      if (
        !contextualDiscovery ||
        !registry ||
        !canEditProject ||
        running ||
        contextualDiscovery.sourceEndpoint.kind === "node"
      )
        return;
      // A port prompt places the provider through the engine reducer, which
      // also writes a shared binding and chooses who stays selected.
      if (contextualDiscovery.trigger === "port_prompt") {
        chooseProvider(candidate.spec, choice, placement.position);
        return;
      }

      const upstream = contextualDiscovery.direction === "upstream";
      const id = `node-${createUuid()}`;
      const { data, plugId, position: placedPosition } = placement;
      const edgeId = `edge-${createUuid()}`;
      const selection = connectionRouteSelection(choice.route);
      const nodeCommand = addNodeCommand(id, data, placedPosition);

      if (contextualDiscovery.sourceEndpoint.kind === "artifact-card") {
        const card = activeArtifactViewers.nodes.find(
          (node) => node.id === contextualDiscovery.sourceNodeId,
        );
        const value =
          card &&
          artifactCardConnectionValue(
            card,
            activeArtifactViewers.edges,
            nodesRef.current,
          );
        if (!value) return;
        const commands = artifactDropCommands(
          artifactDropPayload(value),
          {
            nodeId: id,
            portName: choice.candidatePort.name,
            plugId: plugId ?? null,
          },
          choice.candidatePort,
          data.artifactTypeBindings,
          {
            edges: edgesRef.current,
            origins: authoredDocumentRef.current.origins,
            conversions: registry.artifact_conversions,
          },
          card.id,
        );
        if (!commands) return;
        applyAuthoringCommands([nodeCommand, ...commands]);
        canvasSelection.selectOnly({ nodeIds: [id] });
        closeContextualDiscovery();
        clearRunError();
        return;
      }

      const existingPort = contextualDiscovery.sourceEndpoint;
      if (
        upstream &&
        existingPort.direction === "input" &&
        isServicePortMeta(existingPort.meta)
      ) {
        connectFromWireDrop({
          consumerNodeId: contextualDiscovery.sourceNodeId,
          servicePortName: existingPort.portName,
          spec: candidate.spec,
          choice,
          placedPosition,
        });
        closeContextualDiscovery();
        return;
      }

      const edgeConnection: GraphConnection = upstream
        ? {
            source: id,
            sourcePort: choice.candidatePort.name,
            target: contextualDiscovery.sourceNodeId,
            targetPort: existingPort.portName,
            targetPlug: existingPort.plugId ?? null,
          }
        : {
            source: contextualDiscovery.sourceNodeId,
            sourcePort: existingPort.portName,
            target: id,
            targetPort: choice.candidatePort.name,
            targetPlug: plugId ?? null,
          };

      if (
        !isConnectionAccepted(
          edgeConnection,
          [...nodesRef.current, { id, data }],
          edgesRef.current,
          registry.artifact_types,
          registry.artifact_conversions,
          null,
          authoredDocumentRef.current.origins,
        )
      ) {
        closeContextualDiscovery();
        setRunError(
          "This input is already connected or no longer accepts this connection.",
        );
        return;
      }

      const edgeCommand = addEdgeCommand(
        edgeConnection,
        {
          enabled: true,
          collectionMode: choice.collectionMode,
          projection: selection.projection
            ? { path: [...selection.projection.path] }
            : undefined,
          conversionPath: selection.conversionPath.map((conversion) => ({
            id: conversion.id,
            version: conversion.version,
          })),
        },
        edgeId,
      );

      applyAuthoringCommands([nodeCommand, edgeCommand]);
      canvasSelection.selectOnly({ nodeIds: [id] });
      closeContextualDiscovery();
      clearRunError();
    },
    [
      activeArtifactViewers.nodes,
      activeArtifactViewers.edges,
      applyAuthoringCommands,
      canvasSelection,
      canEditProject,
      authoredDocumentRef,
      chooseProvider,
      clearRunError,
      closeContextualDiscovery,
      connectFromWireDrop,
      contextualDiscovery,
      edgesRef,
      nodesRef,
      registry,
      running,
      setRunError,
    ],
  );

  const activeContextualDiscovery =
    canEditProject && !running && contextualDiscovery?.graphId === openGraphId
      ? contextualDiscovery
      : null;

  const activeServicePort =
    activeContextualDiscovery?.trigger === "port_prompt" &&
    activeContextualDiscovery.sourceEndpoint.kind === "port"
      ? {
          cardId: activeContextualDiscovery.sourceNodeId,
          portId: activeContextualDiscovery.sourceEndpoint.portName,
        }
      : null;

  /** Adds an annotation with its corner at `at`, else mid-canvas. */
  const addAnnotation = React.useCallback(
    (kind: AnnotationKind, at?: { x: number; y: number }) => {
      const center = canvasCenter({ x: 480, y: 240 });
      const annotation = createAnnotationNode(
        kind,
        at ?? { x: center.x - 80, y: center.y - 60 },
      );
      const committed = commitArtifactViewers((current) => {
        const cleared = withoutPresentationSelection(current);
        return {
          ...cleared,
          annotations: [...cleared.annotations, annotation],
        };
      });
      if (committed) {
        canvasSelection.clearWorkflowSelection();
        // A note and a section are written where they land.
        if (kind === "text" || kind === "section") {
          setInlineEditingCardId(annotation.id);
        }
      }
      setShapesMenuOpen(false);
      setLibraryOpen(false);
    },
    [
      canvasCenter,
      canvasSelection,
      commitArtifactViewers,
      setInlineEditingCardId,
      setLibraryOpen,
      setShapesMenuOpen,
    ],
  );

  const duplicateSelectedNodes = React.useCallback(() => {
    const selectedNodes = nodes.filter((node) => node.selected);
    const selectedViewers = artifactViewers.nodes.filter(
      (node) => node.selected,
    );
    if ((!selectedNodes.length && !selectedViewers.length) || running) return;

    const duplicates = selectedNodes.map((node) => ({
      node,
      id: `node-${createUuid()}`,
    }));
    const duplicatedNodeIds = new Map(
      duplicates.map(({ node, id }) => [node.id, id]),
    );
    const duplicatedNodes = duplicates.flatMap(({ node, id }) => {
      const authoredNode = authoredDocument.nodes.find(
        (candidate) => candidate.id === node.id,
      );
      return authoredNode
        ? [
            {
              ...structuredClone(authoredNode),
              id,
              position: { x: node.position.x + 36, y: node.position.y + 36 },
            },
          ]
        : [];
    });
    const duplicatedEdges = authoredDocument.edges.flatMap((edge) => {
      const source = duplicatedNodeIds.get(edge.from_node);
      const target = duplicatedNodeIds.get(edge.to_node);
      if (!source || !target) return [];
      return [
        {
          ...structuredClone(edge),
          id: `edge-${createUuid()}`,
          from_node: source,
          to_node: target,
        },
      ];
    });
    const commands: GraphCommand[] = [
      ...duplicatedNodes.map((node) => ({
        kind: "add_node" as const,
        node,
      })),
      ...duplicatedEdges.map((edge) => ({
        kind: "add_edge" as const,
        edge,
      })),
    ];
    if (commands.length) applyAuthoringCommands(commands);
    const duplicatedViewerIds = new Map(
      selectedViewers.map((node) => [
        node.id,
        `artifact-viewer-${createUuid()}`,
      ]),
    );
    if (selectedViewers.length) {
      commitArtifactViewers((current) =>
        duplicateArtifactViewers(
          withoutPresentationSelection(current),
          duplicatedViewerIds,
          duplicatedNodeIds,
        ),
      );
    }
    // The copies are what a person holds after duplicating, in whichever layer
    // they were copied from.
    canvasSelection.selectOnly({
      nodeIds: duplicatedNodes.map((node) => node.id),
      viewerIds: [...duplicatedViewerIds.values()],
    });
    setPendingConnectionRoute(null);
    setRunError(null);
  }, [
    applyAuthoringCommands,
    artifactViewers.nodes,
    authoredDocument,
    canvasSelection,
    commitArtifactViewers,
    nodes,
    running,
    setPendingConnectionRoute,
    setRunError,
  ]);

  const removeCellElements = React.useCallback(
    (cardIds: readonly string[], pipeIds: readonly string[]) => {
      if (!localAuthoringEnabled) return;
      pruneInspectedPipes(pipeIds);
      const removals = partitionCellRemovals(
        cardIds,
        pipeIds,
        authoredDocumentRef.current,
        artifactViewers,
        artifactOriginCanvasEdges,
        nodesRef.current,
      );
      applyAuthoringCommands(removals.graphCommands);
      // A preview left with nothing to show leaves exactly as a selected card
      // does: it takes the constants it fed, its bindings and its activity
      // along with it.
      for (const id of removals.removedViewerIds) removeArtifactViewer(id);
      for (const id of removals.removedAnnotationIds) removeAnnotation(id);
      if (
        removals.frozenViewers.length ||
        removals.removedViewerEdgeIds.length
      ) {
        // Freezing the shown output onto a card and cutting its feed are one
        // edit. Committed separately, the card paints empty for a frame.
        const frozen = removals.frozenViewers.map(({ id, artifactRef }) => ({
          nodeId: id,
          artifactRef,
        }));
        const removed = new Set(removals.removedViewerEdgeIds);
        commitArtifactViewers((current) => {
          const unfrozen = withViewerArtifactRefs(current, frozen);
          if (removed.size === 0) return unfrozen;
          const edges = unfrozen.edges.filter((edge) => !removed.has(edge.id));
          return edges.length === unfrozen.edges.length
            ? unfrozen
            : { ...unfrozen, edges };
        });
      }
    },
    [
      applyAuthoringCommands,
      artifactOriginCanvasEdges,
      artifactViewers,
      commitArtifactViewers,
      localAuthoringEnabled,
      authoredDocumentRef,
      nodesRef,
      pruneInspectedPipes,
      removeAnnotation,
      removeArtifactViewer,
    ],
  );

  // --- Delete with Undo ------------------------------------------------------
  //
  // Every delete a person makes (Delete in the dock, the selection and the
  // menu, and the canvas's own ⌫) goes through `removeWithUndo`. The canvas's ⌫
  // reports pipes and cards in two calls, so the removals of one task are
  // gathered and applied once, on a microtask, as one batch with one snapshot.
  const [deleteNotice, setDeleteNotice] = React.useState<{
    key: string;
    lead: string;
    snapshot: DeleteSnapshot;
  } | null>(null);
  const pendingDeleteRef = React.useRef<{
    cards: Set<string>;
    pipes: Set<string>;
  } | null>(null);
  const flushDelete = React.useCallback(() => {
    const pending = pendingDeleteRef.current;
    pendingDeleteRef.current = null;
    if (!pending || !localAuthoringEnabled) return;
    const cardIds = [...pending.cards];
    const pipeIds = [...pending.pipes];
    const before = {
      document: authoredDocumentRef.current,
      presentation: artifactViewersRef.current,
    };
    let snapshot: DeleteSnapshot | null = null;
    try {
      snapshot = snapshotDelete(
        before,
        headAfterDelete(
          before,
          cardIds,
          pipeIds,
          artifactOriginCanvasEdges,
          nodesRef.current,
        ),
      );
    } catch {
      // A head the delete cannot be replayed on still deletes; it only has no Undo.
      snapshot = null;
    }
    removeCellElements(cardIds, pipeIds);
    if (!snapshot) return;
    const notice = deleteNoticeFor(snapshot, cardIds);
    setDeleteNotice({
      key: createUuid(),
      lead: t(notice.kind, { count: notice.count }),
      snapshot,
    });
  }, [
    artifactOriginCanvasEdges,
    artifactViewersRef,
    authoredDocumentRef,
    localAuthoringEnabled,
    nodesRef,
    removeCellElements,
  ]);
  const removeWithUndo = React.useCallback(
    (cardIds: readonly string[], pipeIds: readonly string[]) => {
      if (!cardIds.length && !pipeIds.length) return;
      let pending = pendingDeleteRef.current;
      if (!pending) {
        pending = { cards: new Set(), pipes: new Set() };
        pendingDeleteRef.current = pending;
        queueMicrotask(flushDelete);
      }
      for (const id of cardIds) pending.cards.add(id);
      for (const id of pipeIds) pending.pipes.add(id);
    },
    [flushDelete],
  );
  const undoDelete = React.useCallback(() => {
    const notice = deleteNotice;
    setDeleteNotice(null);
    if (!notice) return;
    const batch = undoBatch(notice.snapshot, {
      document: authoredDocumentRef.current,
      presentation: artifactViewersRef.current,
    });
    if (!batch || !localAuthoringEnabledRef.current) {
      toastManager.add({ title: t("notice.undoFailed"), type: "error" });
      return;
    }
    if (batch.commands.length) applyAuthoringCommands(batch.commands);
    const restoredPresentation = batch.presentation;
    if (restoredPresentation) commitArtifactViewers(() => restoredPresentation);
    canvasSelection.selectOnly(batch.restored);
  }, [
    applyAuthoringCommands,
    artifactViewersRef,
    authoredDocumentRef,
    canvasSelection,
    commitArtifactViewers,
    deleteNotice,
    localAuthoringEnabledRef,
    toastManager,
  ]);
  const dismissDeleteNotice = React.useCallback(
    () => setDeleteNotice(null),
    [],
  );

  const deleteSelectedNodes = React.useCallback(() => {
    if (!canvasReady || !selectedNodeIds.length || running) return;
    setPendingConnectionRoute(null);
    setRunError(null);
    removeWithUndo(selectedNodeIds, []);
  }, [
    canvasReady,
    removeWithUndo,
    running,
    selectedNodeIds,
    setPendingConnectionRoute,
    setRunError,
  ]);

  // The dock's Delete takes the pipes too: on a phone a selected pipe has no
  // Delete key, and its pill's remove control is a 16px target.
  const deleteSelection = React.useCallback(() => {
    if (!canvasReady || running) return;
    if (!selectedNodeIds.length && !selectedEdgeIdSet.size) return;
    setPendingConnectionRoute(null);
    setRunError(null);
    removeWithUndo(selectedNodeIds, [...selectedEdgeIdSet]);
  }, [
    canvasReady,
    removeWithUndo,
    running,
    selectedEdgeIdSet,
    selectedNodeIds,
    setPendingConnectionRoute,
    setRunError,
  ]);

  // A card's dynamic field asks the family that owns the node it stands for,
  // and only a saved node has a config and a bound key to answer from.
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

  // A wire's drop card lands clear of cards, but frames drawn under cards
  // take cards inside them.
  const discoveryObstacles = React.useMemo(
    () =>
      cellScene?.graph.cards.filter(
        (card) => !isAnnotationCard(card.id, cellScene.surfaceById),
      ),
    [cellScene],
  );

  // A selected node's title offers the nodes that could take its place
  // without dropping a connection.
  const nodeSwapCandidates = React.useCallback(
    (nodeId: string) => {
      if (!registry) return null;
      const node = nodesRef.current.find(({ id }) => id === nodeId);
      if (!node || !workflowNodeIsSupported(node.data)) return null;
      const links: SwapLink[] = [];
      for (const edge of edgesRef.current) {
        const end =
          edge.target === nodeId
            ? "input"
            : edge.source === nodeId
              ? "output"
              : null;
        if (!end) continue;
        const peer = nodesRef.current.find(
          ({ id }) => id === (end === "input" ? edge.source : edge.target),
        );
        const resolved =
          peer &&
          resolveCellPortEndpoint(
            peer,
            end === "input"
              ? edge.sourcePort
              : edge.targetPlug
                ? `${edge.targetPort}::${edge.targetPlug}`
                : edge.targetPort,
            end === "input" ? "output" : "input",
          );
        // A connection the catalog cannot follow cannot be kept.
        if (!resolved) return null;
        links.push({
          edge,
          end,
          peerPort: resolved.port,
          peerMeta: resolved.meta,
        });
      }
      return {
        node,
        candidates: swapCandidates({
          spec: node.data.spec,
          links,
          origins: authoredDocumentRef.current.origins.filter(
            (origin) => origin.to_node === nodeId,
          ),
          registry,
          nodes: catalogNodeSpecs(registry, openGraphId),
        }),
      };
    },
    [authoredDocumentRef, edgesRef, nodesRef, openGraphId, registry],
  );

  const openNodeSwap = React.useCallback(
    (nodeId: string) => {
      const card = cellScene?.graph.cards.find(({ id }) => id === nodeId);
      const found = nodeSwapCandidates(nodeId);
      if (!card || !found || !canEditProject || running) return;
      openContextualDiscovery({
        graphId: openGraphId,
        sourceNodeId: nodeId,
        sourceEndpoint: { kind: "node" },
        sourcePortTitle: card.title,
        direction: "downstream",
        slot: {
          col: card.col,
          row: card.row,
          widthCells: card.widthCells,
          heightCells: card.heightCells,
        },
        candidates: found.candidates.map(({ spec }) => ({
          spec,
          choices: [],
        })),
      });
    },
    [
      canEditProject,
      cellScene,
      nodeSwapCandidates,
      openContextualDiscovery,
      openGraphId,
      running,
    ],
  );

  /**
   * Replaces the node under the swap list with `picked`, in one undoable
   * step: the new node takes the old one's place and every connection.
   */
  const swapNode = React.useCallback(
    (picked: ContextualCandidate) => {
      const nodeId = contextualDiscovery?.sourceNodeId;
      const found = nodeId ? nodeSwapCandidates(nodeId) : null;
      const swap = found?.candidates.find(
        ({ spec }) => catalogNodeKey(spec) === catalogNodeKey(picked.spec),
      );
      if (!nodeId || !found || !swap || !canEditProject || running) return;
      const id = `node-${createUuid()}`;
      const data = newCatalogNodeData(swap.spec);
      for (const { link, choice } of swap.links) {
        const binding = choice.route.artifactTypeBinding;
        if (binding?.endpoint === (link.end === "input" ? "target" : "source"))
          data.artifactTypeBindings = {
            ...data.artifactTypeBindings,
            [binding.variable]: binding.artifactType,
          };
      }
      const commands: GraphCommand[] = [
        { kind: "remove_nodes", node_ids: [nodeId] },
        addNodeCommand(id, data, found.node.position),
      ];
      for (const { link, choice } of swap.links) {
        const selection = connectionRouteSelection(choice.route);
        const plug = choice.usesInstancePlug
          ? (data.inputPlugs.find(
              (p) => p.portName === choice.candidatePort.name,
            )?.id ?? null)
          : null;
        const connection: GraphConnection =
          link.end === "input"
            ? {
                source: link.edge.source,
                sourcePort: link.edge.sourcePort,
                target: id,
                targetPort: choice.candidatePort.name,
                targetPlug: plug,
              }
            : {
                source: id,
                sourcePort: choice.candidatePort.name,
                target: link.edge.target,
                targetPort: link.edge.targetPort,
                targetPlug: link.edge.targetPlug ?? null,
              };
        commands.push(
          addEdgeCommand(
            connection,
            {
              enabled: link.edge.data?.enabled ?? true,
              collectionMode: choice.collectionMode,
              projection: selection.projection
                ? { path: [...selection.projection.path] }
                : undefined,
              conversionPath: selection.conversionPath.map((conversion) => ({
                id: conversion.id,
                version: conversion.version,
              })),
            },
            `edge-${createUuid()}`,
          ),
        );
      }
      for (const { origin, port } of swap.origins)
        commands.push({
          kind: "add_origin",
          origin: {
            ...origin,
            id: `origin-${createUuid()}`,
            to_node: id,
            to_port: port,
            to_plug: null,
          },
        });
      applyAuthoringCommands(commands);
      canvasSelection.selectOnly({ nodeIds: [id] });
      closeContextualDiscovery();
      clearRunError();
    },
    [
      applyAuthoringCommands,
      canEditProject,
      canvasSelection,
      clearRunError,
      closeContextualDiscovery,
      contextualDiscovery,
      newCatalogNodeData,
      nodeSwapCandidates,
      running,
    ],
  );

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

  // --- Clean-up and its undo ---------------------------------------------------

  const [cleanupParams, setCleanupParams] = React.useState<CellCleanupParams>(
    DEFAULT_CELL_CLEANUP_PARAMS,
  );
  const cleanupTargetKey = `${projectId ?? "draft"}:${openGraphId ?? "none"}`;
  const [cleanupHistory, setCleanupHistory] =
    React.useState<CleanupHistory | null>(null);
  const activeCleanupHistory =
    cleanupHistory && cleanupHistory.targetKey === cleanupTargetKey
      ? cleanupHistory
      : null;
  const activeCleanupToast =
    activeCleanupHistory?.toast && !engineConnectNotice
      ? activeCleanupHistory.toast
      : null;
  const cleanupUndoCount = activeCleanupHistory?.stack.length ?? 0;

  React.useEffect(() => {
    if (!cleanupPanelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCleanupPanelOpen(false);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && cleanupWrapRef.current?.contains(target)) {
        return;
      }
      setCleanupPanelOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [cleanupPanelOpen, cleanupWrapRef, setCleanupPanelOpen]);

  const runCanvasCleanup = React.useCallback(
    (scope: "all" | "selected", paramsOverride?: CellCleanupParams) => {
      if (!registry || !localAuthoringEnabledRef.current || running) return;
      const selectedIds =
        scope === "selected"
          ? new Set<string>([
              ...selectedNodeIdSet,
              ...selectedAgentIds,
              ...artifactViewersRef.current.nodes
                .filter((node) => node.selected)
                .map((node) => node.id),
            ])
          : undefined;
      if (selectedIds && selectedIds.size < 2) return;
      const currentViewers = artifactViewersRef.current;
      const plan = planWorkbenchCanvasCleanup({
        workspaceId,
        document: authoredDocumentRef.current,
        artifactViewers: currentViewers,
        registry,
        nodes: nodesRef.current,
        nodeInstanceStates,
        collapsedAppendices,
        configSections,
        imageNaturalSizes: cellImageNaturalSizes,
        selectedCardIds: selectedIds,
        params: paramsOverride ?? cleanupParams,
      });
      if (!plan.changed) return;
      if (plan.graphCommands.length > 0) {
        applyAuthoringCommands(plan.graphCommands);
      }
      if (
        artifactViewerLayerChanged(currentViewers, plan.nextArtifactViewers)
      ) {
        commitArtifactViewers(() => plan.nextArtifactViewers);
      }
      if (plan.bounds && cellCanvasHandle && canvasSectionRef.current) {
        const rect = canvasSectionRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const topLeft = cellCanvasHandle.viewportHandle.screenToWorld(
            rect.left,
            rect.top,
          );
          const bottomRight = cellCanvasHandle.viewportHandle.screenToWorld(
            rect.right,
            rect.bottom,
          );
          const visMinX = Math.min(topLeft.x, bottomRight.x);
          const visMaxX = Math.max(topLeft.x, bottomRight.x);
          const visMinY = Math.min(topLeft.y, bottomRight.y);
          const visMaxY = Math.max(topLeft.y, bottomRight.y);
          const planMaxX = plan.bounds.x + plan.bounds.width;
          const planMaxY = plan.bounds.y + plan.bounds.height;
          const intersects =
            planMaxX > visMinX &&
            plan.bounds.x < visMaxX &&
            planMaxY > visMinY &&
            plan.bounds.y < visMaxY;
          if (!intersects) {
            cellCanvasHandle.viewportHandle.fitBounds(plan.bounds, 0.2, 1);
          }
        }
      }
      setPendingConnectionRoute(null);
      dismissEngineConnectNotice();
      const lead = cleanupLead(scope, plan);
      setCleanupHistory((current) => {
        const sameTarget = current && current.targetKey === cleanupTargetKey;
        const nextStack = sameTarget
          ? [...current.stack, plan.undoSnapshot]
          : [plan.undoSnapshot];
        const nextInitial = sameTarget
          ? mergeCleanupUndoSnapshots(
              current.initialSnapshot,
              plan.undoSnapshot,
            )
          : plan.undoSnapshot;
        return {
          targetKey: cleanupTargetKey,
          stack: nextStack,
          initialSnapshot: nextInitial,
          toast: { key: createUuid(), lead },
        };
      });
    },
    [
      applyAuthoringCommands,
      artifactViewersRef,
      authoredDocumentRef,
      canvasSectionRef,
      cellCanvasHandle,
      cellImageNaturalSizes,
      cleanupParams,
      cleanupTargetKey,
      collapsedAppendices,
      commitArtifactViewers,
      configSections,
      dismissEngineConnectNotice,
      localAuthoringEnabledRef,
      nodeInstanceStates,
      nodesRef,
      registry,
      running,
      selectedAgentIds,
      selectedNodeIdSet,
      setPendingConnectionRoute,
      workspaceId,
    ],
  );

  const applyCleanupUndoSnapshot = React.useCallback(
    (snapshot: CellCleanupUndoSnapshot) => {
      const currentViewers = artifactViewersRef.current;
      const undo = buildCleanupUndoPlan(
        authoredDocumentRef.current,
        currentViewers,
        snapshot,
      );
      if (!undo.changed) return;
      if (undo.graphCommands.length > 0) {
        applyAuthoringCommands(undo.graphCommands);
      }
      if (
        artifactViewerLayerChanged(currentViewers, undo.nextArtifactViewers)
      ) {
        commitArtifactViewers(() => undo.nextArtifactViewers);
      }
    },
    [
      applyAuthoringCommands,
      artifactViewersRef,
      authoredDocumentRef,
      commitArtifactViewers,
    ],
  );

  const undoCanvasCleanup = React.useCallback(() => {
    if (
      !cleanupHistory ||
      cleanupHistory.targetKey !== cleanupTargetKey ||
      cleanupHistory.stack.length === 0 ||
      !localAuthoringEnabledRef.current ||
      running
    ) {
      setCleanupHistory(null);
      return;
    }
    const latest = cleanupHistory.stack[cleanupHistory.stack.length - 1];
    if (!latest) {
      setCleanupHistory(null);
      return;
    }
    const remaining = cleanupHistory.stack.slice(0, -1);
    if (remaining.length === 0) {
      setCleanupHistory(null);
    } else {
      const remainingInitial = remaining.reduce((acc, snap) =>
        mergeCleanupUndoSnapshots(acc, snap),
      );
      setCleanupHistory({
        targetKey: cleanupTargetKey,
        stack: remaining,
        initialSnapshot: remainingInitial,
        toast: {
          key: createUuid(),
          lead: cleanupUndoLead(remaining.length),
        },
      });
    }
    applyCleanupUndoSnapshot(latest);
  }, [
    applyCleanupUndoSnapshot,
    cleanupHistory,
    cleanupTargetKey,
    localAuthoringEnabledRef,
    running,
  ]);

  const revertCanvasCleanupToInitial = React.useCallback(() => {
    if (
      !cleanupHistory ||
      cleanupHistory.targetKey !== cleanupTargetKey ||
      cleanupHistory.stack.length === 0 ||
      !localAuthoringEnabledRef.current ||
      running
    ) {
      setCleanupHistory(null);
      return;
    }
    const initial = cleanupHistory.initialSnapshot;
    setCleanupHistory(null);
    applyCleanupUndoSnapshot(initial);
  }, [
    applyCleanupUndoSnapshot,
    cleanupHistory,
    cleanupTargetKey,
    localAuthoringEnabledRef,
    running,
  ]);

  const dismissCleanupToast = React.useCallback(
    () =>
      setCleanupHistory((current) =>
        current ? { ...current, toast: null } : null,
      ),
    [],
  );

  // --- What the canvas is handed ---------------------------------------------

  const cellSelectedCardIds = React.useMemo(
    () => new Set(selectedNodeIds),
    [selectedNodeIds],
  );

  /**
   * The canvas's callbacks are props of `React.memo`'d cards: a new function
   * identity rerenders every card. Each commit stores the live values here and
   * the callbacks below are stable, so a card only rerenders when its own data
   * moves, while a handler still reads the current graph, never a stale one.
   */
  const canvasLiveRef = React.useRef({
    nodes,
    artifactViewers,
    activeServicePort,
    openGraphId,
    canvasCenter,
    removeWithUndo,
    runWorkflow,
    isValidConnection,
    onConnect,
    onCellArtifactImageLoad,
    canvasSelection,
    closeGridPanel,
    closeContextualDiscovery,
    closeCanvasPopovers,
    closeInspectedPipe,
    toggleInspectedPipe,
    setConfigSection,
    applyAuthoringCommands,
    setArtifactViewers,
    updateArtifactViewerLayout,
    updateAnnotationLayout,
    removeNodeInputPlug,
    pickEngine,
    closePrompt,
    handleConnectionDrop,
    handleArtifactCardConnectionDrop,
    canEditProject,
  });
  React.useLayoutEffect(() => {
    canvasLiveRef.current = {
      nodes,
      artifactViewers,
      activeServicePort,
      openGraphId,
      canvasCenter,
      removeWithUndo,
      runWorkflow,
      isValidConnection,
      onConnect,
      onCellArtifactImageLoad,
      canvasSelection,
      closeGridPanel,
      closeContextualDiscovery,
      closeCanvasPopovers,
      closeInspectedPipe,
      toggleInspectedPipe,
      setConfigSection,
      applyAuthoringCommands,
      setArtifactViewers,
      updateArtifactViewerLayout,
      updateAnnotationLayout,
      removeNodeInputPlug,
      pickEngine,
      closePrompt,
      handleConnectionDrop,
      handleArtifactCardConnectionDrop,
      canEditProject,
    };
  });

  const moveCellCards: NonNullable<CellCanvasProps["onMoveCards"]> =
    React.useCallback(
      (moves) => {
        const live = canvasLiveRef.current;
        if (!localAuthoringEnabledRef.current) return;
        const { graphCommands, viewerPositions, annotationPositions } =
          partitionCellMoves(
            moves,
            authoredDocumentRef.current,
            live.artifactViewers,
          );
        live.applyAuthoringCommands(graphCommands);
        if (viewerPositions.length || annotationPositions.length) {
          const viewers = new Map(
            viewerPositions.map(({ viewer_id, x, y }) => [viewer_id, { x, y }]),
          );
          const annotations = new Map(
            annotationPositions.map(({ annotation_id, x, y }) => [
              annotation_id,
              { x, y },
            ]),
          );
          live.setArtifactViewers((current) => ({
            ...current,
            nodes: current.nodes.map((node) => {
              const position = viewers.get(node.id);
              return position ? { ...node, position } : node;
            }),
            annotations: current.annotations.map((node) => {
              const position = annotations.get(node.id);
              return position ? { ...node, position } : node;
            }),
          }));
          if (viewerPositions.length)
            presentationRoomSyncRef.current.submitMove(viewerPositions);
          if (annotationPositions.length)
            presentationRoomSyncRef.current.submitMoveAnnotations(
              annotationPositions,
            );
        }
      },
      [authoredDocumentRef, localAuthoringEnabledRef, presentationRoomSyncRef],
    );

  const resizeCellCard: NonNullable<CellCanvasProps["onResizeCard"]> =
    React.useCallback(
      (commit) => {
        const live = canvasLiveRef.current;
        const { cardId, widthCells, heightCells } = commit;
        const width = widthCells * CELL_SIZE;
        const height = heightCells * CELL_SIZE;
        const viewer = live.artifactViewers.nodes.find(
          (node) => node.id === cardId,
        );
        if (viewer) {
          live.updateArtifactViewerLayout(cardId, {
            ...viewer.data.layout,
            width,
            bodyHeight: height,
          });
        } else if (
          live.artifactViewers.annotations.some((node) => node.id === cardId)
        ) {
          live.updateAnnotationLayout(cardId, { width, height });
        } else {
          live.applyAuthoringCommands(
            graphCommandsFromCellResizeForDocument(
              authoredDocumentRef.current,
              commit,
            ),
          );
        }
      },
      [authoredDocumentRef],
    );

  const onCellConnectDropEmpty: NonNullable<
    CellCanvasProps["onConnectDropEmpty"]
  > = React.useCallback(
    (event) => {
      const live = canvasLiveRef.current;
      live.closeContextualDiscovery();
      live.closeInspectedPipe();
      if (!live.canEditProject || !localAuthoringEnabledRef.current) return;
      // The chooser names a spot beside the card; only a release is hit-tested.
      // A release over a card still opens: the drop card lands in the nearest
      // free space, as a dropped card does.
      const askForNode = event.trigger === "chooser";
      const target = askForNode
        ? null
        : document.elementFromPoint(event.clientPoint.x, event.clientPoint.y);
      if (!askForNode && !isOnCanvasPane(target)) return;
      if (
        event.direction === "downstream" &&
        event.sourcePortId === ARTIFACT_CARD_OUTPUT_HANDLE
      ) {
        live.handleArtifactCardConnectionDrop({
          cardId: event.sourceCardId,
          slot: event.slot,
          enterFrom: event.ghostOrigin,
        });
        return;
      }
      const fromNode = live.nodes.find(
        (node) => node.id === event.sourceCardId,
      );
      if (!fromNode || !workflowNodeIsSupported(fromNode.data)) return;
      const resolved = resolveCellPortEndpoint(
        fromNode,
        event.sourcePortId,
        event.direction === "upstream" ? "input" : "output",
      );
      if (!resolved) return;
      live.handleConnectionDrop({
        fromNode,
        ...resolved,
        slot: event.slot,
        enterFrom: event.ghostOrigin,
      });
    },
    [localAuthoringEnabledRef],
  );

  // --- The canvas's stable callbacks -------------------------------------------
  // The values these read change far more often than the callbacks' meaning, so
  // they go through `canvasLiveRef`; the cards are `React.memo`'d and must keep
  // the same function identity from frame to frame.
  const onCanConnectStable = React.useCallback(
    (
      candidate: Parameters<NonNullable<CellCanvasProps["onCanConnect"]>>[0],
    ) => {
      const live = canvasLiveRef.current;
      const connection = cellConnectionToWorkbenchConnection(
        live.nodes,
        live.artifactViewers.nodes,
        candidate,
      );
      return connection !== null && live.isValidConnection(connection);
    },
    [],
  );
  const onConnectStable = React.useCallback(
    (candidate: Parameters<NonNullable<CellCanvasProps["onConnect"]>>[0]) => {
      const live = canvasLiveRef.current;
      const connection = cellConnectionToWorkbenchConnection(
        live.nodes,
        live.artifactViewers.nodes,
        candidate,
      );
      if (connection) live.onConnect(connection);
    },
    [],
  );
  const onRemoveCardsStable = React.useCallback((ids: readonly string[]) => {
    canvasLiveRef.current.removeWithUndo(ids, []);
  }, []);
  const onRemovePipesStable = React.useCallback((ids: readonly string[]) => {
    canvasLiveRef.current.removeWithUndo([], ids);
  }, []);
  const onSelectionChangeStable = React.useCallback(
    (
      selection: Parameters<
        NonNullable<CellCanvasProps["onSelectionChange"]>
      >[0],
    ) => {
      const live = canvasLiveRef.current;
      live.canvasSelection.selectOnly(
        partitionCellSelection(
          selection,
          authoredDocumentRef.current,
          live.artifactViewers,
        ),
      );
    },
    [authoredDocumentRef],
  );
  const onPaneClickStable = React.useCallback(() => {
    const live = canvasLiveRef.current;
    live.closeGridPanel();
    live.closeCanvasPopovers(false);
  }, []);
  const onSelectEdgeAttachmentStable = React.useCallback(
    (
      pipeId: Parameters<
        NonNullable<CellCanvasProps["onSelectEdgeAttachment"]>
      >[0],
      anchor: Parameters<
        NonNullable<CellCanvasProps["onSelectEdgeAttachment"]>
      >[1],
    ) => {
      const live = canvasLiveRef.current;
      live.toggleInspectedPipe(
        live.openGraphId,
        pipeId,
        anchor ?? live.canvasCenter({ x: 0, y: 0 }),
      );
    },
    [],
  );
  const onOperatorRunStable = React.useCallback((cardId: string) => {
    const live = canvasLiveRef.current;
    live.canvasSelection.selectOnly({ nodeIds: [cardId] });
    void live.runWorkflow("selected", [cardId]);
  }, []);
  const onOperatorPromoteConfigFieldStable = React.useCallback(
    (cardId: string, fieldId: string) => {
      if (!localAuthoringEnabledRef.current) return;
      canvasLiveRef.current.setConfigSection(
        cardId,
        configPortSectionKey(fieldId),
        true,
      );
    },
    [localAuthoringEnabledRef],
  );
  const onOperatorUnbindConfigFieldStable = React.useCallback(
    (cardId: string, fieldId: string) => {
      if (!localAuthoringEnabledRef.current) return;
      const live = canvasLiveRef.current;
      // Back inline: drop what fills it, and its promotion with it.
      live.setConfigSection(cardId, configPortSectionKey(fieldId), false);
      const commands = graphCommandsFromConfigUnbind(
        authoredDocumentRef.current,
        cardId,
        fieldId,
      );
      if (commands.length > 0) live.applyAuthoringCommands(commands);
    },
    [authoredDocumentRef, localAuthoringEnabledRef],
  );
  const onOperatorRemovePlugStable = React.useCallback(
    (cardId: string, portName: string, plugId: string) => {
      canvasLiveRef.current.removeNodeInputPlug(
        cardId,
        plugIdOnPort(portName, plugId),
      );
    },
    [],
  );
  // Gated at the call site below: a viewer without local authoring gets
  // `undefined`, never this function.
  const onPickServiceEngineStable = React.useCallback(
    (cardId: string, portId: string) => {
      const live = canvasLiveRef.current;
      if (
        live.activeServicePort?.cardId === cardId &&
        live.activeServicePort.portId === portId
      ) {
        live.closePrompt();
      } else {
        live.pickEngine(cardId, portId);
      }
    },
    [],
  );
  const onCollectionRemoveMemberStable = React.useCallback(
    (cardId: string, memberId: string) => {
      canvasLiveRef.current.removeNodeInputPlug(
        cardId,
        plugIdOnPort(COLLECTION_PORT, memberId),
      );
    },
    [],
  );

  const anchor =
    cellScene && activeContextualDiscovery
      ? discoveryAnchor(
          cellScene.graph.cards,
          activeContextualDiscovery,
          cellLook.well === "punched",
        )
      : null;

  const activeInspectedPipe = React.useMemo<{
    pipe: CellInspectedPipe;
    anchor: WorldPoint;
  } | null>(() => {
    if (!inspectedPipe || inspectedPipe.graphId !== openGraphId) {
      return null;
    }
    const workflowEdge = canvasEdges.find(
      (edge) => edge.id === inspectedPipe.pipeId,
    );
    if (workflowEdge) {
      return {
        pipe: { kind: "workflow", edge: workflowEdge },
        anchor: inspectedPipe.anchor,
      };
    }
    const originEdge = artifactOriginCanvasEdges.find(
      (edge) => edge.id === inspectedPipe.pipeId,
    );
    if (originEdge) {
      return {
        pipe: { kind: "origin", edge: originEdge },
        anchor: inspectedPipe.anchor,
      };
    }
    const viewerEdge = artifactViewerCanvasEdges.find(
      (edge) => edge.id === inspectedPipe.pipeId,
    );
    if (viewerEdge) {
      return {
        pipe: { kind: "viewer", edge: viewerEdge },
        anchor: inspectedPipe.anchor,
      };
    }
    return null;
  }, [
    artifactOriginCanvasEdges,
    artifactViewerCanvasEdges,
    canvasEdges,
    inspectedPipe,
    openGraphId,
  ]);

  const activeInspectedServicePreview = React.useMemo<{
    readonly providerTitle: string;
    readonly consumerTitle: string;
    readonly target: NodeLivePreviewTarget;
  } | null>(() => {
    if (activeInspectedPipe?.pipe.kind !== "workflow") return null;
    if (!projectId || !openGraphId) return null;
    const edge = activeInspectedPipe.pipe.edge;
    const sourceNode = nodes.find((node) => node.id === edge.source);
    const targetNode = nodes.find((node) => node.id === edge.target);
    if (!sourceNode || !targetNode) return null;
    const targetPort = findInputPort(targetNode.data.spec, edge.targetPort);
    if (targetPort?.kind !== "service") return null;
    return {
      providerTitle: sourceNode.data.spec.title,
      consumerTitle: targetNode.data.spec.title,
      target: {
        nodeId: targetNode.id,
        nodeTitle: targetNode.data.spec.title,
        subtitle: `${sourceNode.data.spec.title} → ${targetNode.data.spec.title}`,
      },
    };
  }, [activeInspectedPipe, nodes, openGraphId, projectId]);

  // Offered when a dragged output has no compatible node: show its artifacts.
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

  // The canvas is rebuilt only when a value it actually draws changes; the
  // handlers keep their identity between those builds (see `canvasLiveRef`).
  // The memo waits on the verbs' function identities, not the `cardVerbs`
  // container, which the command hook rebuilds every render around stable
  // `useCallback`s; the spread draws those same stable members.
  const canvasProps: CanvasHostCanvasProps | null = React.useMemo(
    () =>
      cellScene
        ? {
            presenceStore: projectRoom.presenceStore,
            localSessionId: projectRoom.localSessionId,
            graphId: openGraphId,
            ...cellScene,
            look: cellLook,
            routing: cellRouting,
            editable: localAuthoringEnabled,
            selectedCardIds: cellSelectedCardIds,
            selectedPipeIds: selectedEdgeIdSet,
            inspectedPipeId: activeInspectedPipe?.pipe.edge.id ?? null,
            autoFitOnMount: false,
            getFitObstacles: fitObstacles,
            exposeDebugApi: process.env.NODE_ENV !== "production",
            onHandleReady: setCellCanvasHandle,
            onOpenInStage,
            onMoveCards: moveCellCards,
            onDragCardsProgress,
            onResizeCard: resizeCellCard,
            onCanConnect: onCanConnectStable,
            onConnect: onConnectStable,
            onConnectDropEmpty: onCellConnectDropEmpty,
            onSwapCard: openNodeSwap,
            swappingCardId:
              activeContextualDiscovery?.sourceEndpoint.kind === "node"
                ? activeContextualDiscovery.sourceNodeId
                : null,
            onRemoveCards: onRemoveCardsStable,
            onRemovePipes: onRemovePipesStable,
            onSelectionChange: onSelectionChangeStable,
            onPaneClick: onPaneClickStable,
            onSelectEdgeAttachment: onSelectEdgeAttachmentStable,
            onOperatorRun: onOperatorRunStable,
            onOperatorConfigChange: updateConfig,
            onOperatorListFieldOptions: listCellFieldOptions,
            onOperatorPromoteConfigField: onOperatorPromoteConfigFieldStable,
            onOperatorUnbindConfigField: onOperatorUnbindConfigFieldStable,
            onOperatorToggleConfigSection: setConfigSection,
            onOperatorAddPlug: addNodeInputPlug,
            onOperatorRemovePlug: onOperatorRemovePlugStable,
            onOperatorToggleAppendix: toggleAppendix,
            onOutputPortClick,
            activeServicePort,
            onPickServiceEngine: localAuthoringEnabled
              ? onPickServiceEngineStable
              : undefined,
            onAnnotationColorChange: updateAnnotationColor,
            onAnnotationTextChange: updateAnnotationText,
            onAnnotationTitleChange: updateAnnotationTitle,
            canMergeArtifactCards,
            onMergeArtifactCards: mergeArtifactCards,
            onReorderArtifactCardItem: reorderArtifactCardItem,
            onMergeArtifactCardRun: mergeArtifactCardRun,
            onInsertArtifactCardIntoSequence: insertArtifactCardIntoSequence,
            onExtractArtifactCardItem: extractArtifactCardItem,
            onRemoveArtifactCardItem: removeArtifactCardItem,
            onUngroupArtifactCard: ungroupArtifacts,
            ...cardVerbs,
            onConvertToSchemaBuilder: localAuthoringEnabled
              ? schemaBuilderConversion.open
              : undefined,
            onArtifactRename: updateArtifactViewerTitle,
            inlineEditingCardId,
            onSetInlineEditingCardId: setInlineEditingCardId,
            onInlineArtifactSaved: handleInlineArtifactSaved,
            onArtifactImageLoad: onCellArtifactImageLoad,
            onCollectionRemoveMember: onCollectionRemoveMemberStable,
          }
        : null,
    // The spread `...cardVerbs` names the container; its members are the
    // stable identities listed below, which is what the canvas compares.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      activeContextualDiscovery,
      activeInspectedPipe,
      activeServicePort,
      addNodeInputPlug,
      canMergeArtifactCards,
      // The card verbs live in an object the command hook rebuilds each
      // render; their identities are the stable useCallbacks, so those —
      // not the container — are what the memo waits on.
      cardVerbs.onArtifactDownload,
      cardVerbs.onArtifactSaveToLibrary,
      cardVerbs.onArtifactEdit,
      cardVerbs.onArtifactDuplicateAndEdit,
      cellLook,
      cellRouting,
      cellScene,
      cellSelectedCardIds,
      extractArtifactCardItem,
      handleInlineArtifactSaved,
      insertArtifactCardIntoSequence,
      localAuthoringEnabled,
      listCellFieldOptions,
      mergeArtifactCardRun,
      mergeArtifactCards,
      moveCellCards,
      onCellArtifactImageLoad,
      onCellConnectDropEmpty,
      onCollectionRemoveMemberStable,
      onConnectStable,
      onCanConnectStable,
      onDragCardsProgress,
      onOpenInStage,
      onOperatorPromoteConfigFieldStable,
      onOperatorRemovePlugStable,
      onOperatorRunStable,
      onOperatorUnbindConfigFieldStable,
      onPaneClickStable,
      onPickServiceEngineStable,
      onRemoveCardsStable,
      onRemovePipesStable,
      onSelectionChangeStable,
      onSelectEdgeAttachmentStable,
      onOutputPortClick,
      openGraphId,
      openNodeSwap,
      projectRoom.localSessionId,
      projectRoom.presenceStore,
      removeArtifactCardItem,
      reorderArtifactCardItem,
      resizeCellCard,
      schemaBuilderConversion.open,
      selectedEdgeIdSet,
      setCellCanvasHandle,
      setConfigSection,
      setInlineEditingCardId,
      toggleAppendix,
      ungroupArtifacts,
      updateAnnotationColor,
      updateAnnotationText,
      updateAnnotationTitle,
      updateArtifactViewerTitle,
      updateConfig,
      inlineEditingCardId,
    ],
  );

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

  const pipeInspector: CellPipeInspectorProps | null = activeInspectedPipe
    ? {
        pipe: activeInspectedPipe.pipe,
        anchor: activeInspectedPipe.anchor,
        editable: localAuthoringEnabled && !running,
        servicePreview: activeInspectedServicePreview
          ? {
              summary: `${activeInspectedServicePreview.providerTitle} → ${activeInspectedServicePreview.consumerTitle}`,
              hint: "Stream live frames (contact sheets, crops, or pages) processed by this node.",
              actionLabel: "Live preview",
              onInspect: () =>
                setLivePreviewTarget(activeInspectedServicePreview.target),
            }
          : null,
        onClose: closeInspectedPipe,
        onUpdateWorkflowEdge: updateEdge,
        onUpdateOriginCollectionMode: (originId, collectionMode) =>
          applyAuthoringCommands([
            {
              kind: "update_origin",
              origin_id: originId,
              update: { collection_mode: collectionMode },
            },
          ]),
        onUpdateViewerEdge: updateArtifactViewerEdge,
        viewerRemoveAction:
          activeInspectedPipe.pipe.kind === "viewer"
            ? viewerRemoveActionFor(
                classifyViewerEdgeRemoval(
                  activeInspectedPipe.pipe.edge,
                  authoredDocument,
                  artifactViewers,
                  artifactOriginCanvasEdges,
                  nodes,
                ),
              )
            : null,
        onRemovePipe: (pipeId) => removeWithUndo([], [pipeId]),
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
    addAnnotation,
    uploadFilesOntoCanvas,
    duplicateSelectedNodes,
    deleteSelectedNodes,
    deleteSelection,
    removeCellElements,
    removeWithUndo,
    deleteUndo: {
      notice: deleteNotice
        ? { key: deleteNotice.key, lead: deleteNotice.lead }
        : null,
      undo: undoDelete,
      dismiss: dismissDeleteNotice,
    },
    updateEdge,
    addWorkflowEdge,
    placeFolderDropGroups,
    placeLibraryItems,
    putFilesInStep,
    addFilesFrom,
    artifactEditor: {
      session: artifactEditor,
      openCreate: openCreateArtifact,
      onSaved: handleArtifactEditorSaved,
      close: () => setArtifactEditor(null),
    },
    schemaBuilderConversion: schemaBuilderConversion.dialog,
    livePreview: {
      target: livePreviewTarget,
      close: () => setLivePreviewTarget(null),
    },
    cleanup: {
      params: cleanupParams,
      setParams: setCleanupParams,
      run: runCanvasCleanup,
      undo: undoCanvasCleanup,
      revertToInitial: revertCanvasCleanupToInitial,
      undoCount: cleanupUndoCount,
      toast: activeCleanupToast,
      dismissToast: dismissCleanupToast,
    },
  };
}

export type CanvasController = ReturnType<typeof useCanvasController>;
