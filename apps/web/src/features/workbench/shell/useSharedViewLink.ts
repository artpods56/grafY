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
  readonly openGraphId: string | null;
  readonly savedViews: readonly SavedPresentationView[];
  readonly canSwitchGraph: boolean;
  readonly requestedGraphId: string | null;
  readonly requestedViewId: string | null;
  readonly useMode: boolean;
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
 * Camera links are consumed once. Saved View links can change within a
 * mounted Project through guarded navigation or the browser's Back button.
 */
export function useSharedViewLink({
  canvas,
  projectId,
  projectHead,
  openGraphId,
  savedViews,
  canSwitchGraph,
  requestedGraphId,
  requestedViewId,
  useMode,
  loading,
  openGraph,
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
  const projectViews = React.useMemo(
    () =>
      headIsThisProject
        ? projectViewEntries(
            projectHead.document.graphs,
            openGraphId,
            savedViews,
          )
        : [],
    [headIsThisProject, projectHead, openGraphId, savedViews],
  );
  const { viewStatus, viewTarget } = resolveProjectView({
    projectViews: headIsThisProject ? projectViews : null,
    requestedGraphId,
    requestedViewId,
    useMode,
    loading,
    openGraphId,
  });
  const request = JSON.stringify([
    projectId,
    requestedGraphId,
    requestedViewId,
    useMode,
  ]);
  const handledView = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (viewStatus !== "pending") {
      handledView.current = viewStatus === "ready" ? request : null;
      return;
    }
    if (
      !viewTarget ||
      !openGraphId ||
      !canSwitchGraph ||
      handledView.current === request
    )
      return;
    handledView.current = request;
    openGraph(viewTarget.graphId);
  }, [canSwitchGraph, openGraph, openGraphId, request, viewStatus, viewTarget]);

  const step: SharedViewStep =
    arrived || hasSavedViewRoute || projectId !== arrival.projectId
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
    (hasSavedViewRoute ||
      (settled && arrival.view.graphId === openGraphId && openGraphId !== null))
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
    // Resolving against another definition or reporting an invalid link must
    // never rewrite its owner to the initially open canvas.
    if (viewStatus !== "none" && viewStatus !== "ready") return;
    if (!projectGraphIds?.includes(openGraphId)) return;
    const href = sharedViewHref(window.location.href, openGraphId, null);
    if (href === window.location.href) return;
    window.history.replaceState(null, "", href);
  }, [openGraphId, projectGraphIds, settled, viewStatus]);

  const projectViewHref = React.useCallback(
    (target: ProjectViewTarget, mode: ProjectViewMode) =>
      savedProjectViewHref(window.location.href, target, mode),
    [],
  );
  const copyLink = React.useCallback(
    (href: string) => {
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
    },
    [notify, onManualCopy, workspaceName],
  );
  const copyUseLink = React.useCallback(
    (target: ProjectViewTarget) => copyLink(projectViewHref(target, "use")),
    [copyLink, projectViewHref],
  );
  const copyNamedGraphLink = React.useCallback(
    (id: string) => {
      if (!openGraphId || !projectId) return;
      copyLink(namedGraphHref(window.location.href, openGraphId, id));
    },
    [copyLink, openGraphId, projectId],
  );

  const copyViewLink = React.useCallback(() => {
    if (viewTarget && viewStatus === "ready") {
      copyUseLink(viewTarget);
      return;
    }
    if (!canvas || openGraphId === null || hasSavedViewRoute) return;
    copyLink(
      sharedViewHref(window.location.href, openGraphId, canvas.viewCenter()),
    );
  }, [
    canvas,
    copyLink,
    copyUseLink,
    hasSavedViewRoute,
    openGraphId,
    viewStatus,
    viewTarget,
  ]);
  const canCopy =
    projectId !== null &&
    openGraphId !== null &&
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
      !hasSavedViewRoute &&
      arrival.projectId === projectId &&
      arrival.view.graphId === openGraphId
        ? arrival.view.namedGraphId
        : null,
  };
}
