"use client";

import * as React from "react";
import type { Toast } from "@base-ui/react/toast";

import { createUuid } from "@/features/workbench/authoring/uuid";
import { t } from "@/lib/i18n";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import {
  duplicateArtifactCards,
  withCardArtifactRefs,
} from "../../artifacts/card-edits";
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import { isLegacyGraphBoundary } from "../../authoring/project-graphs";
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
  headAfterDelete,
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
  readonly removeArtifactCard: (nodeId: string) => void;
  readonly removeAnnotation: (nodeId: string) => void;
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
  ) => void;
  readonly removeWithUndo: (
    cardIds: readonly string[],
    pipeIds: readonly string[],
  ) => void;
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
  removeArtifactCard,
  removeAnnotation,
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
    if (
      selectedNodes.some((node) =>
        isLegacyGraphBoundary(node.data.spec.operator_id),
      )
    ) {
      return;
    }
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
      artifactCardIds: [...duplicatedCardIds.values()],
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

  const removeCellElements = React.useCallback(
    (cardIds: readonly string[], pipeIds: readonly string[]) => {
      if (!localAuthoringEnabled) return;
      pruneInspectedPipes(pipeIds);
      const removals = partitionCellRemovals(
        cardIds,
        pipeIds,
        authoredDocumentRef.current,
        cardLayer,
        artifactOriginCanvasEdges,
        nodesRef.current,
      );
      applyAuthoringCommands(removals.graphCommands);
      // A preview left with nothing to show leaves exactly as a selected card
      // does: it takes the constants it fed, its bindings and its activity
      // along with it.
      for (const id of removals.removedCardIds) removeArtifactCard(id);
      for (const id of removals.removedAnnotationIds) removeAnnotation(id);
      if (removals.frozenCards.length || removals.removedCardEdgeIds.length) {
        // Freezing the shown output onto a card and cutting its feed are one
        // edit. Committed separately, the card paints empty for a frame.
        const frozen = removals.frozenCards.map(({ id, artifactRef }) => ({
          nodeId: id,
          artifactRef,
        }));
        const removed = new Set(removals.removedCardEdgeIds);
        commitCardLayer((current) => {
          const unfrozen = withCardArtifactRefs(current, frozen);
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
      cardLayer,
      commitCardLayer,
      localAuthoringEnabled,
      authoredDocumentRef,
      nodesRef,
      pruneInspectedPipes,
      removeAnnotation,
      removeArtifactCard,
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
  const pendingDeleteRef = React.useRef<{
    cards: Set<string>;
    pipes: Set<string>;
  } | null>(null);
  const flushDelete = React.useCallback(() => {
    const pending = pendingDeleteRef.current;
    pendingDeleteRef.current = null;
    if (!pending || !localAuthoringEnabled) return;
    const target = canvasTargetRef.current;
    const cardIds = [...pending.cards].filter((id) =>
      selectionScope.cardIds.has(id),
    );
    const pipeIds = [...pending.pipes].filter((id) =>
      selectionScope.pipeIds.has(id),
    );
    if (!cardIds.length && !pipeIds.length) return;
    const before = {
      document: authoredDocumentRef.current,
      presentation: cardLayerRef.current,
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
    if (!snapshot || !target) return;
    const notice = deleteNoticeFor(snapshot, cardIds);
    const entry = {
      key: createUuid(),
      lead: t(notice.kind, { count: notice.count }),
      snapshot,
      target,
    };
    setDeleteNotices((current) => [...current, entry]);
  }, [
    artifactOriginCanvasEdges,
    cardLayerRef,
    authoredDocumentRef,
    canvasTargetRef,
    localAuthoringEnabled,
    nodesRef,
    removeCellElements,
    selectionScope,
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
        ? undoBatch(notice.snapshot, {
            document: authoredDocumentRef.current,
            presentation: cardLayerRef.current,
          })
        : null;
      if (!batch) {
        toastManager.add({ title: t("notice.undoFailed"), type: "error" });
        return;
      }
      if (batch.commands.length) applyAuthoringCommands(batch.commands);
      const restoredPresentation = batch.presentation;
      if (restoredPresentation) commitCardLayer(() => restoredPresentation);
      canvasSelection.selectOnly(batch.restored);
    },
    [
      applyAuthoringCommands,
      cardLayerRef,
      authoredDocumentRef,
      canvasSelection,
      canvasTargetRef,
      commitCardLayer,
      deleteNotices,
      dismissDeleteNotice,
      localAuthoringEnabledRef,
      toastManager,
    ],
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
    deleteSelectedNodes,
    deleteSelection,
    deleteUndo: {
      notices: deleteNotices.map(({ key, lead }) => ({ key, lead })),
      undo: undoDelete,
      dismiss: dismissDeleteNotice,
    },
  };
}
