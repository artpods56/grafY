"use client";

import * as React from "react";

import {
  cellGraphBounds,
  type CellCanvasHandle,
} from "../../cell-canvas/CellCanvas";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import type { WorldBounds } from "../../cell-canvas/use-cell-viewport";
import {
  participantFocusNodeIds,
  usePresencePeople,
  type PresencePerson,
  type ProjectRoomPresenceStore,
} from "../../collaboration";

import {
  followCentre,
  IDLE_FOLLOW,
  reducePresenceFollow,
  type CameraView,
  type PresenceFollowAction,
  type PresenceFollowEffect,
} from "./presence-follow";

const GLIDE_MS = 260;
const SHOW_PADDING = 0.3;
const SHOW_MAX_ZOOM = 1.2;
/** A pointer alone is shown no smaller than this, so its surroundings read. */
const SHOW_POINT_MIN_ZOOM = 0.6;

/** Marks the presence controls, whose presses do not take the camera back. */
export const PRESENCE_CONTROLS_ATTR = "data-presence-controls";

type PresenceCamera = Pick<
  CellCanvasHandle,
  "viewAt" | "viewCenter" | "fitCards"
>;

/** The camera as this hook last left it, to notice anyone else moving it. */
interface CameraMark extends CameraView {
  readonly width: number;
  readonly height: number;
}

export interface UsePresenceFollowOptions {
  readonly store: ProjectRoomPresenceStore;
  readonly openGraphId: string | null;
  readonly camera: PresenceCamera | null;
  readonly canvasRef: React.RefObject<HTMLElement | null>;
  readonly cards: readonly CellCardModel[];
  /** Opens another Graph through the shell's own guards. */
  readonly openGraph: (graphId: string) => void;
  /** The canvas can be seen; a follow ends when it cannot. */
  readonly visible: boolean;
}

export interface PresenceFollow {
  readonly people: readonly PresencePerson[];
  readonly following: PresencePerson | null;
  readonly jumpTo: (person: PresencePerson) => void;
  readonly follow: (person: PresencePerson) => void;
  readonly stop: () => void;
}

