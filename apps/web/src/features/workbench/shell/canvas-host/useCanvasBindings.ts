"use client";

import * as React from "react";

import type { ArtifactRef } from "@/lib/api";

import { ARTIFACT_CARD_OUTPUT_HANDLE } from "../../artifacts/artifact-connections";
import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import { COLLECTION_PORT } from "../../authoring/collection";
import { configPortSectionKey } from "../../authoring/config-input-ports";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import {
  workflowNodeIsSupported,
  type XYPosition,
} from "../../authoring/types";
import type { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import type { useNodeCommands } from "../../authoring/workbench-node-commands";
import type {
  CellCanvasHandle,
  CellCanvasProps,
} from "../../cell-canvas/CellCanvas";
import type { ContextualDiscoverySession } from "../../cell-canvas/ContextualNodeDiscovery";
import {
  canAssignToGraph,
  graphCommandsFromCellMovesForDocument,
  graphCommandsFromCellResizeForDocument,
} from "../../cell-canvas/cell-document-adapter";
import { graphCommandsFromConfigUnbind } from "../../cell-canvas/cell-operator-adapter";
import type { useWorkbenchSyncReducer } from "../../collaboration/useWorkbenchSyncReducer";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { useWorkbenchRunReducer } from "../../execution/useWorkbenchRunReducer";
import type { useServiceEnginePrompt } from "../use-service-engine-prompt";
import type { useArtifactCardCommands } from "../workbench-artifact-cards";
import type { useCardLayerCommands } from "../workbench-card-layer";
import {
  cellConnectionToWorkbenchConnection,
  partitionCellSelection,
  resolveCellPortEndpoint,
} from "../workbench-cell-canvas";
import { plugIdOnPort } from "./canvas-controller-model";
import { isOnCanvasPane } from "./canvas-dom-contract";
import type { useCardCommands } from "./card-commands";
import { fitObstacles } from "./fit-obstacles";
import type { PresenceAwareCellCanvasProps } from "./PresenceAwareCellCanvas";
import type { CanvasConnections } from "./useCanvasConnections";
import type { CanvasDiscovery } from "./useCanvasDiscovery";
import type { CanvasScene } from "./useCanvasScene";

type SyncState = ReturnType<typeof useWorkbenchSyncReducer>;
type RunState = ReturnType<typeof useWorkbenchRunReducer>;
type CardLayerCommands = ReturnType<typeof useCardLayerCommands>;
type CardCommands = ReturnType<typeof useArtifactCardCommands>;
type EnginePrompt = ReturnType<typeof useServiceEnginePrompt>;
type NodeCommands = ReturnType<typeof useNodeCommands>;
type CanvasSelection = ReturnType<typeof useCanvasSelection>;
type CardVerbs = ReturnType<typeof useCardCommands>;

/** The canvas's props, less what the host itself passes. */
export type CanvasHostCanvasProps = Omit<
  PresenceAwareCellCanvasProps,
  "children"
>;

export interface UseCanvasBindingsInput {
  readonly projectId: string | null;
  readonly projectRoom: SyncState["projectRoom"];
  readonly cellScene: CanvasScene["cellScene"];
  readonly onCellArtifactImageLoad: CanvasScene["onCellArtifactImageLoad"];
  readonly look: NonNullable<CellCanvasProps["look"]>;
  readonly routing: CellCanvasProps["routing"];
  readonly localAuthoringEnabled: boolean;
  readonly localAuthoringEnabledRef: React.RefObject<boolean>;
  readonly canEditProject: boolean;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly nodes: readonly WorkflowNode[];
  readonly cardLayer: ArtifactCardCanvasState;
  readonly selectedNodeIds: readonly string[];
  readonly selectedEdgeIdSet: ReadonlySet<string>;
  readonly inspectedPipeId: string | null;
  readonly activeContextualDiscovery: ContextualDiscoverySession | null;
  readonly activeServicePort: CanvasDiscovery["activeServicePort"];
  readonly setCellCanvasHandle: (handle: CellCanvasHandle | null) => void;
  readonly onOpenInStage?: (ids: readonly string[]) => void;
  readonly onDragCardsProgress: SyncState["onDragCardsProgress"];
  readonly onGestureActiveChange?: (active: boolean) => void;
  readonly onSpreadGestureActiveChange?: (active: boolean) => void;
  readonly openNodeSwap: (nodeId: string) => void;
  readonly updateConfig: (nodeId: string, name: string, value: unknown) => void;
  readonly listCellFieldOptions: NonNullable<
    CellCanvasProps["onOperatorListFieldOptions"]
  >;
  readonly setConfigSection: (
    cardId: string,
    sectionKey: string,
    open: boolean,
  ) => void;
  readonly addNodeInputPlug: NodeCommands["addNodeInputPlug"];
  readonly removeNodeInputPlug: NodeCommands["removeNodeInputPlug"];
  readonly reorderNodeInputPlug: NodeCommands["reorderNodeInputPlug"];
  readonly toggleAppendix: (cardId: string) => void;
  readonly onOutputPortClick: NonNullable<CellCanvasProps["onOutputPortClick"]>;
  readonly onPlaceOutputPort: NonNullable<CellCanvasProps["onPlaceOutputPort"]>;
  readonly updateNoteColor: CardLayerCommands["updateNoteColor"];
  readonly updateNoteText: CardLayerCommands["updateNoteText"];
  readonly updateArtifactCardTitle: CardLayerCommands["updateArtifactCardTitle"];
  readonly canMergeArtifactCards: CardCommands["canMergeArtifactCards"];
  readonly mergeArtifactCards: CardCommands["mergeArtifactCards"];
  readonly reorderArtifactCardItem: CardCommands["reorderArtifactCardItem"];
  readonly mergeArtifactCardRun: CardCommands["mergeArtifactCardRun"];
  readonly insertArtifactCardIntoSequence: CardCommands["insertArtifactCardIntoSequence"];
  readonly extractArtifactCardItem: CardCommands["extractArtifactCardItem"];
  readonly removeArtifactCardItem: CardCommands["removeArtifactCardItem"];
  readonly ungroupArtifacts: CardCommands["ungroupArtifacts"];
  readonly cardVerbs: CardVerbs;
  readonly onConvertToSchemaBuilderOpen: NonNullable<
    CellCanvasProps["onConvertToSchemaBuilder"]
  >;
  readonly inlineEditingCardId: string | null;
  readonly setInlineEditingCardId: React.Dispatch<
    React.SetStateAction<string | null>
  >;
  readonly handleInlineArtifactSaved: (
    cardId: string,
    nextRef: ArtifactRef,
  ) => void;
  readonly canvasCenter: (fallback: XYPosition) => XYPosition;
  readonly removeWithUndo: (
    cardIds: readonly string[],
    pipeIds: readonly string[],
  ) => void;
  readonly runWorkflow: RunState["runWorkflow"];
  readonly isValidConnection: CanvasConnections["isValidConnection"];
  readonly onConnect: CanvasConnections["onConnect"];
  readonly canvasSelection: CanvasSelection;
  readonly closeGridPanel: () => void;
  readonly closeContextualDiscovery: () => void;
  readonly closeCanvasPopovers: (closeExternal?: boolean) => void;
  readonly closeInspectedPipe: () => void;
  readonly toggleInspectedPipe: (
    projectId: string | null,
    pipeId: string,
    anchor: XYPosition,
  ) => void;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly pickEngine: EnginePrompt["pickEngine"];
  readonly closePrompt: EnginePrompt["closePrompt"];
  readonly handleConnectionDrop: CanvasDiscovery["handleConnectionDrop"];
  readonly handleArtifactCardConnectionDrop: CanvasDiscovery["handleArtifactCardConnectionDrop"];
}

/**
 * Stabilizes the callbacks passed to `PresenceAwareCellCanvas` through one
 * live ref and memoizes `canvasProps` so `React.memo`'d cards only rerender
 * when drawn canvas data actually moves.
 */
export function useCanvasBindings({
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
  onGestureActiveChange,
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
  extractArtifactCardItem,
  removeArtifactCardItem,
  ungroupArtifacts,
  cardVerbs,
  onConvertToSchemaBuilderOpen,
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
}: UseCanvasBindingsInput) {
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
    cardLayer,
    activeServicePort,
    projectId,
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
    removeNodeInputPlug,
    reorderNodeInputPlug,
    pickEngine,
    closePrompt,
    handleConnectionDrop,
    handleArtifactCardConnectionDrop,
    canEditProject,
  });
  React.useLayoutEffect(() => {
    canvasLiveRef.current = {
      nodes,
      cardLayer,
      activeServicePort,
      projectId,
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
      removeNodeInputPlug,
      reorderNodeInputPlug,
      pickEngine,
      closePrompt,
      handleConnectionDrop,
      handleArtifactCardConnectionDrop,
      canEditProject,
    };
  });

  // One batch: the frame of a Graph never arrives without what moved with it.
  const moveCellCards: NonNullable<CellCanvasProps["onMoveCards"]> =
    React.useCallback(
      (moves, membership) => {
        if (!localAuthoringEnabledRef.current) return;
        const commands = graphCommandsFromCellMovesForDocument(
          authoredDocumentRef.current,
          moves,
          membership,
        );
        if (commands.length)
          canvasLiveRef.current.applyAuthoringCommands(commands);
      },
      [authoredDocumentRef, localAuthoringEnabledRef],
    );
  const canAssignStable: NonNullable<CellCanvasProps["canAssignToGraph"]> =
    React.useCallback(
      (change) => canAssignToGraph(authoredDocumentRef.current, change),
      [authoredDocumentRef],
    );

  const resizeCellCard: NonNullable<CellCanvasProps["onResizeCard"]> =
    React.useCallback(
      (commit) => {
        if (!localAuthoringEnabledRef.current) return;
        const commands = graphCommandsFromCellResizeForDocument(
          authoredDocumentRef.current,
          commit,
        );
        if (commands.length)
          canvasLiveRef.current.applyAuthoringCommands(commands);
      },
      [authoredDocumentRef, localAuthoringEnabledRef],
    );

  const onCellConnectDropEmpty: NonNullable<
    CellCanvasProps["onConnectDropEmpty"]
  > = React.useCallback(
    (event) => {
      const live = canvasLiveRef.current;
      live.closeContextualDiscovery();
      live.closeInspectedPipe();
      if (!live.canEditProject || !localAuthoringEnabledRef.current) return;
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

  const onCanConnectStable = React.useCallback(
    (
      candidate: Parameters<NonNullable<CellCanvasProps["onCanConnect"]>>[0],
    ) => {
      const live = canvasLiveRef.current;
      const connection = cellConnectionToWorkbenchConnection(
        live.nodes,
        live.cardLayer.nodes,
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
        live.cardLayer.nodes,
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
        partitionCellSelection(selection, authoredDocumentRef.current),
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
      anchor?: Parameters<
        NonNullable<CellCanvasProps["onSelectEdgeAttachment"]>
      >[1],
    ) => {
      const live = canvasLiveRef.current;
      live.toggleInspectedPipe(
        live.projectId,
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
  const onOperatorReorderPlugStable = React.useCallback(
    (cardId: string, portName: string, plugId: string, toIndex: number) => {
      const node = authoredDocumentRef.current.nodes.find(
        (candidate) => candidate.id === cardId,
      );
      const exactMatch = node?.input_plugs.some(
        (plug) => plug.port === portName && plug.id === plugId,
      );
      return canvasLiveRef.current.reorderNodeInputPlug(
        cardId,
        portName,
        exactMatch ? plugId : plugIdOnPort(portName, plugId),
        toIndex,
      );
    },
    [authoredDocumentRef],
  );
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
            projectId,
            ...cellScene,
            look: cellLook,
            routing: cellRouting,
            editable: localAuthoringEnabled,
            selectedCardIds: cellSelectedCardIds,
            selectedPipeIds: selectedEdgeIdSet,
            inspectedPipeId,
            autoFitOnMount: false,
            getFitObstacles: fitObstacles,
            exposeDebugApi: process.env.NODE_ENV !== "production",
            onHandleReady: setCellCanvasHandle,
            onOpenInStage,
            onMoveCards: moveCellCards,
            canAssignToGraph: canAssignStable,
            onDragCardsProgress,
            onGestureActiveChange,
            onSpreadGestureActiveChange,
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
            onOperatorReorderPlug: onOperatorReorderPlugStable,
            onOperatorToggleAppendix: toggleAppendix,
            onOutputPortClick,
            onPlaceOutputPort: localAuthoringEnabled
              ? onPlaceOutputPort
              : undefined,
            activeServicePort,
            onPickServiceEngine: localAuthoringEnabled
              ? onPickServiceEngineStable
              : undefined,
            onAnnotationColorChange: updateNoteColor,
            onAnnotationTextChange: updateNoteText,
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
              ? onConvertToSchemaBuilderOpen
              : undefined,
            onArtifactRename: updateArtifactCardTitle,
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
      activeServicePort,
      addNodeInputPlug,
      canMergeArtifactCards,
      canAssignStable,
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
      inlineEditingCardId,
      insertArtifactCardIntoSequence,
      inspectedPipeId,
      listCellFieldOptions,
      localAuthoringEnabled,
      mergeArtifactCardRun,
      mergeArtifactCards,
      moveCellCards,
      onCanConnectStable,
      onCellArtifactImageLoad,
      onCellConnectDropEmpty,
      onCollectionRemoveMemberStable,
      onConnectStable,
      onConvertToSchemaBuilderOpen,
      onDragCardsProgress,
      onGestureActiveChange,
      onOpenInStage,
      onOperatorPromoteConfigFieldStable,
      onOperatorRemovePlugStable,
      onOperatorReorderPlugStable,
      onOperatorRunStable,
      onOperatorUnbindConfigFieldStable,
      onOutputPortClick,
      onPlaceOutputPort,
      onPaneClickStable,
      onPickServiceEngineStable,
      onRemoveCardsStable,
      onRemovePipesStable,
      onSelectEdgeAttachmentStable,
      onSelectionChangeStable,
      onSpreadGestureActiveChange,
      openNodeSwap,
      projectId,
      projectRoom.localSessionId,
      projectRoom.presenceStore,
      removeArtifactCardItem,
      reorderArtifactCardItem,
      resizeCellCard,
      selectedEdgeIdSet,
      setCellCanvasHandle,
      setConfigSection,
      setInlineEditingCardId,
      toggleAppendix,
      ungroupArtifacts,
      updateNoteColor,
      updateNoteText,
      updateArtifactCardTitle,
      updateConfig,
    ],
  );

  return {
    canvasProps,
    pickServiceEngine:
      cellScene && localAuthoringEnabled
        ? onPickServiceEngineStable
        : undefined,
    selectEdgeAttachment: cellScene ? onSelectEdgeAttachmentStable : undefined,
  };
}
