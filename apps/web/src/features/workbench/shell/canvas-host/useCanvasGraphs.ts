"use client";

import * as React from "react";
import { t } from "@/lib/i18n";
import {
  formatArtifactTypeContract,
  type ArtifactTypeCatalog,
} from "../../artifacts/artifact-type-label";
import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { NamedGraphPresentation } from "../../cell-canvas/named-graph-presentation";
import { projectNamedGraphs } from "../../cell-canvas/named-graph-projection";
import { createAnnotationNode } from "../../authoring/annotations";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import type { CanvasFitViewOptions, WorkflowEdge } from "../../authoring/types";
import type { CanvasSelectionCommands } from "../../authoring/workbench-canvas-selection";
import {
  cellToWorldOrigin,
  type CellGraph,
  type CellPort,
} from "../../cell-canvas/cell-model";
import {
  activeCanvasGraph,
  canvasGraphs,
  type CanvasGraphGroup,
  type CanvasGraphsControls,
} from "../panels/steps/canvas-graphs";
import { partitionCellSelection } from "../workbench-cell-canvas";
import type { useCardLayerCommands } from "../workbench-card-layer";
import type { OwnRunState } from "../../execution/useRunExecution";
import { ownRunForTargets } from "../run/run-button-model";
import type { CanvasRunTarget } from "../run/run-launch-types";
import { GRAPH_FOCUS } from "./fit-obstacles";
import {
  changeGraphMembers,
  groupCards,
  placeAnnotation,
  visibleCanvasGraph,
} from "./canvas-graph-members";

import {
  allGraphsVisible,
  changeGraphVisibility,
  outsideGraph,
} from "./canvas-graph-visibility";

interface CanvasGraphsInput {
  readonly surfaces?: Readonly<Record<string, CellCardSurfaceData>>;
  readonly artifactTypes?: ArtifactTypeCatalog;
  readonly copyLink?: ((id: string) => void) | null;
  readonly linkTarget?: string | null;
  readonly onMissingGraph?: () => void;
  readonly definitionKey: string | null;
  readonly document: AuthoredGraphDocument;
  readonly edges: readonly WorkflowEdge[];
  readonly presentation: ArtifactCardCanvasState;
  readonly selection: CanvasSelectionCommands;
  readonly selectedIds: readonly string[];
  readonly selectedPipeIds: ReadonlySet<string>;
  readonly scene: CellGraph | undefined;
  readonly commit: ReturnType<typeof useCardLayerCommands>["commitCardLayer"];
  readonly fit: (options: CanvasFitViewOptions) => void;
  readonly canEdit: boolean;
  readonly canRun: boolean;
  readonly ownRunsOnOpenGraph: readonly OwnRunState[];
  readonly runGraph: (target: CanvasRunTarget) => void;
  readonly reuseAsStep?: ((sectionId: string) => void) | null;
}

const NO_SURFACES = {};
const NO_NAMED_GRAPHS: ReadonlyMap<string, NamedGraphPresentation> = new Map();

function portLabel(port: CellPort, types: ArtifactTypeCatalog) {
  if (port.kind === "service") return port.serviceContractLabel || "Service";
  const type = port.artifactSchemaVersion
    ? { id: port.artifactTypeId, schema_version: port.artifactSchemaVersion }
    : types?.find((type) => type.key.id === port.artifactTypeId)?.key;
  return type
    ? formatArtifactTypeContract(type, types, port.shape === "many")
    : "Artifact";
}

