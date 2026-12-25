"use client";

import * as React from "react";

import type { NodeRegistry } from "@/lib/api";

import type { AreaEdit } from "../../authoring/tiff-window-context";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import {
  GIS_COMPOSE_MAP_OPERATOR_ID,
  isServiceProviderNode,
  type CanvasFitViewOptions,
  type WorkflowNode,
} from "../../authoring/types";
import type { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import type { CallTrailEntry } from "../../collaboration/workbench-sync-reducer";
import { GIS_VECTOR_LAYER_OPERATOR_ID } from "../canvas-host/gis-layer-plan";
import { planCommentPlacement } from "../canvas-host/placement";
import type { useCanvasController } from "../canvas-host/useCanvasController";
import type { CanvasScene } from "../canvas-host/useCanvasScene";
import type { GisLayerDialog } from "../dialogs/gis-layer/use-gis-layer-dialog";
import type { useFilesDialogs } from "../dialogs/use-files-dialogs";
import type { PanelView } from "../panels/panel-views";
import type { ReviewableOutput } from "../review/reviewable";
import type { useRunFlow } from "../run/use-run-flow";
import { collectMenuEntry } from "../session/selection-model";
import type { useSelectionModel } from "../session/useSelectionModel";
import type { StageChromeActions } from "../stage/stage-chrome-store";
import { resolveSelectionReviewTarget } from "../stage/stage-entry-model";
import {
  useWorkbenchCommands,
  type CommandHandlers,
  type WorkbenchCommands,
} from "./useWorkbenchCommands";

const NO_SURFACES: Readonly<Record<string, CellCardSurfaceData>> = {};

type CanvasController = ReturnType<typeof useCanvasController>;
type SelectionModel = ReturnType<typeof useSelectionModel>;
type RunFlowModel = ReturnType<typeof useRunFlow>;

export interface UseWorkbenchCommandHandlersInput {
  readonly areaEdits?: ReadonlyMap<string, AreaEdit>;
  readonly keyboard?: boolean;
  readonly projectId: string | null;
  readonly registry: NodeRegistry | undefined;
  readonly nodes: readonly WorkflowNode[];
  readonly actionableCards: readonly CellCardModel[];
  readonly selectAll: () => void;
  readonly cardLayer: ArtifactCardCanvasState;
  readonly selectedNodeIds: readonly string[];
  readonly selectedEdgeIdSet: ReadonlySet<string>;
  readonly cellScene: CanvasScene["cellScene"];
  readonly cellCanvasHandle: CellCanvasHandle | null;
  readonly canvasReady: boolean;
  readonly canvasSelection: ReturnType<typeof useCanvasSelection>;
  readonly canvas: CanvasController;
  readonly selection: SelectionModel;
  readonly runFlow: RunFlowModel;
  readonly callTrail: readonly CallTrailEntry[];
  readonly stageOpen: boolean;
  readonly reviewEditing: boolean;
  readonly stageActions: StageChromeActions;
  readonly reviewOutputs: readonly ReviewableOutput[];
  readonly isDecisionStep: (nodeId: string) => boolean;
  readonly isReviewable: (nodeId: string, port: string) => boolean;
  readonly canEditProject: boolean;
  readonly localAuthoringEnabled: boolean;
  readonly canStartRun: boolean;
  readonly running: boolean;
  readonly canSwitchGraph: boolean;
  readonly devTools: boolean;
  readonly canvasLabEnabled: boolean;
  readonly copyViewLink: (() => void) | null;
  readonly revealAndFit: (id: string) => void;
  readonly fitViewOptions: CanvasFitViewOptions;
  readonly fitCanvasView: (options: CanvasFitViewOptions) => void;
  readonly fileDialogs: ReturnType<typeof useFilesDialogs>;
  readonly openGisLayerDialog: GisLayerDialog["open"];
  readonly fileInputRef: React.RefObject<HTMLInputElement | null>;
  readonly fileDropAtRef: React.MutableRefObject<{
    x: number;
    y: number;
  } | null>;
  readonly collectSelectedArtifacts: () => void;
  readonly pickEngineFor: (nodeId: string, portName?: string) => void;
  readonly startRunFlow: () => void;
  readonly openAddKey: (engineNodeId: string) => void;
  readonly runWorkflow: (
    scope: "selected" | "all",
    nodeIds?: readonly string[],
  ) => void;
  readonly cancelCurrentRun: (runId: string) => void | Promise<unknown>;
  readonly setLabPanelOpen: (open: boolean) => void;
  readonly setLibraryOpen: (
    open: boolean,
    insertAt?: { x: number; y: number } | null,
  ) => void;
  readonly closeCanvasPopovers: (closeExternal?: boolean) => void;
  readonly setCleanupPanelOpen: (open: boolean) => void;
  readonly setHandTool: (open: boolean) => void;
  readonly closeFloating: () => void;
  readonly togglePanelView: (view: PanelView) => void;
  readonly togglePanel: () => void;
  readonly openGraphMenu: () => void;
  readonly openShortcuts: () => void;
  readonly toggleSettings: () => void;
  readonly saveDraftNow: () => void;
  readonly canManualSaveDraft: boolean;
}

export interface WorkbenchCommandHandlersResult {
  readonly commands: WorkbenchCommands;
  readonly holding: boolean;
  readonly onlyHeldCardId: string | null;
  readonly heldCardName: string | null;
}

/**
 * Wires all Workbench keyboard/dock/menu command handlers and derives the
 * live selection-action-bar summary (`holding`, `onlyHeldCardId`, `heldCardName`).
 */
export function useWorkbenchCommandHandlers(
  input: UseWorkbenchCommandHandlersInput,
): WorkbenchCommandHandlersResult {
  const {
    projectId,
    registry,
    nodes,
    actionableCards,
    selectAll,
    cardLayer,
    selectedNodeIds,
    selectedEdgeIdSet,
    cellScene,
    cellCanvasHandle,
    canvasReady,
    canvasSelection,
    canvas,
    selection,
    runFlow,
    callTrail,
    stageOpen,
    reviewEditing,
    stageActions,
    reviewOutputs,
    isDecisionStep,
    isReviewable,
    canEditProject,
    localAuthoringEnabled,
    canStartRun,
    running,
    canSwitchGraph,
    devTools,
    canvasLabEnabled,
    copyViewLink,
    fitViewOptions,
    fitCanvasView,
    fileDialogs,
    openGisLayerDialog,
    fileInputRef,
    fileDropAtRef,
    collectSelectedArtifacts,
    pickEngineFor,
    startRunFlow,
    openAddKey,
    runWorkflow,
    cancelCurrentRun,
    setLabPanelOpen,
    setLibraryOpen,
    closeCanvasPopovers,
    setCleanupPanelOpen,
    setHandTool,
    closeFloating,
    togglePanelView,
    togglePanel,
    openGraphMenu,
    openShortcuts,
    toggleSettings,
    saveDraftNow,
    canManualSaveDraft,
  } = input;

  const {
    selectedCall,
    selectedForegroundCount,
    selectedArtifactCards,
    collectedArtifactRefs,
    collectsIntoSequence,
    groupingDisabledReason,
    collectSpec,
    selectedCollectionSources,
    collectionDisabledReason,
    canCleanUpCanvas,
    canTidySelection,
  } = selection;

  const [onlySelectedCardId] = selectedNodeIds;
  const [onlySelectedPipeId] = selectedEdgeIdSet;
  const cardProps = canvas.canvasProps;

  const heldOnly =
    selectedNodeIds.length === 1 ? onlySelectedCardId : undefined;
  const area =
    heldOnly && !selectedEdgeIdSet.size
      ? input.areaEdits?.get(heldOnly)
      : undefined;
  const editArea = area
    ? { label: area.label, run: () => area.open() }
    : undefined;
  const heldComposeMapId =
    heldOnly &&
    !selectedEdgeIdSet.size &&
    nodes.some(
      (node) =>
        node.id === heldOnly &&
        node.data.spec.operator_id === GIS_COMPOSE_MAP_OPERATOR_ID,
    )
      ? heldOnly
      : null;
  const canAddGisLayer = Boolean(
    registry?.nodes.some(
      (spec) =>
        spec.operator_id === GIS_VECTOR_LAYER_OPERATOR_ID &&
        spec.operator_version === 1,
    ),
  );
  const heldEngineMissingKey = (() => {
    if (!heldOnly) return null;
    const own = runFlow.keys[heldOnly];
    if (own && own.kind === "missing") return heldOnly;
    return (
      runFlow
        .enginesOf(heldOnly)
        .find((engine) => runFlow.keys[engine.id]?.kind === "missing")?.id ??
      null
    );
  })();

  const selectionReviewTarget = resolveSelectionReviewTarget({
    selectedNodeIds,
    isDecisionStep,
    reviewOutputs,
    cardEdges: cardLayer.edges,
    isReviewable,
  });

  const commandHandlers: CommandHandlers = {
    "mode.review": () =>
      stageOpen ? stageActions.leaveReview() : stageActions.openStageDefault(),
    "canvas.review": () => {
      if (!selectionReviewTarget) return;
      if (selectionReviewTarget.kind === "decision-queue") {
        stageActions.openDecisionQueue(selectionReviewTarget.nodeId);
        return;
      }
      stageActions.openReviewAt(
        selectionReviewTarget.nodeId,
        selectionReviewTarget.port,
      );
    },
    "canvas.addStep": ({ at }) => {
      setLabPanelOpen(false);
      setLibraryOpen(true, at ?? null);
    },
    "canvas.addNextStep": () => {
      // With one card held the picker's step lands one cell to its right.
      setLabPanelOpen(false);
      setLibraryOpen(true, null);
    },
    "canvas.addFiles": ({ at }) => {
      closeFloating();
      fileDropAtRef.current = at ?? null;
      fileInputRef.current?.click();
    },
    "canvas.addGisLayer": ({ at }) => {
      closeFloating();
      openGisLayerDialog({ at: at ?? null, composeNodeId: heldComposeMapId });
    },
    "files.useInStep": () => {
      const card = cardLayer.nodes.find(
        (candidate) => candidate.id === onlySelectedCardId,
      );
      if (!card) return;
      fileDialogs.openUseInStep({
        refs: cardArtifactRefs(card.data.artifactRef),
        sourceCardId: card.id,
      });
    },
    "canvas.comment": () => {
      if (!cellScene) return;
      const at = planCommentPlacement(cellScene.graph.cards, selectedNodeIds);
      if (!at) return;
      const id = canvas.addAnnotation("text", at);
      if (id) input.revealAndFit(id);
    },
    "canvas.addNote": ({ at }) => canvas.addAnnotation("text", at),
    "canvas.addSection": ({ at }) => canvas.addAnnotation("section", at),
    "canvas.writeValue": ({ at }) => {
      closeFloating();
      canvas.artifactEditor.openCreate(at);
    },
    "canvas.tidyUp": () =>
      canvas.cleanup.run(selectedForegroundCount > 1 ? "selected" : "all"),
    "canvas.selectAll": selectAll,
    "canvas.selectTool": () => setHandTool(false),
    "canvas.handTool": () => setHandTool(true),
    "canvas.fit": () => fitCanvasView(fitViewOptions),
    "canvas.zoomIn": () => cellCanvasHandle?.zoomIn(),
    "canvas.zoomOut": () => cellCanvasHandle?.zoomOut(),
    "canvas.zoomReset": () => cellCanvasHandle?.resetZoom(),
    "canvas.show": () =>
      fitCanvasView({
        nodes: selectedNodeIds.map((id) => ({ id })),
        padding: 0.3,
        maxZoom: 1.2,
        glide: true,
      }),
    "project.copyLink": () => copyViewLink?.(),
    "panel.files": () => togglePanelView("files"),
    "panel.nodes": () => togglePanelView("nodes"),
    "panel.steps": () => togglePanelView("steps"),
    "panel.runs": () => togglePanelView("runs"),
    "panel.toggle": () => {
      closeFloating();
      togglePanel();
    },
    "dev.layoutSettings": () => {
      closeFloating();
      closeCanvasPopovers(false);
      setCleanupPanelOpen(true);
    },
    "dev.canvasLab": () => setLabPanelOpen(true),
    "run.selected": () => void runWorkflow("selected"),
    "run.outOfDate": startRunFlow,
    "run.stop": () => {
      const { runId } = runFlow.activity;
      if (runId) void cancelCurrentRun(runId);
    },
    "run.retryFailed": () => {
      if (runFlow.model.retryFailed.length > 0) {
        runWorkflow("selected", runFlow.model.retryFailed);
      }
    },
    "step.addKey": () => {
      if (heldEngineMissingKey) openAddKey(heldEngineMissingKey);
    },
    "step.editArea": () => editArea?.run(),
    "canvas.openLarge": () =>
      stageActions.openInStage(selectedNodeIds.slice(0, 2)),
    "canvas.connect": () => {
      if (onlySelectedCardId)
        cellCanvasHandle?.openPortChooser(onlySelectedCardId);
    },
    "step.pickEngine": () => {
      if (onlySelectedCardId) pickEngineFor(onlySelectedCardId);
    },
    "step.copySettings": selection.copySettings,
    "step.pasteSettings": selection.pasteSettings,
    "canvas.group": collectSelectedArtifacts,
    "canvas.ungroup": () => {
      if (onlySelectedCardId)
        cardProps?.onUngroupArtifactCard?.(onlySelectedCardId);
    },
    "output.download": () => {
      if (!onlySelectedCardId) return;
      const surface = cellScene?.surfaceById[onlySelectedCardId];
      const [format] =
        surface?.kind === "artifact" ? (surface.downloadFormats ?? []) : [];
      cardProps?.onArtifactDownload?.(
        onlySelectedCardId,
        format?.format ?? null,
      );
    },
    "output.saveToLibrary": () => {
      if (onlySelectedCardId)
        cardProps?.onArtifactSaveToLibrary?.(onlySelectedCardId);
    },
    "canvas.duplicate": canvas.duplicateSelectedNodes,
    "canvas.editConnection": () => {
      if (onlySelectedPipeId)
        cardProps?.onSelectEdgeAttachment?.(onlySelectedPipeId);
    },
    "canvas.removeConnection": () => {
      if (onlySelectedPipeId) canvas.removeWithUndo([], [onlySelectedPipeId]);
    },
    "canvas.delete": canvas.deleteSelection,
    "canvas.clearSelection": () => canvasSelection.selectOnly({}),
    "graph.openCall": () => {
      if (selectedCall) {
        stageActions.requestLeave({
          kind: "openCall",
          nodeId: selectedCall.nodeId,
          calleeGraphId: selectedCall.calleeGraphId,
        });
      }
    },
    "graph.back": () => stageActions.requestLeave({ kind: "backFromCall" }),
    "graph.switch": openGraphMenu,
    "project.save": saveDraftNow,
    "app.help.shortcuts": openShortcuts,
    "app.settings": toggleSettings,
  };

  const isEngine = React.useCallback(
    (cardId: string) => {
      const node = nodes.find((candidate) => candidate.id === cardId);
      return node ? isServiceProviderNode(node.data.spec) : false;
    },
    [nodes],
  );

  const commands = useWorkbenchCommands({
    keyboard: input.keyboard,
    isMarqueeActive: cellCanvasHandle?.isMarqueeActive,
    context: {
      editArea,
      cardCount: actionableCards.length,
      authoring: localAuthoringEnabled,
      registryReady: Boolean(registry),
      canvasReady,
      running,
      runSelectedDisabled: selection.runSelectedDisabled,
      run: {
        canStart: canStartRun,
        graphLabel: runFlow.model.graphLabel,
        outOfDate: runFlow.model.kind === "run" && runFlow.model.enabled,
        ownRunActive:
          runFlow.activity.runId !== null && runFlow.activity.enabled,
        reasonKey: runFlow.model.reasonKey,
        selectedNeedsKey: heldEngineMissingKey !== null,
        retryFailed: runFlow.model.retryFailed.length > 0,
      },
      group: collectMenuEntry({
        collectSpec,
        collectionSourceCount: selectedCollectionSources.length,
        collectionDisabledReason,
        collectsIntoSequence,
        sequenceValuesKnown: Boolean(collectedArtifactRefs),
        sequenceArtifactCount: selectedArtifactCards.length,
        groupingDisabledReason,
        localAuthoringEnabled,
      }),
      canTidySelection,
      canCleanUpCanvas,
      settings: selection.settingsMenu,
      canEditProject,
      selectedIsCall: selectedCall !== null,
      selectedIsComposeMap: heldComposeMapId !== null,
      canAddGisLayer,
      callerName: callTrail.at(-1)?.name ?? null,
      canSwitchGraph,
      devTools,
      canvasLab: canvasLabEnabled,
      projectSaved: projectId !== null,
      canCopyLink: Boolean(copyViewLink),
      canManualSaveDraft,
      review: {
        open: stageOpen,
        selection: selectionReviewTarget !== null,
        editing: reviewEditing,
      },
    },
    selectedCardIds: selectedNodeIds,
    selectedPipeCount: selectedEdgeIdSet.size,
    cards: actionableCards,
    surfaceById: cellScene?.surfaceById ?? NO_SURFACES,
    isEngine,
    handlers: commandHandlers,
  });

  const holding =
    commands.layout.primary.length > 0 || commands.layout.more.length > 0;
  const onlyHeldCardId =
    selectedNodeIds.length === 1 ? (onlySelectedCardId ?? null) : null;
  const heldCardName = onlyHeldCardId
    ? (actionableCards.find((card) => card.id === onlyHeldCardId)?.title ??
      null)
    : null;

  return {
    commands,
    holding,
    onlyHeldCardId,
    heldCardName,
  };
}
