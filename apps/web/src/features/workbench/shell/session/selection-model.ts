import type { NodeRegistry, NodeSpec } from "@/lib/api";

import { artifactCardConnectionValue } from "../../artifacts/artifact-connections";
import {
  collectArtifactCardRefs,
  originBelongsToCard,
  selectionCollectsIntoSequence,
  type ArtifactCardValue,
} from "../../artifacts/artifact-card";
import { artifactGroupingDisabledReason } from "../../artifacts/artifact-grouping";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import {
  collectDisabledReason,
  isCollectionSpec,
  type CollectionSource,
} from "../../authoring/collection";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import {
  pasteSettingsReason,
  settingsPastePatch,
  type CopiedNodeSettings,
} from "../../authoring/node-settings-clipboard";
import { newNodeKind } from "../../authoring/project-graphs";
import { workflowNodeIsSupported } from "../../authoring/types";
import { validateConfig } from "../../config-ui/config-schema";
import type { WorkflowNode } from "../../execution/execution-plan";
import { boundConfigFieldsInDocument } from "../../authoring/config-input-ports";

/**
 * What is held on the canvas and what that permits, as plain functions of the
 * nodes, the artifact-card layer and the authored document. The hook in
 * `useSelectionModel.ts` caches each one against what it reads, so a drag that
 * re-renders sixty times a second does not walk the graph each time.
 */

/** Every held id across the four selection writers, nodes first. */
export function selectedCardIds(
  nodes: readonly WorkflowNode[],
  selectedAgentIds: ReadonlySet<string>,
  artifactViewers: Pick<ArtifactViewerCanvasState, "nodes" | "annotations">,
): string[] {
  return [
    ...nodes.flatMap((node) => (node.selected ? [node.id] : [])),
    ...selectedAgentIds,
    ...artifactViewers.nodes.flatMap((node) =>
      node.selected ? [node.id] : [],
    ),
    ...artifactViewers.annotations.flatMap((node) =>
      node.selected ? [node.id] : [],
    ),
  ];
}

export function countSelected(
  items: readonly { readonly selected?: boolean }[],
): number {
  return items.filter((item) => item.selected).length;
}

/** The call node a person could step into: exactly one node is selected and it is a call. */
export interface SelectedCall {
  readonly nodeId: string;
  readonly calleeGraphId: string;
  readonly calleeName: string;
}

export function selectedCallOf(
  nodes: readonly WorkflowNode[],
): SelectedCall | null {
  const chosen = nodes.filter((node) => node.selected);
  const [only] = chosen;
  if (chosen.length !== 1 || !only) return null;
  if (newNodeKind(only.data.spec) !== "call") return null;
  return {
    nodeId: only.id,
    calleeGraphId: only.data.spec.operator_id,
    calleeName: only.data.spec.title,
  };
}

/** The one workflow node a settings copy or paste would act on, if any. */
export function heldSettingsNodeOf(
  nodes: readonly WorkflowNode[],
  selectedCount: number,
): WorkflowNode | null {
  if (selectedCount !== 1) return null;
  const [only] = nodes.filter((node) => node.selected);
  return only ?? null;
}

export interface SettingsMenu {
  readonly canCopy: boolean;
  readonly canPaste: boolean;
  readonly pasteTitle: string;
}

/** What the menu may do with the held node's settings, or null when it may not see them. */
export function settingsMenuOf({
  held,
  authoredNodes,
  copiedSettings,
  localAuthoringEnabled,
}: {
  held: WorkflowNode | null;
  authoredNodes: AuthoredGraphDocument["nodes"];
  copiedSettings: CopiedNodeSettings | null;
  localAuthoringEnabled: boolean;
}): SettingsMenu | null {
  if (held === null) return null;
  const authored = authoredNodes.find((candidate) => candidate.id === held.id);
  // A call node places a sibling Graph and owns no settings to move.
  if (!authored || authored.kind === "call") return null;
  const reason = pasteSettingsReason(copiedSettings, authored);
  const patch =
    copiedSettings === null
      ? null
      : settingsPastePatch(copiedSettings, authored, held.data.spec);
  return {
    canCopy: true,
    canPaste: localAuthoringEnabled && reason === null && patch !== null,
    pasteTitle:
      reason ??
      (patch === null ? "Nothing in the copied settings fits this node." : ""),
  };
}

