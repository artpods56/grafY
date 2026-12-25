import * as React from "react";
import { changeOriginCardReferences } from "../artifacts/origin-card-commands";

import { createUuid } from "@/features/workbench/authoring/uuid";

import type { ArtifactRef, NodeSpec } from "@/lib/api";

import {
  DEFAULT_ARTIFACT_CARD_WIDTH,
  DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
  DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
  DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
  DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
  artifactCardMediaHeight,
  artifactCardValue,
  canMergeIntoCard,
  cardArtifactRefs,
  isGeoMapArtifact,
  isTableArtifact,
  originBelongsToCard,
  type ArtifactCardValue,
} from "../artifacts/artifact-card";
import {
  CELL_SIZE,
  cellToWorldOrigin,
  type CellCoord,
} from "../cell-canvas/cell-model";
import {
  ARTIFACT_CARD_EDGE_TYPE,
  CARD_INPUT_HANDLE_ID,
  ARTIFACT_CARD_NODE_TYPE,
  type ArtifactCardCanvasState,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "../artifacts/card-presentation";
import type {
  ReplaceArtifactOptions,
  ReplaceArtifactResult,
} from "../artifacts/presentation/types";
import type { WorkflowEdge, WorkflowNode } from "../authoring/types";
import type {
  AuthoredGraphOrigin,
  GraphCommand,
} from "../authoring/graph-document";
import {
  collectArtifactCards,
  tidyArtifactCards,
  ungroupArtifactCard,
} from "../artifacts/artifact-grouping";
import {
  collectCardsCommands,
  collectionMembers,
  isCollectionNode,
  ungroupCollectionDisabledReason,
  ungroupedCollectionCards,
  type CollectionSource,
} from "../authoring/collection";
import { createWorkflowNodeData } from "../authoring/types";
import {
  withoutPresentationSelection,
  type CanvasSelectionCommands,
} from "../authoring/workbench-canvas-selection";

/**
 * What the card commands need to make and unmake collections. With the
 * collection operator available, "Collect" gathers Library cards and cards on a
 * node's output into one node instead of a card stack.
 */
export type CollectionCommandDeps = {
  spec: NodeSpec | null;
  /** Why the current selection cannot be collected, or null when it can. */
  disabledReason: string | null;
  sources: readonly CollectionSource[];
  nodes: readonly WorkflowNode[];
  edges: readonly WorkflowEdge[];
  /** Called with the new collection's id, so the caller can select it. */
  onCollected: (collectionId: string) => void;
};

export type ArtifactCardCommandDeps = {
  cardLayer: ArtifactCardCanvasState;
  /** Optional live ref for synchronous reads during async completion commits. */
  cardLayerRef?: React.RefObject<ArtifactCardCanvasState>;
  /** Identifies the open workspace/project/graph canvas so stale commits refuse. */
  canvasKey?: string;
  applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  /** Only `origins` is read: a card and the origin that fed it move together. */
  authoredDocumentRef: React.RefObject<{
    readonly origins: readonly AuthoredGraphOrigin[];
  }>;
  /** Answers whether the state landed, so a refusal leaves the selection where it was. */
  commitCardLayer: (
    updater: (current: ArtifactCardCanvasState) => ArtifactCardCanvasState,
  ) => boolean;
  groupingDisabledReason: string | null;
  localAuthoringEnabled: boolean;
  collection: CollectionCommandDeps;
  /**
   * The value a card passes on. A card that follows a producer has no stored
   * ref; this reads the output it is showing so Collect can snapshot it.
   */
  resolveCardValue?: (node: ArtifactCardNode) => ArtifactCardValue | null;
  /** Lets go of the nodes and edges so the cards just placed are the whole selection. */
  selection: Pick<CanvasSelectionCommands, "clearWorkflowSelection">;
};

/**
 * Cards present artifacts on the canvas without adding workflow nodes.
 *
 * A card is placed deselected-from-everything-else, it carries the artifact order it was
 * handed, and the origin that fed it is rewritten whenever the card is reordered, because
 * the card is the only place a person can see what was passed in.
 */
export function useArtifactCardCommands(deps: ArtifactCardCommandDeps) {
  const {
    applyAuthoringCommands,
    cardLayer,
    cardLayerRef: externalCardLayerRef,
    canvasKey,
    authoredDocumentRef,
    commitCardLayer,
    collection,
    groupingDisabledReason,
    localAuthoringEnabled,
    resolveCardValue,
    selection,
  } = deps;

  const localCardsRef = React.useRef(cardLayer);
  const localAuthoringEnabledRef = React.useRef(localAuthoringEnabled);
  const canvasKeyRef = React.useRef(canvasKey);
  React.useLayoutEffect(() => {
    localCardsRef.current = cardLayer;
    localAuthoringEnabledRef.current = localAuthoringEnabled;
    canvasKeyRef.current = canvasKey;
    // A pane save may finish after returning to this canvas, but never
    // after the Workbench that owns the command has closed.
    return () => {
      localAuthoringEnabledRef.current = false;
    };
  }, [cardLayer, canvasKey, localAuthoringEnabled]);

  const addArtifactCards = React.useCallback(
    (
      cards: readonly {
        value: ArtifactCardValue;
        position: { x: number; y: number };
        layout?: ArtifactCardNode["data"]["layout"];
        graphId?: string | null;
      }[],
    ) => {
      if (cards.length === 0) return [];
      // One commit, so a drop of several cards is one change to the canvas and
      // one presentation sync rather than a cascade the room replays.
      const added: ArtifactCardNode[] = cards.map(
        ({ value, position, layout, graphId = null }) => ({
          id: `card-${createUuid()}`,
          type: ARTIFACT_CARD_NODE_TYPE,
          graphId,
          position,
          selected: true,
          data: {
            // No width unless inherited from a parent sequence: the card takes
            // the one that suits its artifact.
            layout: layout ? { ...layout } : null,
            mode: null,
            artifactRef: value,
          },
        }),
      );
      const committed = commitCardLayer((current) => {
        const cleared = withoutPresentationSelection(current);
        return { ...cleared, nodes: [...cleared.nodes, ...added] };
      });
      // A held node is not held with the card: the drop is the end of the old
      // selection, or nothing changes when the commit was refused.
      if (!committed) return [];
      selection.clearWorkflowSelection();
      return added.map((card) => card.id);
    },
    [commitCardLayer, selection],
  );

  const addArtifactCard = React.useCallback(
    (
      value: ArtifactCardValue,
      position: { x: number; y: number },
      layout?: ArtifactCardNode["data"]["layout"],
      graphId: string | null = null,
    ) => {
      return (
        addArtifactCards([{ value, position, layout, graphId }])[0] ?? null
      );
    },
    [addArtifactCards],
  );

  const collectSelectedArtifacts = React.useCallback(() => {
    if (!localAuthoringEnabled) return;
    if (collection.spec) {
      if (collection.disabledReason) return;
      // Cards of one Graph are collected in it, and a mix of them outside.
      const graphIds = new Set(
        collection.sources.map(
          ({ cardId }) =>
            cardLayer.nodes.find(({ id }) => id === cardId)?.graphId ?? null,
        ),
      );
      const [graphId = null] = graphIds;
      const plan = collectCardsCommands({
        sources: collection.sources,
        nodes: collection.nodes,
        graphId: graphIds.size === 1 ? graphId : null,
        collectSpec: collection.spec,
        createNodeData: (spec, plugs) => createWorkflowNodeData(spec, plugs),
      });
      if (!plan) return;
      const removed = new Set(plan.removedCardIds);
      applyAuthoringCommands(plan.commands);
      commitCardLayer((current) => ({
        ...current,
        nodes: current.nodes.filter((node) => !removed.has(node.id)),
        edges: current.edges.filter(
          (edge) => !removed.has(edge.source) && !removed.has(edge.target),
        ),
      }));
      collection.onCollected(plan.collectionId);
      return;
    }
    if (groupingDisabledReason) return;
    const values: Record<string, ArtifactCardValue> = {};
    for (const node of cardLayer.nodes) {
      if (!node.selected) continue;
      const value = resolveCardValue?.(node) ?? node.data.artifactRef;
      if (value) values[node.id] = value;
    }
    commitCardLayer((state) =>
      collectArtifactCards({
        state,
        origins: authoredDocumentRef.current.origins,
        values,
      }),
    );
  }, [
    applyAuthoringCommands,
    cardLayer.nodes,
    authoredDocumentRef,
    collection,
    commitCardLayer,
    groupingDisabledReason,
    localAuthoringEnabled,
    resolveCardValue,
  ]);

  /**
   * A collection becomes its members again: Library members as cards holding
   * their artifacts, output members as cards following that output.
   */
  const ungroupCollection = React.useCallback(
    (nodeId: string) => {
      const node = collection.nodes.find(
        (candidate) => candidate.id === nodeId,
      );
      if (
        !node ||
        !isCollectionNode(node) ||
        ungroupCollectionDisabledReason(nodeId, collection.edges)
      ) {
        return;
      }
      const cards = ungroupedCollectionCards(
        node.position,
        collectionMembers(
          node,
          collection.nodes,
          collection.edges,
          authoredDocumentRef.current.origins,
        ),
        DEFAULT_ARTIFACT_CARD_WIDTH,
        artifactCardMediaHeight(DEFAULT_ARTIFACT_CARD_WIDTH),
      );
      // Removing the collection node retires the card links it sourced, applied where the
      // command lands. The links added below are sourced from the nodes that fed the
      // collection, so this order is what keeps those new cards wired.
      applyAuthoringCommands([{ kind: "remove_nodes", node_ids: [nodeId] }]);
      const added = cards.map((card) => ({
        card,
        id: `card-${createUuid()}`,
      }));
      const committed = commitCardLayer((current) => {
        const cleared = withoutPresentationSelection(current);
        return {
          ...cleared,
          nodes: [
            ...cleared.nodes,
            ...added.map(({ card, id }): ArtifactCardNode => ({
              id,
              type: ARTIFACT_CARD_NODE_TYPE,
              graphId: node.graphId ?? null,
              position: card.position,
              selected: true,
              data:
                card.kind === "library"
                  ? { layout: null, mode: null, artifactRef: card.value }
                  : { layout: null, mode: "artifact", artifactRef: null },
            })),
          ],
          edges: [
            ...cleared.edges,
            ...added.flatMap(({ card, id }): ArtifactCardEdge[] =>
              card.kind === "output"
                ? [
                    {
                      id: `card-link-${createUuid()}`,
                      type: ARTIFACT_CARD_EDGE_TYPE,
                      source: card.sourceNodeId,
                      target: id,
                      targetHandle: CARD_INPUT_HANDLE_ID,
                      data: { sourcePortName: card.sourcePortName },
                    },
                  ]
                : [],
            ),
          ],
        };
      });
      if (committed) selection.clearWorkflowSelection();
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      collection.edges,
      collection.nodes,
      commitCardLayer,
      selection,
    ],
  );

  const ungroupArtifacts = React.useCallback(
    (nodeId: string) => {
      commitCardLayer((state) =>
        ungroupArtifactCard({
          state,
          origins: authoredDocumentRef.current.origins,
          nodeId,
        }),
      );
    },
    [authoredDocumentRef, commitCardLayer],
  );

  const tidySelectedArtifacts = React.useCallback(() => {
    commitCardLayer(tidyArtifactCards);
  }, [commitCardLayer]);

  /**
   * The card owns the order its artifacts are passed in, and an origin carries
   * what it was handed, so a reorder rewrites the origin beside the card.
   */
  const updateArtifactCardRefs = React.useCallback(
    (nodeId: string, value: ArtifactCardValue | null) => {
      const card = cardLayer.nodes.find((node) => node.id === nodeId);
      if (!card) return;
      const carried = authoredDocumentRef.current.origins.filter((origin) =>
        originBelongsToCard(origin, card.id, card.data.artifactRef),
      );
      commitCardLayer((current) => ({
        ...current,
        nodes: value
          ? current.nodes.map((node) =>
              node.id === nodeId
                ? { ...node, data: { ...node.data, artifactRef: value } }
                : node,
            )
          : current.nodes.filter((node) => node.id !== nodeId),
      }));
      if (!carried.length) return;
      applyAuthoringCommands(
        carried.flatMap((origin) =>
          changeOriginCardReferences(origin, new Set([nodeId]), value),
        ),
      );
    },
    [
      applyAuthoringCommands,
      cardLayer.nodes,
      authoredDocumentRef,
      commitCardLayer,
    ],
  );

  /**
   * A card that holds its own artifacts: not one following a producer's
   * output, whose value is the producer's to change.
   */
  const standaloneCard = React.useCallback(
    (cardId: string) => {
      const card = cardLayer.nodes.find((node) => node.id === cardId);
      if (!card?.data.artifactRef) return null;
      if (cardLayer.edges.some((edge) => edge.target === cardId)) {
        return null;
      }
      return card;
    },
    [cardLayer.edges, cardLayer.nodes],
  );

  /**
   * Whether one card's artifacts can join another's sequence. The card that
   * goes away must not be passed into an input: its wire would be lost with it.
   */
  const canMergeArtifactCards = React.useCallback(
    (sourceCardId: string, targetCardId: string) => {
      if (!localAuthoringEnabled || sourceCardId === targetCardId) return false;
      const source = standaloneCard(sourceCardId);
      const target = standaloneCard(targetCardId);
      if (!source || !target) return false;
      if (!canMergeIntoCard(target.data.artifactRef, source.data.artifactRef)) {
        return false;
      }
      const wired = authoredDocumentRef.current.origins.some((origin) =>
        originBelongsToCard(origin, source.id, source.data.artifactRef),
      );
      return !wired;
    },
    [authoredDocumentRef, localAuthoringEnabled, standaloneCard],
  );

  /**
   * Several cards become one sequence on `targetCardId`: their artifacts in
   * the order the cards are given, each artifact once. Every other card goes,
   * the target is what a person holds, and whatever the target was passed
   * into now carries the whole sequence. One commit and one origin rewrite,
   * however many cards join.
   */
  const mergeArtifactCardRun = React.useCallback(
    (cardIds: readonly string[], targetCardId: string) => {
      if (!localAuthoringEnabled || !cardIds.includes(targetCardId)) return;
      const target = standaloneCard(targetCardId);
      if (!target) return;
      const sources = cardIds.filter((id) => id !== targetCardId);
      if (sources.length === 0) return;
      const cards: ArtifactCardNode[] = [];
      for (const id of cardIds) {
        if (id !== targetCardId && !canMergeArtifactCards(id, targetCardId)) {
          return;
        }
        const card = standaloneCard(id);
        if (!card) return;
        cards.push(card);
      }
      const targetValue = target.data.artifactRef;
      const seen = new Set<string>();
      const refs: ReturnType<typeof cardArtifactRefs> = [];
      for (const card of cards) {
        for (const ref of cardArtifactRefs(card.data.artifactRef)) {
          if (seen.has(ref.artifact_id)) continue;
          seen.add(ref.artifact_id);
          refs.push(ref);
        }
      }
      // Nothing new would join: the cards would go for no change.
      if (refs.length <= cardArtifactRefs(targetValue).length) return;
      const merged = artifactCardValue(refs, targetValue, { asSequence: true });
      if (!merged) return;
      const anchor = cards[0];
      if (!anchor) return;
      const removed = new Set(sources);
      const carried = authoredDocumentRef.current.origins.filter((origin) =>
        originBelongsToCard(origin, target.id, targetValue),
      );
      const committed = commitCardLayer((current) => {
        const cleared = withoutPresentationSelection(current);
        return {
          ...cleared,
          nodes: cleared.nodes
            .filter((node) => !removed.has(node.id))
            .map((node) =>
              node.id === targetCardId
                ? {
                    ...node,
                    position: { ...anchor.position },
                    selected: true,
                    data: {
                      ...node.data,
                      layout: anchor.data.layout ?? node.data.layout,
                      artifactRef: merged,
                    },
                  }
                : node,
            ),
          edges: cleared.edges.filter(
            (edge) => !removed.has(edge.source) && !removed.has(edge.target),
          ),
        };
      });
      if (!committed) return;
      selection.clearWorkflowSelection();
      if (!carried.length) return;
      applyAuthoringCommands(
        carried.flatMap((origin) =>
          changeOriginCardReferences(origin, new Set([targetCardId]), merged),
        ),
      );
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      canMergeArtifactCards,
      commitCardLayer,
      localAuthoringEnabled,
      selection,
      standaloneCard,
    ],
  );

  /**
   * One card dropped onto another: the target's artifacts then the source's,
   * or the source's first when it sits to the target's left.
   */
  const mergeArtifactCards = React.useCallback(
    (
      sourceCardId: string,
      targetCardId: string,
      order: "target-first" | "source-first" = "target-first",
    ) => {
      mergeArtifactCardRun(
        order === "target-first"
          ? [targetCardId, sourceCardId]
          : [sourceCardId, targetCardId],
        targetCardId,
      );
    },
    [mergeArtifactCardRun],
  );

  /**
   * A compatible unwired card dragged from the canvas into an open spread at a
   * specific slot index: splices its artifacts in at `insertIndex` (deduping
   * already-present artifacts) and removes the source card in one commit.
   */
  const insertArtifactCardIntoSequence = React.useCallback(
    (sourceCardId: string, targetCardId: string, insertIndex: number) => {
      if (!canMergeArtifactCards(sourceCardId, targetCardId)) return;
      const source = standaloneCard(sourceCardId);
      const target = standaloneCard(targetCardId);
      if (!source || !target) return;
      const targetValue = target.data.artifactRef;
      const targetRefs = cardArtifactRefs(targetValue);
      const existing = new Set(targetRefs.map((ref) => ref.artifact_id));
      const addedRefs = cardArtifactRefs(source.data.artifactRef).filter(
        (ref) => !existing.has(ref.artifact_id),
      );
      if (addedRefs.length === 0) return;
      const at = Math.max(0, Math.min(targetRefs.length, insertIndex));
      const nextRefs = [...targetRefs];
      nextRefs.splice(at, 0, ...addedRefs);
      const merged = artifactCardValue(nextRefs, targetValue, {
        asSequence: true,
      });
      if (!merged) return;
      const carried = authoredDocumentRef.current.origins.filter((origin) =>
        originBelongsToCard(origin, target.id, targetValue),
      );
      const committed = commitCardLayer((current) => {
        const cleared = withoutPresentationSelection(current);
        return {
          ...cleared,
          nodes: cleared.nodes
            .filter((node) => node.id !== sourceCardId)
            .map((node) =>
              node.id === targetCardId
                ? {
                    ...node,
                    selected: true,
                    data: { ...node.data, artifactRef: merged },
                  }
                : node,
            ),
          edges: cleared.edges.filter(
            (edge) =>
              edge.source !== sourceCardId && edge.target !== sourceCardId,
          ),
        };
      });
      if (!committed) return;
      selection.clearWorkflowSelection();
      if (!carried.length) return;
      applyAuthoringCommands(
        carried.flatMap((origin) =>
          changeOriginCardReferences(origin, new Set([targetCardId]), merged),
        ),
      );
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      canMergeArtifactCards,
      commitCardLayer,
      selection,
      standaloneCard,
    ],
  );

  /** One artifact moved to another place in the card's sequence. */
  const reorderArtifactCardItem = React.useCallback(
    (cardId: string, fromIndex: number, toIndex: number) => {
      const card = standaloneCard(cardId);
      if (!card || !localAuthoringEnabled) return;
      const refs = cardArtifactRefs(card.data.artifactRef);
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        fromIndex >= refs.length ||
        toIndex < 0 ||
        toIndex >= refs.length
      ) {
        return;
      }
      const next = [...refs];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return;
      next.splice(toIndex, 0, moved);
      const value = artifactCardValue(next, card.data.artifactRef);
      if (value) updateArtifactCardRefs(cardId, value);
    },
    [localAuthoringEnabled, standaloneCard, updateArtifactCardRefs],
  );

  /**
   * One artifact taken out of a sequence onto its own card: at `targetCell`
   * when it was dropped there, otherwise a cell to the right. A standalone
   * sequence shrinks to what is left (or a single card when one remains); a
   * producer-linked sequence stays wired to its output and hands out a copy.
   */
  const extractArtifactCardItem = React.useCallback(
    (
      cardId: string,
      index: number,
      targetCell?: CellCoord,
      /** The Graph at `targetCell`. */
      targetGraphId: string | null = null,
    ) => {
      if (!localAuthoringEnabled) return;
      const standalone = standaloneCard(cardId);
      const card =
        standalone ??
        cardLayer.nodes.find((node) => node.id === cardId) ??
        null;
      if (!card) return;
      const value = standalone
        ? standalone.data.artifactRef
        : (resolveCardValue?.(card) ?? card.data.artifactRef);
      const refs = cardArtifactRefs(value);
      const extracted = refs[index];
      if (!extracted || refs.length < 2) return;
      if (standalone) {
        const remaining = refs.filter((_, at) => at !== index);
        const kept = artifactCardValue(
          remaining,
          remaining.length > 1 ? standalone.data.artifactRef : null,
        );
        if (!kept) return;
        updateArtifactCardRefs(cardId, kept);
      }
      const inheritedLayout = card.data.layout ? { ...card.data.layout } : null;
      if (targetCell) {
        addArtifactCard(
          extracted,
          cellToWorldOrigin(targetCell.col, targetCell.row),
          inheritedLayout,
          targetGraphId,
        );
        return;
      }
      const footprint = artifactCardFootprint(card);
      addArtifactCard(
        extracted,
        {
          x: card.position.x + footprint.width + CELL_SIZE,
          y: card.position.y,
        },
        inheritedLayout,
        card.graphId,
      );
    },
    [
      addArtifactCard,
      cardLayer.nodes,
      localAuthoringEnabled,
      resolveCardValue,
      standaloneCard,
      updateArtifactCardRefs,
    ],
  );

  /**
   * A standalone scalar card now holds `nextRef`. Re-checks live permissions,
   * canvas identity, card ownership, and expected baseline artifact before
   * committing so an in-flight save cannot overwrite newer work.
   */
  const replaceArtifactCardRef = React.useCallback(
    (
      cardId: string,
      nextRef: ArtifactRef,
      options?: ReplaceArtifactOptions,
    ): ReplaceArtifactResult => {
      if (!localAuthoringEnabledRef.current) {
        return { ok: false, reason: "forbidden" };
      }
      if (
        options?.expectedCanvasKey !== undefined &&
        canvasKeyRef.current !== undefined &&
        options.expectedCanvasKey !== canvasKeyRef.current
      ) {
        return { ok: false, reason: "conflict" };
      }
      const liveCards = externalCardLayerRef?.current ?? localCardsRef.current;
      const card = liveCards.nodes.find((node) => node.id === cardId);
      if (!card) return { ok: false, reason: "missing" };
      if (liveCards.edges.some((edge) => edge.target === cardId)) {
        return { ok: false, reason: "conflict" };
      }
      const currentValue = card.data.artifactRef;
      if (!currentValue || "item_refs" in currentValue) {
        return { ok: false, reason: "conflict" };
      }
      if (
        options?.expectedArtifactId !== undefined &&
        currentValue.artifact_id !== options.expectedArtifactId
      ) {
        return { ok: false, reason: "conflict" };
      }
      const carried = authoredDocumentRef.current.origins.filter((origin) =>
        originBelongsToCard(origin, card.id, currentValue),
      );
      const committed = commitCardLayer((current) => ({
        ...current,
        nodes: current.nodes.map((node) =>
          node.id === cardId
            ? { ...node, data: { ...node.data, artifactRef: nextRef } }
            : node,
        ),
      }));
      if (!committed) return { ok: false, reason: "conflict" };
      if (carried.length) {
        applyAuthoringCommands(
          carried.flatMap((origin) =>
            changeOriginCardReferences(origin, new Set([cardId]), nextRef),
          ),
        );
      }
      return { ok: true };
    },
    [
      applyAuthoringCommands,
      authoredDocumentRef,
      commitCardLayer,
      externalCardLayerRef,
    ],
  );

  /**
   * A new standalone card beside `sourceCardId`, far enough that the bodies
   * do not overlap, holding the whole selection.
   */
  const duplicateArtifactCard = React.useCallback(
    (sourceCardId: string, newRef: ArtifactRef) => {
      const source = cardLayer.nodes.find((node) => node.id === sourceCardId);
      if (!source) return null;
      const footprint = artifactCardFootprint(source);
      return addArtifactCard(
        newRef,
        {
          x: source.position.x + footprint.width + CELL_SIZE,
          y: source.position.y,
        },
        null,
        source.graphId,
      );
    },
    [addArtifactCard, cardLayer.nodes],
  );

  /**
   * One artifact taken out of a sequence and off the canvas. One left makes
   * a single card again; none left removes the card.
   */
  const removeArtifactCardItem = React.useCallback(
    (cardId: string, index: number) => {
      const card = standaloneCard(cardId);
      if (!card || !localAuthoringEnabled) return;
      const refs = cardArtifactRefs(card.data.artifactRef);
      if (index < 0 || index >= refs.length) return;
      const remaining = refs.filter((_, at) => at !== index);
      const kept = artifactCardValue(
        remaining,
        remaining.length > 1 ? card.data.artifactRef : null,
      );
      updateArtifactCardRefs(cardId, kept);
    },
    [localAuthoringEnabled, standaloneCard, updateArtifactCardRefs],
  );

  return {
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
    collectSelectedArtifacts,
    replaceArtifactCardRef,
    tidySelectedArtifacts,
    ungroupArtifacts,
    ungroupCollection,
    updateArtifactCardRefs,
  };
}

