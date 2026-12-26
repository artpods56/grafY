"use client";

import * as React from "react";

import type { CollaborativeHead } from "@/lib/api";
import { t } from "@/lib/i18n";

import type { CellCanvasHandle } from "../cell-canvas/CellCanvas";
import {
  projectViewEntries,
  resolveProjectView,
  type ProjectViewMode,
  type ProjectViewTarget,
} from "./project-views";
import type { SavedPresentationView } from "./stage/stage-views-adapter";
import {
  namedGraphHref,
  nextSharedViewStep,
  parseSharedView,
  savedProjectViewHref,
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
  readonly canvasReady: boolean;
  readonly savedViews: readonly SavedPresentationView[];
  readonly requestedGraphId: string | null;
  readonly requestedViewId: string | null;
  readonly useMode: boolean;
  /** The Project canvas is still arriving. */
  readonly loading: boolean;
  readonly focusGraph: (graphId: string) => void;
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
 * Camera links are consumed once. Saved View links can change within a
 * mounted Project through guarded navigation or the browser's Back button.
 */
export function useSharedViewLink({
  canvas,
  projectId,
  projectHead,
  canvasReady,
  savedViews,
  requestedGraphId,
  requestedViewId,
  useMode,
  loading,
  focusGraph,
  workspaceName,
  onManualCopy,
  notify,
}: SharedViewLinkOptions) {
  const hasSavedViewRoute = requestedViewId !== null || useMode;
  const [arrival] = React.useState(() => ({
    projectId,
    view:
      typeof window === "undefined"
        ? NO_VIEW
        : parseSharedView(new URLSearchParams(window.location.search)),
  }));
  const [arrived, setArrived] = React.useState(hasSavedViewRoute);
  const focusRequestedRef = React.useRef<string | null>(null);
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
  const projectViews = React.useMemo(
    () => (headIsThisProject ? projectViewEntries(savedViews) : []),
    [headIsThisProject, savedViews],
  );
  const { viewStatus, viewTarget } = resolveProjectView({
    projectViews: headIsThisProject ? projectViews : null,
    requestedViewId,
    useMode,
    loading,
  });

  const step: SharedViewStep =
    arrived || hasSavedViewRoute || projectId !== arrival.projectId
      ? DONE
      : nextSharedViewStep(arrival.view, {
          canvasReady,
          projectGraphIds,
          loading,
        });
  const settled = step.kind === "done";
  if (!arrived && (hasSavedViewRoute || (settled && canvasReady))) {
    setArrived(true);
  }
  const missingGraph =
    settled &&
    !arrived &&
    projectId === arrival.projectId &&
    arrival.view.graphId !== null &&
    projectGraphIds !== null &&
    !projectGraphIds.includes(arrival.view.graphId);

  const focusTarget = step.kind === "focus" ? step.graphId : null;
  React.useEffect(() => {
    if (focusTarget === null || focusRequestedRef.current === focusTarget)
      return;
    focusRequestedRef.current = focusTarget;
    focusGraph(focusTarget);
    setArrived(true);
  }, [focusGraph, focusTarget]);

  const camera = step.kind === "look" ? step.camera : null;
  React.useEffect(() => {
    if (camera === null || canvas === null) return;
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
      description: "Showing the whole canvas instead.",
      type: "error",
    });
  }, [missingGraph, notify]);

  const projectViewHref = React.useCallback(
    (target: ProjectViewTarget, mode: ProjectViewMode) =>
      savedProjectViewHref(window.location.href, target, mode),
    [],
  );
  const copyLink = React.useCallback(
    (href: string) => {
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
    },
    [notify, onManualCopy, workspaceName],
  );
  const copyUseLink = React.useCallback(
    (target: ProjectViewTarget) => copyLink(projectViewHref(target, "use")),
    [copyLink, projectViewHref],
  );
  const copyNamedGraphLink = React.useCallback(
    (id: string) => {
      if (!projectId) return;
      copyLink(namedGraphHref(window.location.href, id));
    },
    [copyLink, projectId],
  );

  const copyViewLink = React.useCallback(() => {
    if (viewTarget && viewStatus === "ready") {
      copyUseLink(viewTarget);
      return;
    }
    if (!canvas || projectId === null || hasSavedViewRoute) return;
    copyLink(sharedViewHref(window.location.href, "", canvas.viewCenter()));
  }, [
    canvas,
    copyLink,
    copyUseLink,
    hasSavedViewRoute,
    projectId,
    viewStatus,
    viewTarget,
  ]);
  const canCopy =
    projectId !== null &&
    (hasSavedViewRoute ? viewStatus === "ready" : canvas !== null);
  return {
    projectViews,
    viewTarget,
    viewStatus,
    copyUseLink,
    projectViewHref,
    copyViewLink: canCopy ? copyViewLink : null,
    copyNamedGraphLink:
      canCopy && !hasSavedViewRoute ? copyNamedGraphLink : null,
    namedGraphTarget:
      !hasSavedViewRoute && arrival.projectId === projectId
        ? (arrival.view.graphId ?? requestedGraphId)
        : requestedGraphId,
  };
}
