"use client";

import * as React from "react";

import type { CollaborativeHead } from "@/lib/api";
import { t } from "@/lib/i18n";

import type { CellCanvasHandle } from "../cell-canvas/CellCanvas";
import {
  nextSharedViewStep,
  parseSharedView,
  sharedViewHref,
  type SharedView,
  type SharedViewStep,
} from "./shared-view-link";

const NO_VIEW: SharedView = { graphId: null, camera: null };
const DONE: SharedViewStep = { kind: "done" };

interface SharedViewLinkOptions {
  readonly canvas: CellCanvasHandle | null;
  readonly projectId: string | null;
  readonly projectHead: CollaborativeHead | null;
  readonly openGraphId: string | null;
  /** A Graph is being fetched; its arrival refits the camera. */
  readonly loading: boolean;
  readonly openGraph: (graphId: string) => void;
  /** Who can open a copied link: the notice names the Workspace (R10, T1). */
  readonly workspaceName: string;
  /**
   * Hands the link over when the clipboard cannot take it (a plain-HTTP LAN
   * origin, or a refused write): the frame shows `CopyLinkDialog`.
   */
  readonly onManualCopy: (href: string) => void;
  readonly notify: (toast: {
    title: string;
    description?: string;
    type: "success" | "error";
  }) => void;
}

/**
 * Opens the Graph and camera a shared link names, keeps `?graph=` in the
 * address bar true to the Graph on screen, and copies a link to the current
 * view. The address is rewritten in place, never pushed: switching Graphs
 * inside a Project is not a step in browser history.
 */
export function useSharedViewLink({
  canvas,
  projectId,
  projectHead,
  openGraphId,
  loading,
  openGraph,
  workspaceName,
  onManualCopy,
  notify,
}: SharedViewLinkOptions): { copyViewLink: (() => void) | null } {
  // The link is read once: the Workbench outlives moves between Projects, and
  // only the Project it was opened on is the one the link names.
  const [arrival] = React.useState(() => ({
    projectId,
    view:
      typeof window === "undefined"
        ? NO_VIEW
        : parseSharedView(new URLSearchParams(window.location.search)),
  }));
  const [arrived, setArrived] = React.useState(false);
  const openRequestedRef = React.useRef<string | null>(null);
  const missingReportedRef = React.useRef(false);

  const headIsThisProject =
    projectHead !== null && projectHead.project_id === projectId;
  const projectGraphIds = React.useMemo(
    () =>
      headIsThisProject
        ? projectHead.document.graphs.map((graph) => graph.id)
        : null,
    [headIsThisProject, projectHead],
  );

  const step: SharedViewStep =
    arrived || projectId !== arrival.projectId
      ? DONE
      : nextSharedViewStep(arrival.view, {
          openGraphId,
          projectGraphIds,
          loading,
        });
  const settled = step.kind === "done";
  // A graph-only link is consumed as soon as its definition is on screen.
  // A later manual switch must never send the person back to the arrival URL.
  if (
    !arrived &&
    settled &&
    arrival.view.graphId === openGraphId &&
    openGraphId !== null
  ) {
    setArrived(true);
  }
  const missingGraph =
    settled &&
    !arrived &&
    projectId === arrival.projectId &&
    arrival.view.graphId !== null &&
    projectGraphIds !== null &&
    !projectGraphIds.includes(arrival.view.graphId);

  const openTarget = step.kind === "open" ? step.graphId : null;
  React.useEffect(() => {
    if (openTarget === null || openRequestedRef.current === openTarget) return;
    openRequestedRef.current = openTarget;
    openGraph(openTarget);
  }, [openGraph, openTarget]);

  const camera = step.kind === "look" ? step.camera : null;
  React.useEffect(() => {
    if (camera === null || canvas === null) return;
    // After the refit a Graph's arrival schedules, which runs first.
    const frame = window.requestAnimationFrame(() => {
      canvas.viewAt(camera.x, camera.y, camera.zoom);
      setArrived(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [camera, canvas]);

  React.useEffect(() => {
    if (!missingGraph || missingReportedRef.current) return;
    missingReportedRef.current = true;
    notify({
      title: "That graph is no longer in this project",
      description: "Showing the project's first graph instead.",
      type: "error",
    });
  }, [missingGraph, notify]);

  React.useEffect(() => {
    if (!settled || openGraphId === null) return;
    if (!projectGraphIds?.includes(openGraphId)) return;
    const href = sharedViewHref(window.location.href, openGraphId, null);
    if (href === window.location.href) return;
    window.history.replaceState(null, "", href);
  }, [openGraphId, projectGraphIds, settled]);

  const copyViewLink = React.useCallback(() => {
    if (canvas === null || openGraphId === null) return;
    const href = sharedViewHref(
      window.location.href,
      openGraphId,
      canvas.viewCenter(),
    );
    // A plain-HTTP LAN origin has no async clipboard; hand the link over instead.
    if (!navigator.clipboard) {
      onManualCopy(href);
      return;
    }
    navigator.clipboard.writeText(href).then(
      () =>
        notify({
          title: t("project.link.copied", { workspace: workspaceName }),
          type: "success",
        }),
      () => onManualCopy(href),
    );
  }, [canvas, notify, onManualCopy, openGraphId, workspaceName]);

  const canCopy = canvas !== null && projectId !== null && openGraphId !== null;
  return { copyViewLink: canCopy ? copyViewLink : null };
}
