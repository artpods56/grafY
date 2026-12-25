"use client";

import * as React from "react";
import type { Toast } from "@base-ui/react/toast";

import { graphDeleteRefusal } from "../../authoring/project-graphs";
import { createUuid } from "@/features/workbench/authoring/uuid";
import { t } from "@/lib/i18n";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import { duplicateArtifactCards } from "../../artifacts/card-edits";
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import {
  applyGraphCommandNormalized,
  type AuthoredGraphDocument,
  type GraphCommand,
} from "../../authoring/graph-document";
import { graphMemberIds } from "../../authoring/graph-frames";
import type { WorkflowNode } from "../../authoring/types";
import {
  withoutPresentationSelection,
  type CanvasSelectionCommands,
} from "../../authoring/workbench-canvas-selection";
import type { CellSelectionSnapshot } from "../../cell-canvas/cell-contracts";
import {
  mayPlaceOnInitiatingCanvas,
  type CanvasPlacementTarget,
} from "../initiatingGraphPlacement";
import { partitionCellRemovals } from "../workbench-cell-canvas";
import {
  deleteNoticeFor,
  snapshotDelete,
  undoBatch,
  type DeleteSnapshot,
} from "../commands/delete-undo";
import type { CanvasScene } from "./useCanvasScene";

type ToastManager = ReturnType<typeof Toast.createToastManager>;

/** Everything the deletion owner needs from its host. */
export interface UseCanvasDeletionInput {
  readonly canvasTargetRef: React.RefObject<CanvasPlacementTarget | null>;
  readonly authoredDocument: AuthoredGraphDocument;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly nodes: readonly WorkflowNode[];
  readonly nodesRef: React.RefObject<WorkflowNode[]>;
  /** The artifact-card layer, its live ref. */
  readonly cardLayer: ArtifactCardCanvasState;
  readonly cardLayerRef: React.RefObject<ArtifactCardCanvasState>;
  readonly artifactOriginCanvasEdges: CanvasScene["artifactOriginCanvasEdges"];
  readonly canvasSelection: CanvasSelectionCommands;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly commitCardLayer: (
    updater: (current: ArtifactCardCanvasState) => ArtifactCardCanvasState,
  ) => boolean;
  readonly updateArtifactCardActivity: (nodeId: string, activity: null) => void;
  readonly pruneInspectedPipes: (pipeIds: readonly string[]) => void;
  readonly localAuthoringEnabled: boolean;
  readonly localAuthoringEnabledRef: React.RefObject<boolean>;
  readonly canvasReady: boolean;
  readonly selectedNodeIds: readonly string[];
  readonly selectedEdgeIdSet: ReadonlySet<string>;
  readonly selectionScope: CellSelectionSnapshot;
  readonly running?: boolean;
  readonly setPendingConnectionRoute: React.Dispatch<
    React.SetStateAction<PendingConnectionRoute | null>
  >;
  readonly setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  readonly toastManager: ToastManager;
}

/** Duplicating, removing and undoing what a person holds on the canvas. */
export interface CanvasDeletion {
  readonly duplicateSelectedNodes: () => void;
  readonly removeCellElements: (
    cardIds: readonly string[],
    pipeIds: readonly string[],
  ) => unknown;
  readonly removeWithUndo: (
    cardIds: readonly string[],
    pipeIds: readonly string[],
  ) => void;
  /** Take a Graph off the canvas with everything inside it. */
  readonly deleteGraph: (graphId: string) => void;
  readonly deleteSelectedNodes: () => void;
  readonly deleteSelection: () => void;
  readonly deleteUndo: {
    readonly notices: readonly {
      readonly key: string;
      readonly lead: string;
    }[];
    readonly undo: (key: string) => void;
    readonly dismiss: (key: string) => void;
  };
}

/**
 * The canvas's deletions: duplicate, the removal split, and delete with its
 * one-batch-per-task Undo notice.
 */
