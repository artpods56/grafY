"use client";

import * as React from "react";
import { t } from "@/lib/i18n";
import {
  formatArtifactTypeContract,
  type ArtifactTypeCatalog,
} from "../../artifacts/artifact-type-label";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { NamedGraphPresentation } from "../../cell-canvas/named-graph-presentation";
import { projectNamedGraphs } from "../../cell-canvas/named-graph-projection";
import { DEFAULT_CANVAS_COLOR } from "../../authoring/annotations";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import { graphDeleteRefusal } from "../../authoring/project-graphs";
import { createUuid } from "../../authoring/uuid";
import type { CanvasFitViewOptions, WorkflowEdge } from "../../authoring/types";
import type { CanvasSelectionCommands } from "../../authoring/workbench-canvas-selection";
import { canvasMemberRefs } from "../../cell-canvas/cell-document-adapter";
import { frameCardId } from "../../cell-canvas/graph-frame-cards";
import type { CellGraph, CellPort } from "../../cell-canvas/cell-model";
import {
  activeCanvasGraph,
  canvasGraphs,
  type CanvasGraphGroup,
  type CanvasGraphsControls,
} from "../panels/steps/canvas-graphs";
import { partitionCellSelection } from "../workbench-cell-canvas";
import type { OwnRunState } from "../../execution/useRunExecution";
import { ownRunForTargets } from "../run/run-button-model";
import type { CanvasRunTarget } from "../run/run-launch-types";
import { GRAPH_FOCUS } from "./fit-obstacles";
import { groupCards, visibleCanvasGraph } from "./canvas-graph-members";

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
  readonly selection: CanvasSelectionCommands;
  readonly selectedIds: readonly string[];
  readonly selectedPipeIds: ReadonlySet<string>;
  readonly scene: CellGraph | undefined;
  readonly fit: (options: CanvasFitViewOptions) => void;
  readonly canEdit: boolean;
  readonly canRun: boolean;
  readonly ownRuns: readonly OwnRunState[];
  readonly runGraph: (target: CanvasRunTarget) => void;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly tidyGraph: (graphId: string) => void;
  readonly deleteGraph: (graphId: string) => void;
  readonly showStep: (nodeId: string) => void;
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

function namedGroupsOf(document: AuthoredGraphDocument) {
  return document.graphs.map((graph) => {
    const nodeIds = document.nodes
      .filter((node) => node.graph_id === graph.id)
      .map((node) => node.id);
    const memberIds = [
      ...nodeIds,
      ...document.cards
        .filter((card) => card.graph_id === graph.id)
        .map((card) => card.id),
      ...document.notes
        .filter((note) => note.graph_id === graph.id)
        .map((note) => note.id),
    ];
    return {
      id: graph.id,
      title: graph.name.trim() || t("graph.untitled"),
      nodeIds,
      memberIds,
    };
  });
}

