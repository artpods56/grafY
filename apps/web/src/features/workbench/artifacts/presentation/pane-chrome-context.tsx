"use client";

import * as React from "react";

import type { PaneChromeSlots } from "./chrome-types";

/** What a `PaneShell` offers the presentation drawn inside it. */
export interface PaneChromeHost {
  hosted: true;
  setSlots: (slots: PaneChromeSlots) => void;
  /**
   * One presentation may publish from more than one component (a scan and its
   * region editor). Parts merge by slot; a single publisher is returned as-is
   * so an unchanged publication compares equal and does not re-render the pane.
   */
  contribute: (id: symbol, slots: PaneChromeSlots | null) => void;
}

/**
 * Fold every mounted publisher into one publication. One publisher keeps its
 * object. Several combine header and sub-header nodes, concatenate tool
 * groups and menu items, and let the later inspector or viewport bar win.
 */
function mergePaneChromeParts(
  parts: readonly PaneChromeSlots[],
): PaneChromeSlots {
  const present = parts.filter((part) => part != null);
  if (present.length === 0) return {};
  if (present.length === 1) return present[0] ?? {};
  const headerTools = present
    .map((part) => part.headerTools)
    .filter((node) => node != null);
  const subHeaders = present
    .map((part) => part.subHeader)
    .filter((node) => node != null);
  // The strips fold together or not at all: every part that has one must
  // allow it, and the widest need wins.
  let subHeaderFoldWidth: number | undefined;
  for (const part of present) {
    if (part.subHeader == null) continue;
    if (part.subHeaderFoldWidth == null) {
      subHeaderFoldWidth = undefined;
      break;
    }
    subHeaderFoldWidth = Math.max(
      subHeaderFoldWidth ?? 0,
      part.subHeaderFoldWidth,
    );
  }
  const toolRail = present.flatMap((part) => part.toolRail ?? []);
  const menuItems = present.flatMap((part) => part.menuItems ?? []);
  let inspector: PaneChromeSlots["inspector"];
  let viewportBar: PaneChromeSlots["viewportBar"];
  for (const part of present) {
    if (part.inspector != null) inspector = part.inspector;
    if (part.viewportBar != null) viewportBar = part.viewportBar;
  }
  return {
    headerTools:
      headerTools.length === 0
        ? undefined
        : headerTools.length === 1
          ? headerTools[0]
          : React.createElement(React.Fragment, null, ...headerTools),
    subHeader:
      subHeaders.length === 0
        ? undefined
        : subHeaders.length === 1
          ? subHeaders[0]
          : React.createElement(React.Fragment, null, ...subHeaders),
    subHeaderFoldWidth,
    menuItems: menuItems.length > 0 ? menuItems : undefined,
    toolRail: toolRail.length > 0 ? toolRail : undefined,
    inspector: inspector ?? null,
    viewportBar: viewportBar ?? null,
  };
}

const PaneChromeContext = React.createContext<PaneChromeHost | null>(null);

/** `setSlots` on the host, for a caller that publishes the whole chrome at once. */
const LEGACY_PUBLISHER = Symbol("pane-chrome-legacy");

/**
 * `useLayoutEffect` in the browser, so the chrome lands in the same frame as the
 * body; `useEffect` on the server, where neither runs and the layout one warns.
 */
const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

/**
 * Hosts a presentation's chrome. `setSlots` must be stable: the host value is
 * memoised on it, and a new host re-renders every presentation inside.
 */
export function PaneChromeProvider({
  setSlots,
  children,
}: {
  setSlots: (slots: PaneChromeSlots) => void;
  children: React.ReactNode;
}) {
  const parts = React.useRef(new Map<symbol, PaneChromeSlots>());
  const contribute = React.useCallback(
    (id: symbol, slots: PaneChromeSlots | null) => {
      if (slots == null) parts.current.delete(id);
      else parts.current.set(id, slots);
      setSlots(mergePaneChromeParts([...parts.current.values()]));
    },
    [setSlots],
  );
  const host = React.useMemo<PaneChromeHost>(
    () => ({
      hosted: true,
      setSlots: (slots) => contribute(LEGACY_PUBLISHER, slots),
      contribute,
    }),
    [contribute],
  );
  return (
    <PaneChromeContext.Provider value={host}>
      {children}
    </PaneChromeContext.Provider>
  );
}

/**
 * Publishes `slots` into the enclosing `PaneShell` and returns whether there is
 * one. Outside a pane (a canvas card) it publishes nothing and returns `false`, so
 * the presentation draws its own floating controls instead.
 *
 * The slots are cleared when the presentation unmounts, so a pane never keeps a
 * tool rail for a body that is gone.
 */
export function usePaneChrome(slots: PaneChromeSlots | null): boolean {
  const host = React.useContext(PaneChromeContext);
  const owner = React.useRef<symbol | null>(null);
  if (owner.current === null) owner.current = Symbol("pane-chrome");

  useIsomorphicLayoutEffect(() => {
    const id = owner.current;
    if (!id) return;
    host?.contribute(id, slots);
  }, [host, slots]);

  useIsomorphicLayoutEffect(() => {
    const id = owner.current;
    if (!host || !id) return;
    return () => host.contribute(id, null);
  }, [host]);

  return host !== null;
}

/**
 * Where a sub-header strip is drawn. `standalone` is outside any `PaneShell`,
 * where the strip draws its own padding, surface and rule. `row` is `PaneShell`'s
 * strip under the header, which already draws those, so the strip adds none and
 * fills it. `header` is folded into the 36px header row, on one line.
 */
export type PaneSubHeaderPlacement = "standalone" | "row" | "header";

export const PaneSubHeaderPlacementContext =
  React.createContext<PaneSubHeaderPlacement>("standalone");

/** Where the strip calling it is drawn; outside a pane it reads `standalone`. */
export function usePaneSubHeaderPlacement(): PaneSubHeaderPlacement {
  return React.useContext(PaneSubHeaderPlacementContext);
}

const SLOT_KEYS = [
  "headerTools",
  "menuItems",
  "subHeader",
  "subHeaderFoldWidth",
  "toolRail",
  "inspector",
  "viewportBar",
] as const satisfies readonly (keyof PaneChromeSlots)[];

/**
 * Whether two publications hold the same slot values, compared by identity one
 * level down, with `null` and a missing slot the same (both draw nothing). A
 * presentation that rebuilds an equal slot object every render then costs the
 * pane no extra render.
 */
export function samePaneChromeSlots(
  a: PaneChromeSlots,
  b: PaneChromeSlots,
): boolean {
  if (a === b) return true;
  for (const key of SLOT_KEYS) {
    if (!Object.is(a[key] ?? null, b[key] ?? null)) return false;
  }
  return true;
}