/** True when every selected node is supported and its settings validate. */
export function selectedNodesAreRunnable(
  nodes: readonly WorkflowNode[],
  /** Edges and origins; a setting one of them fills needs no typed value. */
  connections?: Parameters<typeof boundConfigFieldsInDocument>[1],
): boolean {
  return nodes.every(
    (node) =>
      !node.selected ||
      (workflowNodeIsSupported(node.data) &&
        validateConfig(
          node.data.spec.config_schema,
          node.data.config,
          connections
            ? boundConfigFieldsInDocument(node.id, connections)
            : undefined,
        ).length === 0),
  );
}

export interface SelectedArtifactCard {
  readonly node: ArtifactViewerNode;
  readonly value: ArtifactCardValue;
}

/** Held artifact cards whose value is known (stored, or live on a producer). */
export function selectedArtifactCardsOf(
  artifactViewers: Pick<ArtifactViewerCanvasState, "nodes" | "edges">,
  nodes: readonly WorkflowNode[],
): SelectedArtifactCard[] {
  return artifactViewers.nodes.flatMap((node) => {
    if (!node.selected) return [];
    const value = artifactCardConnectionValue(
      node,
      artifactViewers.edges,
      nodes,
    );
    return value ? [{ node, value }] : [];
  });
}

export function collectedArtifactRefsOf(
  cards: readonly SelectedArtifactCard[],
): ReturnType<typeof collectArtifactCardRefs> {
  return collectArtifactCardRefs(
    cards.map(({ node, value }) => ({ position: node.position, value })),
  );
}

export function collectsIntoSequence(
  cards: readonly SelectedArtifactCard[],
): boolean {
  return selectionCollectsIntoSequence(cards.map(({ value }) => value));
}

/** Why the held cards cannot be put in an ordered sequence, or null. */
export function groupingDisabledReasonOf({
  selectedCount,
  selectedViewerCards,
  selectedArtifactCards,
  artifactViewers,
  origins,
}: {
  selectedCount: number;
  selectedViewerCards: readonly ArtifactViewerNode[];
  selectedArtifactCards: readonly SelectedArtifactCard[];
  artifactViewers: ArtifactViewerCanvasState;
  origins: AuthoredGraphDocument["origins"];
}): string | null {
  if (selectedCount !== selectedViewerCards.length) {
    return "Select only artifacts to collect.";
  }
  if (
    selectedViewerCards.length > 0 &&
    selectedArtifactCards.length !== selectedViewerCards.length
  ) {
    return "Run the producing node first, so its artifact is known.";
  }
  return artifactGroupingDisabledReason({
    cards: selectedArtifactCards.map(({ node }) => node),
    state: artifactViewers,
    origins,
    values: Object.fromEntries(
      selectedArtifactCards.map(({ node, value }) => [node.id, value]),
    ),
    allowProducerFeeds: true,
  });
}

/** The collection operator, when the registry has one: "Collect" then makes a collection. */
export function collectSpecOf(
  registry: NodeRegistry | null | undefined,
): NodeSpec | null {
  return registry?.nodes.find((spec) => isCollectionSpec(spec)) ?? null;
}

