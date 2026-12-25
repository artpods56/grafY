"use client";

import * as React from "react";

import type { CanvasGraph, CanvasNode } from "@/lib/api";
import { formatList, t } from "@/lib/i18n";

import {
  graphCallerLabel,
  graphDeleteCallers,
} from "../../authoring/project-graphs";

/** One call on the way into the Graph the canvas is looking at. */
export interface CallTrailEntry {
  readonly graphId: string | null;
  readonly nodeId: string;
  readonly name: string;
}

export function callTrailFromPath(
  nodes: readonly Pick<CanvasNode, "id" | "graph_id">[],
  graphs: readonly Pick<CanvasGraph, "id" | "name">[],
  callPath: readonly string[],
): CallTrailEntry[] {
  return callPath.flatMap((nodeId) => {
    const node = nodes.find((candidate) => candidate.id === nodeId);
    if (!node) return [];
    const graph = graphs.find((candidate) => candidate.id === node.graph_id);
    return [
      {
        nodeId,
        graphId: node.graph_id ?? null,
        name: graph?.name ?? "",
      },
    ];
  });
}

/** The one call step selected on the canvas, if exactly one is. */
export interface SelectedCall {
  readonly nodeId: string;
  readonly calleeGraphId: string;
  readonly calleeName: string;
}

export interface UseGraphMenuOptions {
  readonly graphs: readonly CanvasGraph[];
  readonly nodes: readonly CanvasNode[];
  readonly activeName?: string | null;
  readonly showGraphs?: () => void;
  readonly showAll?: () => void;
  readonly openGraphId: string | null;
  /** Graphs can be added, renamed, duplicated and deleted now. */
  readonly canEdit: boolean;
  /** Another Graph can be opened now: every edit confirmed. */
  readonly canSwitch: boolean;
  readonly selectedCall: SelectedCall | null;
  /** The Graphs this view was reached through, outermost first. */
  readonly callTrail: readonly CallTrailEntry[];
  readonly addGraph: () => void;
  readonly renameGraph: (graphId: string, name: string) => void;
  readonly duplicateGraph: (graphId: string) => void;
  readonly removeGraph: (graphId: string) => void;
  readonly openGraph: (graphId: string) => void;
  readonly openCall: (nodeId: string, calleeGraphId: string) => void;
  readonly backFromCall: () => void;
}

/** The dialog the Graph menu has open, if any. */
export type GraphMenuDialog =
  | { readonly kind: "rename"; readonly graphId: string; readonly name: string }
  | { readonly kind: "delete"; readonly graphId: string; readonly name: string }
  | { readonly kind: "refused"; readonly message: string };

export interface GraphMenuModel {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly graphs: readonly CanvasGraph[];
  readonly nodes: readonly CanvasNode[];
  readonly openGraph: CanvasGraph | null;
  /** The named region selected on the canvas, or the open Graph. */
  readonly breadcrumb: string;
  readonly showGraphs?: () => void;
  readonly showAll?: () => void;
  readonly triggerLabel: string;
  readonly canEdit: boolean;
  readonly canDelete: boolean;
  readonly canSwitch: boolean;
  /** Why switching is refused now, or null. */
  readonly blockedReason: string | null;
  /** "Back to {caller}" when the open Graph was reached through a call. */
  readonly backLabel: string | null;
  /** The trail spelled out, "Called from Main › Report", from two calls deep. */
  readonly trailText: string | null;
  /** "Open called graph “{name}”" with one call step selected. */
  readonly openCallLabel: string | null;
  readonly dialog: GraphMenuDialog | null;
  readonly switchTo: (graphId: string) => void;
  readonly add: () => void;
  /** These act on the open Graph, or on `graphId` (a row's ⋯ in the menu). */
  readonly duplicate: (graphId?: string) => void;
  readonly requestRename: (graphId?: string) => void;
  readonly requestDelete: (graphId?: string) => void;
  readonly openSelectedCall: () => void;
  readonly back: () => void;
  readonly closeDialog: () => void;
  readonly confirmRename: (name: string) => void;
  readonly confirmDelete: () => void;
}

