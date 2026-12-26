"use client";

import * as React from "react";
import type { ViewSnapshot } from "@/lib/api/contract";
import { getViewSession } from "@/lib/api/view-sessions";
import { t } from "@/lib/i18n";
import type { PresencePerson } from "../../collaboration";
import type { StageSession } from "../stage/useStageSession";
import type { SavedPresentationView } from "../stage/stage-views-adapter";
import {
  PRESENCE_CONTROLS_ATTR,
  type PresenceFollow,
} from "./usePresenceFollow";
import type { InspectionContext } from "../../artifacts/presentation/shared-record-edit-reducer";
import { reduceViewFollow } from "./view-follow";

interface ViewFollowOptions {
  workspaceId: string;
  projectId: string | null;
  canvasReady: boolean;
  canvas: PresenceFollow;
  stage: StageSession;
  views: readonly SavedPresentationView[];
  guard: (action: () => void) => void;
  notify: (notice: { title: string; type: string }) => void;
  closeEmpty: () => void;
}

/** View updates arrive in the room as an opaque pointer. Read the actual
 * selection only after the person asks to see this participant's work. */
export function useViewFollow({
  workspaceId,
  projectId,
  canvasReady,
  canvas,
  stage,
  views,
  guard,
  notify,
  closeEmpty,
}: ViewFollowOptions) {
  const [state, dispatch] = React.useReducer(reduceViewFollow, {
    kind: "idle",
  });
  const opening = state.kind === "opening";
  const watching = state.kind === "following";
  const snapshot =
    state.kind === "following" || state.kind === "local"
      ? state.snapshot
      : null;
  const sessionId = opening
    ? state.pointer.session_id
    : watching
      ? state.snapshot.session_id
      : null;
  const participant = sessionId
    ? canvas.people.find((p) => p.viewSession?.session_id === sessionId)
    : undefined;
  const pointer = participant?.viewSession;
  const revision = pointer?.revision;
  const targetId = opening ? state.pointer.view_id : snapshot?.view_id;
  const saved = views.find((view) => view.id === targetId);
  const showing =
    snapshot && stage.view?.id === snapshot.view_id && saved ? snapshot : null;
  const takeOver = React.useCallback(() => dispatch({ kind: "takeover" }), []);
  /**
   * The saved view `apply` just asked the Stage to open, until the Stage's
   * own state lands. Without this mark, the render where `received` has
   * landed but `stage.view` has not would read as "not showing" and leave.
   */
  const pendingOpenRef = React.useRef<string | null>(null);
  const unavailable = React.useEffectEvent(() => {
    dispatch({ kind: "leave" });
    notify({ title: t("project.presence.unavailable"), type: "info" });
  });
  const apply = React.useEffectEvent((next: ViewSnapshot) => {
    if (
      !saved ||
      next.session_id !== sessionId ||
      next.view_id !== targetId ||
      revision === undefined ||
      next.revision < revision
    )
      return;
    if (opening && stage.view?.id !== saved.id) {
      closeEmpty();
      pendingOpenRef.current = saved.id;
      stage.openSavedView(saved);
    }
    dispatch({ kind: "received", snapshot: next });
    if (next.active_pane_id) stage.activatePane(next.active_pane_id);
  });
  const applied = snapshot?.revision;
  React.useEffect(() => {
    if (!sessionId) return;
    if (!projectId || revision === undefined) {
      dispatch({ kind: "leave" });
      return;
    }
    if (!canvasReady) return;
    if (!saved) {
      unavailable();
      return;
    }
    if (applied !== undefined && applied >= revision) return;
    const controller = new AbortController();
    void getViewSession(
      workspaceId,
      projectId,
      sessionId,
      controller.signal,
    ).then(
      (next) => {
        if (!controller.signal.aborted) apply(next);
      },
      () => {
        if (!controller.signal.aborted) unavailable();
      },
    );
    return () => controller.abort();
  }, [
    sessionId,
    revision,
    workspaceId,
    projectId,
    canvasReady,
    saved,
    applied,
  ]);
  // Runs before the leave check below: the render that lands the just-opened
  // view clears the mark in the same commit, so the leave check never sees a
  // `received` snapshot whose view open is still in flight.
  React.useEffect(() => {
    if (
      stage.view?.id !== undefined &&
      stage.view?.id === pendingOpenRef.current
    ) {
      pendingOpenRef.current = null;
    }
  }, [stage.view?.id]);
  React.useEffect(() => {
    if (snapshot && !showing && pendingOpenRef.current !== snapshot.view_id) {
      dispatch({ kind: "leave" });
    }
  }, [snapshot, showing]);

  React.useEffect(() => {
    if (!watching && !opening) return;
    const onIntent = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      // The presence controls (roster, chip) switch follow targets; they are
      // not a takeover, and they sit outside the Stage but stay safe here.
      if (event.target.closest(`[${PRESENCE_CONTROLS_ATTR}]`)) return;
      if (event.target.closest("[data-stage-host], [data-view-bar]"))
        takeOver();
    };
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        (event.target instanceof Element &&
          event.target.closest("[data-base-ui-portal]"))
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        takeOver();
      } else if (
        event.key !== "Tab" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      )
        onIntent(event);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onIntent, true);
    window.addEventListener("wheel", onIntent, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onIntent, true);
      window.removeEventListener("wheel", onIntent, true);
    };
  }, [watching, opening, takeOver]);

  const liveRef = React.useRef({
    canvas,
    stage,
    views,
    notify,
    closeEmpty,
  });
  React.useLayoutEffect(() => {
    liveRef.current = {
      canvas,
      stage,
      views,
      notify,
      closeEmpty,
    };
  });

  function visit(person: PresencePerson, continuous: boolean) {
    const view = person.viewSession;
    if (!view) {
      (continuous ? canvas.follow : canvas.jumpTo)(person);
      return;
    }
    guard(() => {
      const live = liveRef.current;
      live.canvas.stop();
      dispatch({ kind: "open", pointer: view, continuous });
    });
  }

  /**
   * Reopens a decision's recorded inspection context: the saved View it names
   * opens on this Project and every pane shows the captured selection,
   * filters, viewports, and candidates locally. No follow is started, the
   * Project is not mutated, and no live tool runs.
   */
  const restoreRevision = React.useRef(0);
  function openInspection(context: InspectionContext) {
    const live = liveRef.current;
    const target = live.views.find((view) => view.id === context.view_id);
    if (!target) {
      live.notify({ title: t("project.presence.unavailable"), type: "info" });
      return;
    }
    if (live.stage.view?.id !== target.id) {
      live.closeEmpty();
      pendingOpenRef.current = target.id;
      live.stage.openSavedView(target);
    }
    if (context.active_pane_id) live.stage.activatePane(context.active_pane_id);
    dispatch({
      kind: "restore",
      snapshot: {
        session_id: "inspection-context",
        view_id: target.id,
        revision: ++restoreRevision.current,
        active_pane_id: context.active_pane_id ?? null,
        view_title: context.view_title ?? target.title,
        expires_at: "",
        panes: context.panes,
      },
    });
  }
  function restoreContext(context: InspectionContext) {
    if (!views.some((view) => view.id === context.view_id)) {
      notify({ title: t("project.presence.unavailable"), type: "info" });
      return;
    }
    const restore = () => {
      liveRef.current.canvas.stop();
      openInspection(context);
    };
    if (stage.view?.id === context.view_id) restore();
    else guard(restore);
  }
  const observation = React.useMemo(
    () =>
      showing
        ? {
            snapshot: showing,
            following: watching,
            color: watching ? participant?.color : undefined,
          }
        : null,
    [showing, watching, participant?.color],
  );
  const presence: PresenceFollow = {
    people: canvas.people,
    following: watching ? (participant ?? null) : canvas.following,
    follow: (person) => visit(person, true),
    jumpTo: (person) => visit(person, false),
    stop: watching ? takeOver : canvas.stop,
  };
  return {
    observation,
    presence,
    restoreContext,
    clearInspection: () => dispatch({ kind: "leave" }),
  };
}