/** Held cards a collection could gather: Library cards and cards on a node's output. */
export function collectionSourcesOf(
  artifactViewers: Pick<ArtifactViewerCanvasState, "nodes" | "edges">,
): CollectionSource[] {
  return artifactViewers.nodes.flatMap((node): CollectionSource[] => {
    if (!node.selected) return [];
    const feed = artifactViewers.edges.find(
      (edge) =>
        edge.type === ARTIFACT_VIEWER_EDGE_TYPE &&
        edge.target === node.id &&
        edge.targetHandle === ARTIFACT_VIEWER_INPUT_HANDLE,
    );
    if (feed && node.data.mode === "artifact") {
      return [
        {
          kind: "output",
          cardId: node.id,
          position: node.position,
          sourceNodeId: feed.source,
          sourcePortName: feed.data?.sourcePortName ?? "",
        },
      ];
    }
    if (!feed && node.data.artifactRef) {
      return [
        {
          kind: "library",
          cardId: node.id,
          position: node.position,
          value: node.data.artifactRef,
        },
      ];
    }
    return [];
  });
}

/** Why the held cards cannot become a collection, or null (also null without the operator). */
export function collectionDisabledReasonOf({
  collectSpec,
  selectedCount,
  sources,
  origins,
  bindings,
  nodes,
}: {
  collectSpec: NodeSpec | null;
  selectedCount: number;
  sources: readonly CollectionSource[];
  origins: AuthoredGraphDocument["origins"];
  bindings: ArtifactViewerCanvasState["bindings"];
  nodes: readonly WorkflowNode[];
}): string | null {
  if (!collectSpec) return null;
  if (selectedCount !== sources.length) {
    return "Select only artifacts to collect.";
  }
  const cardIds = new Set(sources.map((source) => source.cardId));
  const carried = origins.some((origin) =>
    sources.some(
      (source) =>
        source.kind === "library" &&
        originBelongsToCard(origin, source.cardId, source.value),
    ),
  );
  if (
    carried ||
    bindings.some(
      (binding) =>
        cardIds.has(binding.sourceViewerId) ||
        cardIds.has(binding.targetViewerId),
    )
  ) {
    return "Disconnect what these artifacts feed before collecting them.";
  }
  return collectDisabledReason(sources, nodes);
}

/** The canvas menu's "Collect" row: a collection, a sequence, or nothing. */
export function collectMenuEntry({
  collectSpec,
  collectionSourceCount,
  collectionDisabledReason,
  collectsIntoSequence,
  sequenceValuesKnown,
  sequenceArtifactCount,
  groupingDisabledReason,
  localAuthoringEnabled,
}: {
  collectSpec: NodeSpec | null;
  collectionSourceCount: number;
  collectionDisabledReason: string | null;
  collectsIntoSequence: boolean;
  sequenceValuesKnown: boolean;
  sequenceArtifactCount: number;
  groupingDisabledReason: string | null;
  localAuthoringEnabled: boolean;
}): { disabled: boolean; title: string | undefined } | null {
  if (collectSpec) {
    return collectionSourceCount > 1
      ? {
          disabled: !localAuthoringEnabled || Boolean(collectionDisabledReason),
          title: collectionDisabledReason ?? undefined,
        }
      : null;
  }
  if (!collectsIntoSequence) return null;
  return {
    disabled:
      !sequenceValuesKnown ||
      !localAuthoringEnabled ||
      Boolean(groupingDisabledReason),
    title:
      groupingDisabledReason ??
      (sequenceValuesKnown
        ? sequenceArtifactCount === 1
          ? "Put this artifact in a sequence"
          : `Collect ${sequenceArtifactCount} selected artifacts into an ordered sequence`
        : "Select artifacts of the same type to collect"),
  };
}

/** Whether the whole canvas, or the held cards, can be tidied right now. */
export function cleanupEligibility({
  registryReady,
  canvasReady,
  localAuthoringEnabled,
  running,
  foregroundCardCount,
  selectedForegroundCount,
}: {
  registryReady: boolean;
  canvasReady: boolean;
  localAuthoringEnabled: boolean;
  running: boolean;
  foregroundCardCount: number;
  selectedForegroundCount: number;
}): { canCleanUpCanvas: boolean; canTidySelection: boolean } {
  const editable =
    registryReady && canvasReady && localAuthoringEnabled && !running;
  return {
    canCleanUpCanvas: editable && foregroundCardCount > 0,
    canTidySelection: editable && selectedForegroundCount > 1,
  };
}
