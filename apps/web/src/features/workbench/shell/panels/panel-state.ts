"use client";

import * as React from "react";

import { useMediaQuery } from "@/hooks/use-media-query";
import { COMPACT_QUERY, WIDE_QUERY } from "@/lib/breakpoints";

import {
  clampPanelWidth,
  dockedPanelWidth,
  PANEL_OVERLAY_WIDTH,
  panelPresentation,
  type FrameTier,
  type PanelPresentation,
} from "../layout/frame-layout";
import {
  DEFAULT_PANEL_VIEW,
  parsePanelView,
  type PanelView,
} from "./panel-views";

/**
 * Where the Project frame's panel is and what it shows (§4 F5, F6).
 *
 * Docked (wide), the panel slides out from behind the activity bar over the
 * canvas edge; the canvas keeps its size, and a fit keeps clear of the panel.
 * Its width is mirrored onto `<html>` as `--grafy-side-panel-width` before
 * paint, for what stays beside it (Review, the room banner, toasts). Over the
 * canvas edge on the medium tier it is never remembered as open.
 *
 * The panel starts closed, also on a first visit to a wide screen (§3.1): there
 * is no auto-open rule any more.
 */

/** The panel's element, which an activity-bar item names in `aria-controls`. */
export const SIDE_PANEL_ELEMENT_ID = "grafy-side-panel";

/**
 * How long the panel takes to slide open or shut. Review's edge follows on the
 * same clock through `--grafy-side-panel-duration` (see globals.css).
 */
export const SIDE_PANEL_MOTION_MS = 200;

export const SIDE_PANEL_MIN_WIDTH = 240;
export const SIDE_PANEL_MAX_WIDTH = 420;

const OPEN_KEY = "grafy-side-panel-open";
const VIEW_KEY = "grafy-side-panel-view";
const WIDTH_KEY = "grafy-side-panel-width";

const listeners = new Set<() => void>();
let overlayOpen = false;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribeViewport(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

function readViewportWidth(): number {
  return window.innerWidth;
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors.
  }
}

export function clampSidePanelWidth(width: number): number {
  if (!Number.isFinite(width)) return 360;
  return clampPanelWidth(width);
}

function readDockedOpen(): boolean {
  return readStored(OPEN_KEY) === "1";
}

function readView(): PanelView {
  return parsePanelView(readStored(VIEW_KEY));
}

/** The stored width, or null when nothing usable is stored. */
function readStoredWidth(): number | null {
  const raw = readStored(WIDTH_KEY);
  if (raw === null) return null;
  const stored = Number(raw);
  return Number.isFinite(stored) && stored > 0 ? stored : null;
}

/** Mirrors the docked state onto `<html>` so what sits beside the panel can clear it. */
function publishToDocument(dockedAndOpen: boolean, width: number): void {
  const root = document.documentElement;
  root.dataset.sidePanel = dockedAndOpen ? "open" : "closed";
  if (dockedAndOpen) {
    root.style.setProperty(
      "--grafy-side-panel-expanded-width",
      `${Math.round(width)}px`,
    );
  }
}

export interface WorkbenchPanelState {
  readonly tier: FrameTier;
  readonly presentation: PanelPresentation;
  /** The viewport docks the panel beside the canvas. */
  readonly docked: boolean;
  readonly open: boolean;
  /** The width it shows at: docked, clamped so the canvas keeps 480. */
  readonly width: number;
  readonly view: PanelView;
  readonly setOpen: (next: boolean) => void;
  readonly toggle: () => void;
  readonly setWidth: (next: number) => void;
  readonly setView: (next: PanelView) => void;
  /** Opens `view`, or closes the panel when `view` is already showing. */
  readonly toggleView: (view: PanelView) => void;
  /** Opens `view` (and keeps it open if it already is). */
  readonly openView: (view: PanelView) => void;
}

