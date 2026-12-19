"use client";

import * as React from "react";
import { t } from "@/lib/i18n";
import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { createAnnotationNode } from "../../authoring/annotations";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import type { CanvasFitViewOptions, WorkflowEdge } from "../../authoring/types";
import type { CanvasSelectionCommands } from "../../authoring/workbench-canvas-selection";
import {
  cellToWorldOrigin,
  type CellGraph,
} from "../../cell-canvas/cell-model";
import {
  activeCanvasGraph,
  canvasGraphs,
  type CanvasGraphGroup,
  type CanvasGraphsControls,
} from "../panels/steps/canvas-graphs";
import type { useArtifactViewerCommands } from "../workbench-artifact-viewers";
import {
  changeGraphMembers,
  placeAnnotation,
  visibleCanvasGraph,
} from "./canvas-graph-members";

interface CanvasGraphsInput {
  readonly definitionId: string | null;
  readonly document: AuthoredGraphDocument;
  readonly edges: readonly WorkflowEdge[];
  readonly presentation: ArtifactViewerCanvasState;
  readonly selection: CanvasSelectionCommands;
  readonly selectedIds: readonly string[];
  readonly scene: CellGraph | undefined;
  readonly commit: ReturnType<
    typeof useArtifactViewerCommands
  >["commitArtifactViewers"];
  readonly fit: (options: CanvasFitViewOptions) => void;
  readonly canEdit: boolean;
  readonly canRun: boolean;
  readonly runSteps: (ids: readonly string[]) => void;
}

const ALL = { hidden: new Set<string>(), isolated: null as string | null };

export function useCanvasGraphs({
  definitionId,
  document,
  edges,
  presentation,
  selection,
  selectedIds,
  scene,
  commit,
  fit,
  canEdit,
  canRun,
  runSteps,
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
  const [visibility, setVisibility] = React.useState({ definitionId, ...ALL });
  // Two definitions may contain copies with identical card and frame ids.
  if (visibility.definitionId !== definitionId) {
    setVisibility({ definitionId, ...ALL });
  }
  const { hidden, isolated } = visibility;
  const shown = React.useMemo(
    () => scene && visibleCanvasGraph(scene, groups, hidden, isolated),
    [groups, hidden, isolated, scene],
  );
  const isolatedGroup = groups.find((group) => group.id === isolated);
  const active =
    activeCanvasGraph(groups, selectedIds) ??
    (selectedIds.length === 0 ? isolatedGroup : null);
  const frames = new Set(
    annotations.filter((a) => a.data.kind === "section").map((a) => a.id),
  );
  const foreground = selectedIds.filter((id) => !frames.has(id));
  const showAll = React.useCallback(() => {
    setVisibility({ definitionId, ...ALL });
  }, [definitionId]);

  // A click in Data, Runs or the outline must be able to reveal a hidden card.
  const reveal = React.useCallback(
    (id: string) => {
      if (shown === scene || shown?.cards.some((card) => card.id === id))
        return;
      showAll();
    },
    [scene, shown, showAll],
  );

  const focus = (group: CanvasGraphGroup) => {
    const ids = group.kind === "named" ? [group.id] : group.nodeIds;
    if (group.kind === "named") selection.selectOnly({ annotationIds: ids });
    else selection.selectOnly({ nodeIds: ids });
    // The local visibility change has to reach the canvas before it can fit.
    requestAnimationFrame(() =>
      fit({
        nodes: ids.map((id) => ({ id })),
        padding: 0.22,
        maxZoom: 1.15,
        glide: true,
      }),
    );
  };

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
    canRun,
    activeId: active?.id ?? null,
    hiddenIds: hidden,
    isolatedId: isolatedGroup?.id ?? null,
    onFocus(group) {
      if (hidden.has(group.id) || (isolated && isolated !== group.id)) {
        const next = new Set(hidden);
        next.delete(group.id);
        setVisibility({ definitionId, hidden: next, isolated: null });
      }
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
    onRun(group) {
      if (canRun && group.nodeIds.length) runSteps(group.nodeIds);
    },
    onToggleHidden(group) {
      const next = new Set(hidden);
      if (!next.delete(group.id)) {
        next.add(group.id);
        selection.selectOnly({});
      }
      setVisibility({ definitionId, hidden: next, isolated: null });
    },
    onToggleIsolate(group) {
      if (isolated === group.id) {
        setVisibility({ definitionId, hidden, isolated: null });
        return;
      }
      const next = new Set(hidden);
      next.delete(group.id);
      setVisibility({ definitionId, hidden: next, isolated: group.id });
      focus(group);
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
    visibleGraph: shown,
    reveal,
    showAll: shown === scene ? undefined : showAll,
  };
}