export function useCanvasGraphs({
  definitionKey,
  document,
  edges,
  selection,
  selectedIds: heldIds,
  selectedPipeIds: heldPipes,
  scene,
  surfaces = NO_SURFACES,
  artifactTypes = null,
  copyLink,
  linkTarget,
  onMissingGraph,
  fit,
  canEdit,
  canRun,
  ownRuns,
  runGraph,
  applyAuthoringCommands,
  tidyGraph,
  deleteGraph,
  showStep,
}: CanvasGraphsInput) {
  const groups = React.useMemo(() => {
    return canvasGraphs(document.nodes, edges, namedGroupsOf(document));
  }, [document, edges]);
  const [visibility, update] = React.useReducer(
    changeGraphVisibility,
    definitionKey,
    allGraphsVisible,
  );
  if (visibility.definitionKey !== definitionKey)
    update({ type: "reset", definitionKey });
  const { hidden, isolated, collapsed } = visibility;
  const projection = React.useMemo(() => {
    if (!scene) return;
    const projected = projectNamedGraphs(scene, surfaces, collapsed);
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
  const scope = React.useMemo(() => {
    const graph = projection?.graph;
    const cards = graph?.cards.filter(({ id }) => !mutedCardIds.has(id)) ?? [];
    const cardIds = new Set(cards.map(({ id }) => id));
    const pipeIds = new Set<string>();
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
      ),
    );
  const active = isolatedGroup ?? activeCanvasGraph(groups, selectedIds);
  const frames = new Set(document.graphs.map((graph) => frameCardId(graph.id)));
  const foreground = selectedIds.filter((id) => !frames.has(id));
  const showAll = React.useCallback(() => update({ type: "showAll" }), []);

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
      const ids =
        group.kind === "named" ? [frameCardId(group.id)] : group.nodeIds;
      if (group.kind === "named") selectOnly({ graphIds: [group.id] });
      else selectOnly({ nodeIds: ids });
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
      const graphId = group.kind === "named" ? group.id : null;
      return targets.size > 0 && !ownRunForTargets(ownRuns, targets, graphId);
    },
    [canRun, ownRuns, surfaces],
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
      if (group.kind !== "named") continue;
      const summary = projection.summaries.get(group.id);
      if (!summary) continue;
      const refusal = graphDeleteRefusal(document, group.id);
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
        onHide: () => {
          if (!hidden.has(group.id)) selectOnly({});
          update({ type: "hide", id: group.id });
        },
        onTidyUp: canEdit ? () => tidyGraph(group.id) : undefined,
        onRename: canEdit
          ? (name) => {
              if (!name.trim()) return;
              applyAuthoringCommands([
                { kind: "rename_graph", graph_id: group.id, name: name.trim() },
              ]);
            }
          : undefined,
        onColorChange: canEdit
          ? (color) =>
              applyAuthoringCommands([
                {
                  kind: "update_graph_style",
                  graph_id: group.id,
                  color,
                },
              ])
          : undefined,
        onDissolve: canEdit
          ? () => {
              if (refusal) return;
              applyAuthoringCommands([
                { kind: "dissolve_graph", graph_id: group.id },
              ]);
              showAll();
            }
          : undefined,
        onDelete: canEdit
          ? () => {
              if (refusal) return;
              deleteGraph(group.id);
            }
          : undefined,
        deleteRefusal: refusal,
        onShowStep: showStep,
        portTypeLabel: (port) => portLabel(port, artifactTypes),
      });
    }
    return graphCards;
  }, [
    activeId,
    applyAuthoringCommands,
    artifactTypes,
    canEdit,
    canRunGroup,
    collapsed,
    copyLink,
    deleteGraph,
    document,
    groups,
    hidden,
    isolated,
    onRun,
    onToggleCollapsed,
    onToggleIsolate,
    projection,
    selectOnly,
    showAll,
    showStep,
    tidyGraph,
  ]);

  const nameSelection = (title: string, ids: readonly string[]) => {
    if (!canEdit || !title.trim() || !ids.length) return;
    const members = canvasMemberRefs(document, ids);
    if (!members.length) return;
    const graphId = createUuid();
    applyAuthoringCommands([
      {
        kind: "create_graph",
        graph: {
          id: graphId,
          name: title.trim(),
          color: DEFAULT_CANVAS_COLOR,
          empty_position: null,
        },
        members,
      },
    ]);
    selectOnly({ graphIds: [graphId] });
    showAll();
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
      applyAuthoringCommands([
        { kind: "rename_graph", graph_id: group.id, name: name.trim() },
      ]);
    },
    onRun,
    onToggleCollapsed,
    onToggleIsolate,
    onToggleHidden(group) {
      if (!hidden.has(group.id)) selectOnly({});
      update({ type: "hide", id: group.id });
    },
    onDissolve(group) {
      if (!canEdit || group.kind !== "named") return;
      if (graphDeleteRefusal(document, group.id)) return;
      applyAuthoringCommands([{ kind: "dissolve_graph", graph_id: group.id }]);
      showAll();
    },
    onChangeMembers(group, action) {
      if (!canEdit || group.kind !== "named" || !foreground.length) return;
      const members = canvasMemberRefs(document, foreground);
      if (!members.length) return;
      applyAuthoringCommands([
        {
          kind: "assign_to_graph",
          graph_id: action === "add" ? group.id : null,
          members,
        },
      ]);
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