export function useCanvasGraphs({
  definitionKey,
  document,
  edges,
  presentation,
  selection,
  selectedIds: heldIds,
  selectedPipeIds: heldPipes,
  scene,
  surfaces = NO_SURFACES,
  artifactTypes = null,
  copyLink,
  linkTarget,
  onMissingGraph,
  commit,
  fit,
  canEdit,
  canRun,
  ownRunsOnOpenGraph,
  runGraph,
  reuseAsStep,
}: CanvasGraphsInput) {
  const { annotations } = presentation;
  const groups = React.useMemo(() => {
    const steps = new Set(document.nodes.map(({ id }) => id));
    const named = annotations.flatMap(({ id, data }) => {
      if (data.kind !== "section") return [];
      const memberIds = data.memberIds ?? [];
      return [
        {
          id,
          title: data.title.trim() || t("graph.untitled"),
          nodeIds: memberIds.filter((member) => steps.has(member)),
          memberIds,
        },
      ];
    });
    return canvasGraphs(document.nodes, edges, named);
  }, [annotations, document.nodes, edges]);
  const [visibility, update] = React.useReducer(
    changeGraphVisibility,
    definitionKey,
    allGraphsVisible,
  );
  // Two definitions may contain copies with identical card and frame ids.
  if (visibility.definitionKey !== definitionKey)
    update({ type: "reset", definitionKey });
  const { hidden, isolated, collapsed } = visibility;
  const projection = React.useMemo(() => {
    if (!scene) return;
    // Build the contract before hiding other groups, so Hide never changes
    // which inputs and outputs the boundary declares.
    const projected = projectNamedGraphs(scene, surfaces, groups, collapsed);
    return {
      summaries: projected.summaries,
      graph: visibleCanvasGraph(projected.graph, groups, hidden),
    };
  }, [groups, hidden, collapsed, scene, surfaces]);
  const isolatedGroup = groups.find((group) => group.id === isolated);
  const mutedCardIds = React.useMemo(
    () => outsideGraph(projection?.graph, isolatedGroup),
    [projection, isolatedGroup],
  );
  // Keep the frame id of a folded graph, but never its invisible members.
  // Isolation leaves context on screen for layout and routing only.
  const scope = React.useMemo(() => {
    const graph = projection?.graph;
    const cards = graph?.cards.filter(({ id }) => !mutedCardIds.has(id)) ?? [];
    const cardIds = new Set(cards.map(({ id }) => id));
    const pipeIds = new Set<string>();
    // A boundary pipe of a folded graph is drawn between visible cards, but
    // cutting it can end a hidden member. Select All and the marquee keep
    // only pipes whose own ends are both on screen.
    const wholePipeIds = new Set<string>();
    const originalPipes = new Map(
      (scene?.pipes ?? []).map((pipe) => [pipe.id, pipe]),
    );
    for (const pipe of graph?.pipes ?? []) {
      if (!cardIds.has(pipe.sourceCardId) || !cardIds.has(pipe.targetCardId))
        continue;
      pipeIds.add(pipe.id);
      const original = originalPipes.get(pipe.id);
      if (
        original &&
        cardIds.has(original.sourceCardId) &&
        cardIds.has(original.targetCardId)
      ) {
        wholePipeIds.add(pipe.id);
      }
    }
    return { cards, cardIds, pipeIds, wholePipeIds };
  }, [projection, mutedCardIds, scene?.pipes]);
  // Unprojected selections can briefly lead the scene when placing a card.
  const restricted = projection?.graph !== scene || mutedCardIds.size > 0;
  const selectedIds = React.useMemo(
    () =>
      restricted ? heldIds.filter((id) => scope.cardIds.has(id)) : heldIds,
    [heldIds, scope, restricted],
  );
  const selectedPipeIds = React.useMemo(
    () =>
      restricted
        ? new Set([...heldPipes].filter((id) => scope.pipeIds.has(id)))
        : heldPipes,
    [heldPipes, scope, restricted],
  );
  const selectOnly = selection.selectOnly;
  React.useLayoutEffect(() => {
    if (
      !scene ||
      (heldIds.length === selectedIds.length &&
        heldPipes.size === selectedPipeIds.size)
    )
      return;
    selectOnly(
      partitionCellSelection(
        { cardIds: new Set(selectedIds), pipeIds: selectedPipeIds },
        document,
        presentation,
      ),
    );
  }, [
    scene,
    heldIds,
    heldPipes,
    selectedIds,
    selectedPipeIds,
    selectOnly,
    document,
    presentation,
  ]);

  const selectAll = () =>
    selectOnly(
      partitionCellSelection(
        {
          cardIds: scope.cardIds,
          pipeIds: new Set(
            [...selectedPipeIds].filter((id) => scope.wholePipeIds.has(id)),
          ),
        },
        document,
        presentation,
      ),
    );
  const active = isolatedGroup ?? activeCanvasGraph(groups, selectedIds);
  const frames = new Set(
    annotations.filter((a) => a.data.kind === "section").map((a) => a.id),
  );
  const foreground = selectedIds.filter((id) => !frames.has(id));
  const showAll = React.useCallback(() => update({ type: "showAll" }), []);

  // A click in Data, Runs or the outline reveals just the requested card.
  const reveal = React.useCallback(
    (id: string) => {
      if (!hidden.size && !isolated && !collapsed.size) return;
      const owner = groups.find((group) => groupCards(group).includes(id));
      update({ type: "reveal", groupId: owner?.id, expand: owner?.id !== id });
    },
    [groups, hidden, isolated, collapsed],
  );

  const focus = React.useCallback(
    (group: CanvasGraphGroup) => {
      const ids = group.kind === "named" ? [group.id] : group.nodeIds;
      if (group.kind === "named") selectOnly({ annotationIds: ids });
      else selectOnly({ nodeIds: ids });
      // The local visibility change has to reach the canvas before it can fit.
      requestAnimationFrame(() =>
        fit({
          nodes: ids.map((id) => ({ id })),
          ...GRAPH_FOCUS,
          glide: true,
        }),
      );
    },
    [fit, selectOnly],
  );

  const followedLink = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!linkTarget || followedLink.current === linkTarget) return;
    followedLink.current = linkTarget;
    const target = groups.find(
      (group) => group.kind === "named" && group.id === linkTarget,
    );
    if (target) focus(target);
    else onMissingGraph?.();
  }, [linkTarget, groups, focus, onMissingGraph]);

  const onToggleCollapsed = React.useCallback(
    (group: CanvasGraphGroup) => {
      if (group.kind !== "named") return;
      update({ type: "fold", id: group.id });
      focus(group);
    },
    [focus],
  );

  const onToggleIsolate = React.useCallback(
    (group: CanvasGraphGroup) => {
      update({ type: "isolate", id: group.id });
      if (group.id !== isolated) focus(group);
    },
    [focus, isolated],
  );

  const canRunGroup = React.useCallback(
    (group: CanvasGraphGroup) => {
      if (!canRun) return false;
      const targets = new Set(
        group.nodeIds.filter((id) => {
          const surface = surfaces[id];
          return surface?.kind !== "operator" || !surface.isEngine;
        }),
      );
      return targets.size > 0 && !ownRunForTargets(ownRunsOnOpenGraph, targets);
    },
    [canRun, ownRunsOnOpenGraph, surfaces],
  );

  const onRun = React.useCallback(
    (group: CanvasGraphGroup) => {
      if (!canRunGroup(group)) return;
      runGraph({ definitionKey, groupId: group.id, nodeIds: group.nodeIds });
    },
    [canRunGroup, definitionKey, runGraph],
  );

  const activeId = active?.id ?? null;
  const namedGraphs = React.useMemo(() => {
    if (!projection?.summaries.size) return NO_NAMED_GRAPHS;
    const graphCards = new Map<string, NamedGraphPresentation>();
    for (const group of groups) {
      const summary = projection.summaries.get(group.id);
      if (!summary) continue;
      graphCards.set(group.id, {
        collapsed: collapsed.has(group.id),
        active: activeId === group.id,
        isolated: isolated === group.id,
        canRun: canRunGroup(group) && summary.steps > 0,
        canCopyLink: Boolean(copyLink),
        summary,
        onRun: () => onRun(group),
        onToggleIsolate: () => onToggleIsolate(group),
        onToggleCollapsed: () => onToggleCollapsed(group),
        onCopyLink: () => copyLink?.(group.id),
        portTypeLabel: (port) => portLabel(port, artifactTypes),
      });
    }
    return graphCards;
  }, [
    activeId,
    artifactTypes,
    canRunGroup,
    collapsed,
    copyLink,
    groups,
    isolated,
    onRun,
    onToggleCollapsed,
    onToggleIsolate,
    projection,
  ]);

  const nameSelection = (title: string, ids: readonly string[]) => {
    if (!canEdit || !title.trim() || !ids.length) return;
    const membership = new Set(ids);
    const anchor = scene?.cards.find((card) => membership.has(card.id));
    const position = anchor
      ? cellToWorldOrigin(anchor.col, anchor.row)
      : { x: 0, y: 0 };
    const frame = createAnnotationNode("section", position);
    frame.data.title = title.trim();
    if (commit((current) => placeAnnotation(current, frame, ids))) {
      selection.clearWorkflowSelection();
      showAll();
    }
  };

  const controls: CanvasGraphsControls = {
    groups,
    selectedIds: foreground,
    canRun: canRunGroup,
    activeId,
    collapsedIds: collapsed,
    hiddenIds: hidden,
    isolatedId: isolatedGroup?.id ?? null,
    onFocus(group) {
      update({ type: "focus", id: group.id });
      focus(group);
    },
    onNameSelection: (name) => nameSelection(name, foreground),
    onRename(group, name) {
      if (!canEdit || !name.trim()) return;
      if (group.kind !== "named") {
        nameSelection(name, group.nodeIds);
        return;
      }
      commit((current) => ({
        ...current,
        annotations: current.annotations.map((frame) =>
          frame.id === group.id
            ? { ...frame, data: { ...frame.data, title: name.trim() } }
            : frame,
        ),
      }));
    },
    onRun,
    onToggleCollapsed,
    onToggleIsolate,
    ...(canEdit && reuseAsStep
      ? {
          onReuseAsStep(group: CanvasGraphGroup) {
            if (group.kind === "named") reuseAsStep(group.id);
          },
        }
      : {}),
    onToggleHidden(group) {
      if (!hidden.has(group.id)) selectOnly({});
      update({ type: "hide", id: group.id });
    },
    onDissolve(group) {
      if (!canEdit || group.kind !== "named") return;
      if (
        commit((current) => ({
          ...current,
          annotations: current.annotations.filter(
            (frame) => frame.id !== group.id,
          ),
        }))
      )
        showAll();
    },
    onChangeMembers(group, action) {
      if (!canEdit || group.kind !== "named" || !foreground.length) return;
      if (
        commit((current) => ({
          ...current,
          annotations: changeGraphMembers(
            current.annotations,
            group.id,
            foreground,
            action,
          ),
        }))
      )
        showAll();
    },
  };
  return {
    controls,
    title: active?.kind === "loose" ? null : (active?.title ?? null),
    activeGraph: active?.kind === "loose" ? null : active,
    visibleGraph: projection?.graph,
    scope,
    selectedIds,
    selectedPipeIds,
    selectAll,
    mutedCardIds,
    namedGraphs,
    reveal,
    showAll: hidden.size || isolatedGroup ? showAll : undefined,
  };
}