/** Pixel size an unsized card opens at, matching the cell canvas defaults. */
function unsizedArtifactCardPixels(
  value: ArtifactCardValue | null | undefined,
): { width: number; height: number } {
  if (value && isTableArtifact(value)) {
    return {
      width: DEFAULT_ARTIFACT_TABLE_CARD_WIDTH,
      height: DEFAULT_ARTIFACT_TABLE_BODY_HEIGHT,
    };
  }
  if (value && isGeoMapArtifact(value)) {
    return {
      width: DEFAULT_ARTIFACT_MAP_CARD_WIDTH,
      height: DEFAULT_ARTIFACT_MAP_BODY_HEIGHT,
    };
  }
  return { width: DEFAULT_ARTIFACT_CARD_WIDTH, height: 150 };
}

/**
 * The canvas box a card takes, as the cell canvas lays it out: at least eight
 * cells wide and six tall, each side snapped to whole cells.
 */
export function artifactCardFootprint(card: Pick<ArtifactCardNode, "data">): {
  width: number;
  height: number;
} {
  const fallback = unsizedArtifactCardPixels(card.data.artifactRef);
  const widthCells = Math.max(
    8,
    Math.round((card.data.layout?.width ?? fallback.width) / CELL_SIZE),
  );
  const heightCells = Math.max(
    6,
    Math.round((card.data.layout?.bodyHeight ?? fallback.height) / CELL_SIZE),
  );
  return { width: widthCells * CELL_SIZE, height: heightCells * CELL_SIZE };
}