export function usePresenceFollow({
  store,
  openGraphId,
  camera,
  canvasRef,
  cards,
  openGraph,
  visible,
}: UsePresenceFollowOptions): PresenceFollow {
  const people = usePresencePeople(store, openGraphId);
  const [state, setState] = React.useState(IDLE_FOLLOW);
  const stateRef = React.useRef(state);
  const markRef = React.useRef<CameraMark | null>(null);
  const frameRef = React.useRef<number | null>(null);
  /** Counts finished glides, so the follow looks again after each. */
  const [glides, setGlides] = React.useState(0);
  const [settledGraphId, setSettledGraphId] = React.useState<string | null>(
    null,
  );
  const latest = React.useRef({ people, camera, cards, openGraph });
  React.useLayoutEffect(() => {
    latest.current = { people, camera, cards, openGraph };
  });

  const readMark = React.useCallback((): CameraMark | null => {
    const view = latest.current.camera?.viewCenter();
    const box = canvasRef.current?.getBoundingClientRect();
    if (!view || !box) return null;
    return { ...view, width: box.width, height: box.height };
  }, [canvasRef]);

  const cancelGlide = React.useCallback(() => {
    if (frameRef.current === null) return;
    window.cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  /** What a person is on: their focused cards, else their pointer. */
  const targetOf = React.useCallback(
    (key: string): { ids: readonly string[]; bounds: WorldBounds } | null => {
      const person = latest.current.people.find((item) => item.key === key);
      const participant = person
        ? store.getParticipant(person.sessionId)
        : null;
      if (!participant) return null;
      const focused = new Set(participantFocusNodeIds(participant));
      const focusedCards = latest.current.cards.filter((card) =>
        focused.has(card.id),
      );
      if (focusedCards.length > 0) {
        return {
          ids: focusedCards.map((card) => card.id),
          bounds: cellGraphBounds(focusedCards),
        };
      }
      const { cursor } = participant;
      if (cursor === null) return null;
      return { ids: [], bounds: { ...cursor, width: 0, height: 0 } };
    },
    [store],
  );

  const show = React.useCallback(
    (key: string) => {
      const view = latest.current.camera;
      const target = targetOf(key);
      if (!view || !target) return;
      cancelGlide();
      if (target.ids.length > 0) {
        view.fitCards(target.ids, SHOW_PADDING, SHOW_MAX_ZOOM);
      } else {
        const zoom = Math.max(view.viewCenter().zoom, SHOW_POINT_MIN_ZOOM);
        view.viewAt(target.bounds.x, target.bounds.y, zoom);
      }
      markRef.current = readMark();
    },
    [cancelGlide, readMark, targetOf],
  );

  const dispatch = React.useCallback(
    (action: PresenceFollowAction) => {
      const effects: PresenceFollowEffect[] = [];
      const next = reducePresenceFollow(stateRef.current, action, (effect) =>
        effects.push(effect),
      );
      if (next !== stateRef.current) {
        cancelGlide();
        markRef.current = null;
        stateRef.current = next;
        setState(next);
      }
      for (const effect of effects) {
        if (effect.kind === "openGraph") {
          latest.current.openGraph(effect.graphId);
        } else {
          show(effect.key);
        }
      }
    },
    [cancelGlide, show],
  );

  /** Whether the camera is still where this hook left it. */
  const stillOurs = React.useCallback(() => {
    const mark = markRef.current;
    const now = readMark();
    if (!mark || !now) return true;
    // The canvas was resized: not a move, and the old middle means nothing.
    if (mark.width !== now.width || mark.height !== now.height) return true;
    const slack = 2 / now.zoom;
    return (
      Math.abs(mark.zoom - now.zoom) < 0.001 &&
      Math.abs(mark.x - now.x) <= slack &&
      Math.abs(mark.y - now.y) <= slack
    );
  }, [readMark]);

  const keepInView = React.useCallback(
    (key: string) => {
      if (!stillOurs()) {
        dispatch({ kind: "cameraTaken" });
        return;
      }
      if (frameRef.current !== null) return;
      const from = readMark();
      const target = targetOf(key);
      if (!from || !target) return;
      markRef.current = from;
      const to = followCentre(from, from, target.bounds);
      if (!to) return;
      const still = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      const duration = still ? 0 : GLIDE_MS;
      let start: number | null = null;
      const step = (time: number) => {
        frameRef.current = null;
        if (!stillOurs()) {
          dispatch({ kind: "cameraTaken" });
          return;
        }
        start ??= time;
        const part =
          duration === 0 ? 1 : Math.min((time - start) / duration, 1);
        const eased = 1 - (1 - part) ** 3;
        latest.current.camera?.viewAt(
          from.x + (to.x - from.x) * eased,
          from.y + (to.y - from.y) * eased,
          from.zoom,
        );
        markRef.current = readMark();
        if (part < 1) frameRef.current = window.requestAnimationFrame(step);
        // The person may have moved on during the glide.
        else setGlides((count) => count + 1);
      };
      frameRef.current = window.requestAnimationFrame(step);
    },
    [dispatch, readMark, stillOurs, targetOf],
  );
  // The Workbench fits a Graph one frame after it opens, so a move waits two.
  const canvasReady = camera !== null;
  React.useEffect(() => {
    if (!canvasReady) return;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() =>
        setSettledGraphId(openGraphId),
      );
    });
    return () => window.cancelAnimationFrame(frame);
  }, [canvasReady, openGraphId]);

  React.useEffect(() => {
    const current = stateRef.current;
    const followed =
      current.kind === "following"
        ? latest.current.people.find((person) => person.key === current.key)
        : undefined;
    // The fit that opened this Graph is not the person taking the camera.
    markRef.current = null;
    dispatch({
      kind: "graphSettled",
      graphId: settledGraphId,
      followedGraphId: followed?.graphId ?? null,
    });
  }, [dispatch, settledGraphId]);

  React.useEffect(() => {
    dispatch({
      kind: "peopleChanged",
      keys: new Set(people.map((person) => person.key)),
    });
  }, [dispatch, people]);

  React.useEffect(() => {
    if (!visible) dispatch({ kind: "stop" });
  }, [dispatch, visible]);

  const followedKey = state.kind === "following" ? state.key : null;
  const following = people.find((person) => person.key === followedKey) ?? null;
  const followable =
    followedKey !== null &&
    following?.graphId === openGraphId &&
    settledGraphId === openGraphId;
  React.useEffect(() => {
    if (!followable || followedKey === null) return;
    const tick = () => keepInView(followedKey);
    tick();
    return store.subscribe(tick);
  }, [cards, followable, followedKey, glides, keepInView, store]);

  const active = state.kind !== "idle";
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas) return;
    const onTakeover = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(`[${PRESENCE_CONTROLS_ATTR}]`)) return;
      dispatch({ kind: "cameraTaken" });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Esc in a menu or a dialog closes that, and only that.
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-base-ui-portal]")) return;
      dispatch({ kind: "cameraTaken" });
    };
    canvas.addEventListener("pointerdown", onTakeover, true);
    canvas.addEventListener("wheel", onTakeover, {
      capture: true,
      passive: true,
    });
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      canvas.removeEventListener("pointerdown", onTakeover, true);
      canvas.removeEventListener("wheel", onTakeover, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, canvasRef, dispatch]);

  React.useEffect(() => cancelGlide, [cancelGlide]);

  const jumpTo = React.useCallback(
    (person: PresencePerson) => {
      if (person.graphId === null) return;
      dispatch({
        kind: "jump",
        key: person.key,
        graphId: person.graphId,
        openGraphId,
      });
    },
    [dispatch, openGraphId],
  );
  const follow = React.useCallback(
    (person: PresencePerson) =>
      dispatch({
        kind: "follow",
        key: person.key,
        graphId: person.graphId,
        openGraphId,
      }),
    [dispatch, openGraphId],
  );
  const stop = React.useCallback(() => dispatch({ kind: "stop" }), [dispatch]);

  return { people, following, jumpTo, follow, stop };
}