export function useCanvasDeletion({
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
  updateArtifactCardActivity,
  pruneInspectedPipes,
  localAuthoringEnabled,
  localAuthoringEnabledRef,
  canvasReady,
  selectedNodeIds,
  selectedEdgeIdSet,
  selectionScope,
  setPendingConnectionRoute,
  setRunError,
  toastManager,
}: UseCanvasDeletionInput): CanvasDeletion {
  const duplicateSelectedNodes = React.useCallback(() => {
    if (!localAuthoringEnabled) return;
    const selectedNodes = nodes.filter((node) => node.selected);
    const selectedCards = cardLayer.nodes.filter((node) => node.selected);
    if (!selectedNodes.length && !selectedCards.length) return;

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
    const duplicatedCardIds = new Map(
      selectedCards.map((node) => [node.id, `card-${createUuid()}`]),
    );
    if (selectedCards.length) {
      commitCardLayer((current) =>
        duplicateArtifactCards(
          withoutPresentationSelection(current),
          duplicatedCardIds,
          duplicatedNodeIds,
        ),
      );
    }
    // The copies are what a person holds after duplicating, in whichever layer
    // they were copied from.
    canvasSelection.selectOnly({
      nodeIds: duplicatedNodes.map((node) => node.id),
      cardIds: [...duplicatedCardIds.values()],
    });
    setPendingConnectionRoute(null);
    setRunError(null);
  }, [
    applyAuthoringCommands,
    cardLayer.nodes,
    authoredDocument,
    canvasSelection,
    commitCardLayer,
    localAuthoringEnabled,
    nodes,
    setPendingConnectionRoute,
    setRunError,
  ]);

  /**
   * One batch takes everything away, keeps what a cut preview showed and drops
   * the values removed cards passed on, so no card paints empty in between.
   * Answers the document it left, or null when the batch was refused.
   */
  const removeCellElements = React.useCallback(
    (
      cardIds: readonly string[],
      pipeIds: readonly string[],
      then: readonly GraphCommand[] = [],
    ): AuthoredGraphDocument | null => {
      if (!localAuthoringEnabled) return null;
      const before = authoredDocumentRef.current;
      const removals = partitionCellRemovals(
        cardIds,
        pipeIds,
        before,
        cardLayerRef.current,
        artifactOriginCanvasEdges,
        nodesRef.current,
      );
      const commands = [...removals.graphCommands, ...then];
      let after: AuthoredGraphDocument;
      try {
        after = commands.reduce(applyGraphCommandNormalized, before);
      } catch (error) {
        // A Graph that something still calls keeps its frame, and says why.
        setRunError(error instanceof Error ? error.message : String(error));
        return null;
      }
      pruneInspectedPipes(pipeIds);
      if (commands.length) applyAuthoringCommands(commands);
      for (const id of removals.removedCardIds)
        updateArtifactCardActivity(id, null);
      return after;
    },
    [
      applyAuthoringCommands,
      artifactOriginCanvasEdges,
      cardLayerRef,
      localAuthoringEnabled,
      authoredDocumentRef,
      nodesRef,
      pruneInspectedPipes,
      setRunError,
      updateArtifactCardActivity,
    ],
  );

  // --- Delete with Undo ------------------------------------------------------
  //
  // Every delete a person makes (Delete in the dock, the selection and the
  // menu, and the canvas's own ⌫) goes through `removeWithUndo`. The canvas's ⌫
  // reports pipes and cards in two calls, so the removals of one task are
  // gathered and applied once, on a microtask, as one batch with one snapshot.
  const [deleteNotices, setDeleteNotices] = React.useState<
    {
      key: string;
      lead: string;
      snapshot: DeleteSnapshot;
      target: CanvasPlacementTarget;
    }[]
  >([]);
  const deleteWithNotice = React.useCallback(
    (
      cardIds: readonly string[],
      pipeIds: readonly string[],
      then?: readonly GraphCommand[],
    ) => {
      const target = canvasTargetRef.current;
      const before = authoredDocumentRef.current;
      const after = removeCellElements(cardIds, pipeIds, then);
      const snapshot = after && snapshotDelete(before, after);
      if (!snapshot || !target) return;
      const notice = deleteNoticeFor(snapshot, cardIds);
      const entry = {
        key: createUuid(),
        lead: t(notice.kind, { count: notice.count }),
        snapshot,
        target,
      };
      setDeleteNotices((current) => [...current, entry]);
    },
    [authoredDocumentRef, canvasTargetRef, removeCellElements],
  );
  const pendingDeleteRef = React.useRef<{
    cards: Set<string>;
    pipes: Set<string>;
  } | null>(null);
  const flushDelete = React.useCallback(() => {
    const pending = pendingDeleteRef.current;
    pendingDeleteRef.current = null;
    if (!pending || !localAuthoringEnabled) return;
    const cardIds = [...pending.cards].filter((id) =>
      selectionScope.cardIds.has(id),
    );
    const pipeIds = [...pending.pipes].filter((id) =>
      selectionScope.pipeIds.has(id),
    );
    if (!cardIds.length && !pipeIds.length) return;
    deleteWithNotice(cardIds, pipeIds);
  }, [deleteWithNotice, localAuthoringEnabled, selectionScope]);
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
  const dismissDeleteNotice = React.useCallback((key: string) => {
    setDeleteNotices((current) =>
      current.filter((notice) => notice.key !== key),
    );
  }, []);
  const undoDelete = React.useCallback(
    (key: string) => {
      const notice = deleteNotices.find((entry) => entry.key === key);
      if (!notice) return;
      dismissDeleteNotice(key);
      const canRestore = mayPlaceOnInitiatingCanvas({
        initiating: notice.target,
        active: canvasTargetRef.current,
        authoringEnabled: localAuthoringEnabledRef.current,
      });
      const batch = canRestore
        ? undoBatch(notice.snapshot, authoredDocumentRef.current)
        : null;
      if (!batch) {
        toastManager.add({ title: t("notice.undoFailed"), type: "error" });
        return;
      }
      if (batch.commands.length) applyAuthoringCommands(batch.commands);
      canvasSelection.selectOnly(batch.restored);
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      canvasSelection,
      canvasTargetRef,
      deleteNotices,
      dismissDeleteNotice,
      localAuthoringEnabledRef,
      toastManager,
    ],
  );

  /** The frame with everything in it, unless a call elsewhere still needs it. */
  const deleteGraph = React.useCallback(
    (graphId: string) => {
      const document = authoredDocumentRef.current;
      const refusal = graphDeleteRefusal(document, graphId);
      setRunError(refusal);
      if (refusal) return;
      const members = graphMemberIds(document, graphId);
      deleteWithNotice(
        members,
        [],
        [{ kind: "remove_graph", graph_id: graphId }],
      );
    },
    [authoredDocumentRef, deleteWithNotice, setRunError],
  );

  const deleteSelectedNodes = React.useCallback(() => {
    if (!canvasReady || !localAuthoringEnabled || !selectedNodeIds.length)
      return;
    setPendingConnectionRoute(null);
    setRunError(null);
    removeWithUndo(selectedNodeIds, []);
  }, [
    canvasReady,
    localAuthoringEnabled,
    removeWithUndo,
    selectedNodeIds,
    setPendingConnectionRoute,
    setRunError,
  ]);

  // The dock's Delete takes the pipes too: on a phone a selected pipe has no
  // Delete key, and its pill's remove control is a 16px target.
  const deleteSelection = React.useCallback(() => {
    if (!canvasReady || !localAuthoringEnabled) return;
    if (!selectedNodeIds.length && !selectedEdgeIdSet.size) return;
    setPendingConnectionRoute(null);
    setRunError(null);
    removeWithUndo(selectedNodeIds, [...selectedEdgeIdSet]);
  }, [
    canvasReady,
    localAuthoringEnabled,
    removeWithUndo,
    selectedEdgeIdSet,
    selectedNodeIds,
    setPendingConnectionRoute,
    setRunError,
  ]);

  return {
    duplicateSelectedNodes,
    removeCellElements,
    removeWithUndo,
    deleteGraph,
    deleteSelectedNodes,
    deleteSelection,
    deleteUndo: {
      notices: deleteNotices.map(({ key, lead }) => ({ key, lead })),
      undo: undoDelete,
      dismiss: dismissDeleteNotice,
    },
  };
}