/** Where a dropped card lands: centred on the cursor, taller when it carries a set. */
export function artifactCardDropPosition(
  center: { x: number; y: number },
  artifactCount: number,
  width = DEFAULT_ARTIFACT_CARD_WIDTH,
): { x: number; y: number } {
  return {
    x: center.x - width / 2,
    y: center.y - (artifactCount > 1 ? 76 : 24),
  };
}

/**
 * The gutter between cards that land from one drop.
 *
 * Each card contributes its own width, so a table and an image do not overlap.
 */
export const ARTIFACT_CARD_DROP_GUTTER = 24;

/**
 * Where a set of cards dropped together lands: one row, centred on the cursor.
 *
 * Each card is placed by the same rule as a single drop — centred horizontally,
 * pushed up when it carries a set — and the row as a whole is centred on where
 * the pointer was released, so a two-card drop does not appear offset to one
 * side of the cursor.
 */
export function artifactCardDropPositions(
  center: { x: number; y: number },
  cards: readonly { artifactCount: number; width: number }[],
): { x: number; y: number }[] {
  const span =
    cards.reduce((sum, card) => sum + card.width, 0) +
    Math.max(0, cards.length - 1) * ARTIFACT_CARD_DROP_GUTTER;
  let left = center.x - span / 2;
  return cards.map(({ artifactCount, width }) => {
    const position = artifactCardDropPosition(
      { x: left + width / 2, y: center.y },
      artifactCount,
      width,
    );
    left += width + ARTIFACT_CARD_DROP_GUTTER;
    return position;
  });
}
