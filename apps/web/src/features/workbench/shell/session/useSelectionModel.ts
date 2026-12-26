"use client";

import * as React from "react";

import type { NodeRegistry } from "@/lib/api";
import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import {
  copyNodeSettings,
  settingsPastePatch,
  type CopiedNodeSettings,
} from "../../authoring/node-settings-clipboard";
import type { WorkflowNodeConfig } from "../../authoring/types";
import { graphIdOfFrameCard } from "../../cell-canvas/graph-frame-cards";
import type { WorkflowNode } from "../../execution/execution-plan";
import {
  cleanupEligibility,
  collectedArtifactRefsOf,
  collectionDisabledReasonOf,
  collectionSourcesOf,
  collectsIntoSequence as selectionCollectsIntoSequence,
  collectSpecOf,
  countSelected,
  groupingDisabledReasonOf,
  heldSettingsNodeOf,
  selectedArtifactCardsOf,
  selectedCallOf,
  selectedNodesAreRunnable as allSelectedNodesRunnable,
  settingsMenuOf,
} from "./selection-model";

export interface SelectionModelInput {
  readonly registry: NodeRegistry | undefined;
  readonly nodes: WorkflowNode[];
  readonly cardLayer: ArtifactCardCanvasState;
  /** Every held id across the writers (`selectedCardIds`). */
  readonly selectedNodeIds: readonly string[];
  readonly authoredDocument: AuthoredGraphDocument;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly localAuthoringEnabled: boolean;
  readonly canvasReady: boolean;
  readonly running?: boolean;
  readonly canRunSavedGraph: boolean;
  readonly updateConfigPatch: (
    nodeId: string,
    patch: WorkflowNodeConfig,
  ) => void;
}

/**
 * One reading of what is held and what it permits, for the selection bar, the
 * dock, the canvas menu and the Graph switcher. Each derivation is cached
 * against what it reads: a drag re-renders the Workbench sixty times a second
 * without moving the selection, and should cost a dependency check, not a
 * validation pass over every node.
 */
export function useSelectionModel({
  registry,
  nodes,
  cardLayer,
  selectedNodeIds,
  authoredDocument,
  authoredDocumentRef,
  localAuthoringEnabled,
  canvasReady,
  canRunSavedGraph,
  updateConfigPatch,
}: SelectionModelInput) {
  const { nodes: cardNodes, edges: cardEdges } = cardLayer;
  const selectedCall = React.useMemo(() => selectedCallOf(nodes), [nodes]);

  // Settings a person copied, held until the page goes: it survives switching
  // Graphs, which is the whole point, and never leaves the browser.
  const [copiedSettings, setCopiedSettings] =
    React.useState<CopiedNodeSettings | null>(null);
  const heldSettingsNode = React.useMemo(
    () => heldSettingsNodeOf(nodes, selectedNodeIds.length),
    [nodes, selectedNodeIds.length],
  );
  const settingsMenu = React.useMemo(
    () =>
      settingsMenuOf({
        held: heldSettingsNode,
        authoredNodes: authoredDocument.nodes,
        copiedSettings,
        localAuthoringEnabled,
      }),
    [
      authoredDocument.nodes,
      copiedSettings,
      heldSettingsNode,
      localAuthoringEnabled,
    ],
  );
  const copySettings = () => {
    const held = heldSettingsNode;
    if (held === null) return;
    const authored = authoredDocumentRef.current.nodes.find(
      (candidate) => candidate.id === held.id,
    );
    if (!authored) return;
    setCopiedSettings(copyNodeSettings(authored));
  };
  const pasteSettings = () => {
    const held = heldSettingsNode;
    if (held === null || copiedSettings === null) return;
    const authored = authoredDocumentRef.current.nodes.find(
      (candidate) => candidate.id === held.id,
    );
    if (!authored) return;
    const patch = settingsPastePatch(copiedSettings, authored, held.data.spec);
    if (patch) updateConfigPatch(held.id, patch);
  };

  const selectedNodeCount = selectedNodeIds.length;
  const selectedNodesAreRunnable = React.useMemo(
    () => allSelectedNodesRunnable(nodes, authoredDocument),
    [authoredDocument, nodes],
  );
  const selectedWorkflowCount = React.useMemo(
    () => countSelected(nodes),
    [nodes],
  );
  const selectedCardCount = React.useMemo(
    () => countSelected(cardNodes),
    [cardNodes],
  );
  const selectedArtifactCards = React.useMemo(
    () =>
      selectedArtifactCardsOf({ nodes: cardNodes, edges: cardEdges }, nodes),
    [nodes, cardEdges, cardNodes],
  );
  const collectedArtifactRefs = React.useMemo(
    () => collectedArtifactRefsOf(selectedArtifactCards),
    [selectedArtifactCards],
  );
  const selectedCardNodes = React.useMemo(
    () => cardNodes.filter((node) => node.selected),
    [cardNodes],
  );
  const collectsIntoSequence = React.useMemo(
    () => selectionCollectsIntoSequence(selectedArtifactCards),
    [selectedArtifactCards],
  );
  const groupingDisabledReason = React.useMemo(
    () =>
      groupingDisabledReasonOf({
        selectedCount: selectedNodeCount,
        selectedCardNodes,
        selectedArtifactCards,
        cardLayer,
        origins: authoredDocument.origins,
      }),
    [
      cardLayer,
      authoredDocument.origins,
      selectedArtifactCards,
      selectedNodeCount,
      selectedCardNodes,
    ],
  );
  const collectSpec = React.useMemo(() => collectSpecOf(registry), [registry]);
  const selectedCollectionSources = React.useMemo(
    () => collectionSourcesOf({ nodes: cardNodes, edges: cardEdges }),
    [cardEdges, cardNodes],
  );
  const collectionDisabledReason = collectionDisabledReasonOf({
    collectSpec,
    selectedCount: selectedNodeCount,
    sources: selectedCollectionSources,
    origins: authoredDocument.origins,
    bindings: cardLayer.bindings,
    nodes,
  });

  const runSelectionBusy = !registry || selectedWorkflowCount === 0;
  const runSelectedDisabled =
    !canRunSavedGraph || runSelectionBusy || !selectedNodesAreRunnable;

  const selectedForegroundCount = selectedWorkflowCount + selectedCardCount;
  const foregroundCardCount =
    authoredDocument.nodes.length + cardLayer.nodes.length;
  const { canCleanUpCanvas, canTidySelection } = cleanupEligibility({
    registryReady: Boolean(registry),
    canvasReady,
    localAuthoringEnabled,
    foregroundCardCount,
    selectedForegroundCount,
    holdsFrame: selectedNodeIds.some((id) => graphIdOfFrameCard(id) !== null),
  });

  return {
    selectedCall,
    settingsMenu,
    copySettings,
    pasteSettings,
    selectedNodeCount,
    selectedWorkflowCount,
    selectedCardCount,
    selectedForegroundCount,
    foregroundCardCount,
    selectedArtifactCards,
    collectedArtifactRefs,
    collectsIntoSequence,
    groupingDisabledReason,
    collectSpec,
    selectedCollectionSources,
    collectionDisabledReason,
    runSelectedDisabled,
    canCleanUpCanvas,
    canTidySelection,
  };
}

export type SelectionModel = ReturnType<typeof useSelectionModel>;