/**
 * The Graph menu's state and verbs (§4 F3): the Project's Graphs, the call
 * navigation the old floating switcher offered (open the called Graph, go back
 * to the caller, the trail) and the kit dialogs that replace `window.prompt`
 * and `window.confirm`. It owns no Graph state and sends no command of its
 * own: the sync hook stays the only writer of the Project.
 */
export function useGraphMenu({
  graphs,
  nodes,
  activeName,
  showAll,
  showGraphs,
  openGraphId,
  canEdit: canEditDefinitions,
  canSwitch,
  selectedCall,
  callTrail,
  addGraph,
  renameGraph,
  duplicateGraph,
  removeGraph,
  openGraph: openGraphById,
  openCall,
  backFromCall,
}: UseGraphMenuOptions): GraphMenuModel {
  const canEdit = canEditDefinitions && canSwitch;
  const [open, setOpen] = React.useState(false);
  const [dialog, setDialog] = React.useState<GraphMenuDialog | null>(null);
  const openGraph = graphs.find((graph) => graph.id === openGraphId) ?? null;
  const name = openGraph?.name ?? t("mode.canvas");
  const breadcrumb = activeName ?? name;
  const canDelete = canEdit;

  const backTo = callTrail.at(-1);
  // A caller can be renamed while its callee is open.
  const callerName = (entry: CallTrailEntry) =>
    graphs.find((graph) => graph.id === entry.graphId)?.name ?? entry.name;
  const trailText =
    callTrail.length >= 2
      ? t("graph.trail", {
          trail: [...callTrail.map(callerName), name].join(" › "),
        })
      : null;

  const graphFor = (graphId?: string) =>
    graphId === undefined
      ? openGraph
      : (graphs.find((graph) => graph.id === graphId) ?? null);

  const requestDelete = (graphId?: string) => {
    const target = graphFor(graphId);
    if (!target || !canDelete) return;
    const callers = graphDeleteCallers({ graphs, nodes }, target.id);
    if (callers.length > 0) {
      setDialog({
        kind: "refused",
        message: t("graph.delete.refused", {
          name: target.name,
          callers: formatList(callers.map(graphCallerLabel)),
        }),
      });
      return;
    }
    setDialog({ kind: "delete", graphId: target.id, name: target.name });
  };

  return {
    open,
    setOpen,
    graphs,
    nodes,
    openGraph,
    breadcrumb,
    showGraphs,
    showAll,
    triggerLabel: t("graph.trigger", { name: breadcrumb }),
    canEdit,
    canDelete,
    canSwitch,
    blockedReason: canSwitch ? null : t("graph.switch.blocked"),
    backLabel: backTo ? t("graph.back", { caller: callerName(backTo) }) : null,
    trailText,
    openCallLabel: selectedCall
      ? t("graph.openCallNamed", { name: selectedCall.calleeName })
      : null,
    dialog,
    switchTo: (graphId) => {
      if (!canSwitch) return;
      openGraphById(graphId);
    },
    add: () => {
      if (canEdit) addGraph();
    },
    duplicate: (graphId) => {
      const target = graphFor(graphId);
      if (canEdit && target) duplicateGraph(target.id);
    },
    requestRename: (graphId) => {
      const target = graphFor(graphId);
      if (!canEdit || !target) return;
      setDialog({ kind: "rename", graphId: target.id, name: target.name });
    },
    requestDelete,
    openSelectedCall: () => {
      if (selectedCall && canSwitch) {
        openCall(selectedCall.nodeId, selectedCall.calleeGraphId);
      }
    },
    back: () => {
      if (backTo && canSwitch) backFromCall();
    },
    closeDialog: () => setDialog(null),
    confirmRename: (nextName) => {
      if (!canEdit || dialog?.kind !== "rename") return;
      setDialog(null);
      renameGraph(dialog.graphId, nextName);
    },
    confirmDelete: () => {
      if (!canDelete || dialog?.kind !== "delete") return;
      setDialog(null);
      removeGraph(dialog.graphId);
    },
  };
}