export function useWorkbenchPanel(): WorkbenchPanelState {
  const compact = useMediaQuery(COMPACT_QUERY);
  const wide = useMediaQuery(WIDE_QUERY);
  const tier: FrameTier = compact ? "compact" : wide ? "wide" : "medium";
  const presentation = panelPresentation(tier);
  const docked = presentation === "docked";
  const dockedOpen = React.useSyncExternalStore(
    subscribe,
    readDockedOpen,
    () => false,
  );
  const slidOpen = React.useSyncExternalStore(
    subscribe,
    () => overlayOpen,
    () => false,
  );
  const view = React.useSyncExternalStore(
    subscribe,
    readView,
    (): PanelView => DEFAULT_PANEL_VIEW,
  );
  const open = docked ? dockedOpen : slidOpen;

  // One derived snapshot instead of raw `storedWidth` + `viewportWidth`:
  // `setWidth` still notifies through the store, and the viewport is listened
  // to only while docked (an overlay is always PANEL_OVERLAY_WIDTH, so it
  // needs no resize listener at all). `useSyncExternalStore` compares the
  // snapshot with `Object.is`, so a resize that leaves `dockedPanelWidth`
  // unchanged — same tier, no clamping boundary crossed — rerenders nothing.
  const subscribeWidth = React.useCallback(
    (listener: () => void): (() => void) => {
      const unsubscribeStore = subscribe(listener);
      if (!docked) return unsubscribeStore;
      const unsubscribeViewport = subscribeViewport(listener);
      return () => {
        unsubscribeStore();
        unsubscribeViewport();
      };
    },
    [docked],
  );
  const readWidth = React.useCallback(
    (): number =>
      docked
        ? dockedPanelWidth(readStoredWidth(), readViewportWidth())
        : PANEL_OVERLAY_WIDTH,
    [docked],
  );
  const width = React.useSyncExternalStore(subscribeWidth, readWidth, () =>
    docked ? dockedPanelWidth(null, 1440) : PANEL_OVERLAY_WIDTH,
  );

  // Before paint, so the canvas edge starts moving in the same frame as the
  // panel it makes room for.
  React.useLayoutEffect(() => {
    publishToDocument(docked && open, width);
  }, [docked, open, width]);

  // Leaving the Project frame gives the width back.
  React.useEffect(
    () => () => {
      delete document.documentElement.dataset.sidePanel;
    },
    [],
  );

  // Motion starts after the first paint, so a page load lays the panel out
  // where it belongs instead of sliding it in.
  React.useEffect(() => {
    const root = document.documentElement;
    const frame = window.requestAnimationFrame(() => {
      root.dataset.sidePanelMotion = "on";
    });
    return () => {
      window.cancelAnimationFrame(frame);
      delete root.dataset.sidePanelMotion;
    };
  }, []);

  // An overlay must not survive the trip to a wide viewport, where it would
  // otherwise open as a docked column nobody asked for.
  React.useEffect(() => {
    if (docked && overlayOpen) {
      overlayOpen = false;
      notify();
    }
  }, [docked]);

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (docked) writeStored(OPEN_KEY, next ? "1" : "0");
      else overlayOpen = next;
      notify();
    },
    [docked],
  );

  const toggle = React.useCallback(() => setOpen(!open), [open, setOpen]);

  const setWidth = React.useCallback((next: number) => {
    writeStored(WIDTH_KEY, String(Math.round(clampSidePanelWidth(next))));
    notify();
  }, []);

  const setView = React.useCallback((next: PanelView) => {
    writeStored(VIEW_KEY, next);
    notify();
  }, []);

  const openView = React.useCallback(
    (next: PanelView) => {
      setView(next);
      setOpen(true);
    },
    [setOpen, setView],
  );

  const toggleView = React.useCallback(
    (next: PanelView) => {
      if (open && view === next) {
        setOpen(false);
        return;
      }
      openView(next);
    },
    [open, openView, setOpen, view],
  );

  return {
    tier,
    presentation,
    docked,
    open,
    width,
    view,
    setOpen,
    toggle,
    setWidth,
    setView,
    toggleView,
    openView,
  };
}

/** Writes a width straight to the document while a resize drag is running. */
export function previewSidePanelWidth(width: number): void {
  document.documentElement.style.setProperty(
    "--grafy-side-panel-expanded-width",
    `${Math.round(clampSidePanelWidth(width))}px`,
  );
}

/** A drag moves the panel edge itself; eased motion would trail the pointer. */
export function beginSidePanelResize(): void {
  document.body.classList.add("grafy-side-panel-resizing");
  document.documentElement.dataset.sidePanelMotion = "off";
}

export function endSidePanelResize(): void {
  document.body.classList.remove("grafy-side-panel-resizing");
  if (document.documentElement.dataset.sidePanelMotion === "off") {
    document.documentElement.dataset.sidePanelMotion = "on";
  }
}
