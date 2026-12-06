"use client";

import * as React from "react";

import type { NodeRegistry } from "@/lib/api";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import {
  copyNodeSettings,
  settingsPastePatch,
  type CopiedNodeSettings,
} from "../../authoring/node-settings-clipboard";
import type { WorkflowNodeConfig } from "../../authoring/types";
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
  readonly artifactViewers: ArtifactViewerCanvasState;
  readonly selectedAgentIds: ReadonlySet<string>;
  /** Every held id across the four writers (`selectedCardIds`). */
  readonly selectedNodeIds: readonly string[];
  readonly authoredDocument: AuthoredGraphDocument;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly localAuthoringEnabled: boolean;
  readonly canvasReady: boolean;
  readonly running: boolean;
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
  artifactViewers,
  selectedAgentIds,
  selectedNodeIds,
  authoredDocument,
  authoredDocumentRef,
  localAuthoringEnabled,
  canvasReady,
  running,
  canRunSavedGraph,
  updateConfigPatch,
}: SelectionModelInput) {
  const { nodes: viewerNodes, edges: viewerEdges } = artifactViewers;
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
  const selectedViewerCount = React.useMemo(
    () => countSelected(viewerNodes),
    [viewerNodes],
  );
  const selectedArtifactCards = React.useMemo(
    () =>
      selectedArtifactCardsOf(
        { nodes: viewerNodes, edges: viewerEdges },
        nodes,
      ),
    [nodes, viewerEdges, viewerNodes],
  );
  const collectedArtifactRefs = React.useMemo(
    () => collectedArtifactRefsOf(selectedArtifactCards),
    [selectedArtifactCards],
  );
  const selectedViewerCards = React.useMemo(
    () => viewerNodes.filter((node) => node.selected),
    [viewerNodes],
  );
  const collectsIntoSequence = React.useMemo(
    () => selectionCollectsIntoSequence(selectedArtifactCards),
    [selectedArtifactCards],
  );
  const groupingDisabledReason = React.useMemo(
    () =>
      groupingDisabledReasonOf({
        selectedCount: selectedNodeCount,
        selectedViewerCards,
        selectedArtifactCards,
        artifactViewers,
        origins: authoredDocument.origins,
      }),
    [
      artifactViewers,
      authoredDocument.origins,
      selectedArtifactCards,
      selectedNodeCount,
      selectedViewerCards,
    ],
  );
  const collectSpec = React.useMemo(() => collectSpecOf(registry), [registry]);
  const selectedCollectionSources = React.useMemo(
    () => collectionSourcesOf({ nodes: viewerNodes, edges: viewerEdges }),
    [viewerEdges, viewerNodes],
  );
  const collectionDisabledReason = collectionDisabledReasonOf({
    collectSpec,
    selectedCount: selectedNodeCount,
    sources: selectedCollectionSources,
    origins: authoredDocument.origins,
    bindings: artifactViewers.bindings,
    nodes,
  });

  const runSelectionBusy = !registry || running || selectedWorkflowCount === 0;
  const runSelectedDisabled =
    !canRunSavedGraph || runSelectionBusy || !selectedNodesAreRunnable;

  const selectedForegroundCount =
    selectedWorkflowCount + selectedViewerCount + selectedAgentIds.size;
  const foregroundCardCount =
    authoredDocument.nodes.length +
    authoredDocument.agents.length +
    artifactViewers.nodes.length;
  const { canCleanUpCanvas, canTidySelection } = cleanupEligibility({
    registryReady: Boolean(registry),
    canvasReady,
    localAuthoringEnabled,
    running,
    foregroundCardCount,
    selectedForegroundCount,
  });

  return {
    selectedCall,
    settingsMenu,
    copySettings,
    pasteSettings,
    selectedNodeCount,
    selectedWorkflowCount,
    selectedViewerCount,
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
