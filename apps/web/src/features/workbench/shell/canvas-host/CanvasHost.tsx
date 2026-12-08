"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { useSettingsRouteActions } from "@/features/workspaces/settings-overlay/use-settings-route";

import { settingsSectionOfLink } from "../../routes";
import { SelectionLinksContext } from "../../artifacts/selection-links/SelectionLinksContext";
import { CellPipeInspector } from "../../cell-canvas/CellPipeInspector";
import { CellContextualNodeDiscovery } from "../../cell-canvas/ContextualNodeDiscovery";
import { canvasChromeProps, canvasNoWheelProps } from "./canvas-dom-contract";
import { PresenceAwareCellCanvas } from "./PresenceAwareCellCanvas";
import type {
  CanvasDiscoveryOverlay,
  CanvasHostCanvasProps,
} from "./useCanvasController";

export interface CanvasHostProps {
  /** The canvas's props from `useCanvasController`; null until there is a scene. */
  canvas: CanvasHostCanvasProps | null;
  /** What linked selections across cards read; the link editor shares it. */
  selectionLinks: React.ContextType<typeof SelectionLinksContext>;
  /** The discovery list a dropped wire or a swap opens, if one is open. */
  discovery: CanvasDiscoveryOverlay | null;
  /** The inspector of the pipe a person opened, if one is open. */
  pipeInspector: React.ComponentProps<typeof CellPipeInspector> | null;
  /**
   * Chrome drawn in the canvas's own world, ahead of its overlays: today's
   * selection bar. It is drawn as it is and keeps its own guard.
   */
  overlays?: React.ReactNode;
  /**
   * The chrome that floats over the canvas: the empty-canvas starter, the dock
   * and the zoom pill. Nothing else goes here; panels, notices and dialogs
   * mount beside the host.
   */
  children?: React.ReactNode;
}

/**
 * A plain primary click on a link into this page's own Settings
 * (`{current path}?settings=…`, as the cards' "Manage keys" and engine links
 * are built): the section it opens, else null. Modified clicks (new tab,
 * new window) and other links go their own way.
 */
export function interceptedSettingsSection(
  event: Pick<
    MouseEvent,
    | "button"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
    | "defaultPrevented"
  > & { target: EventTarget | null },
  currentHref: string,
) {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return null;
  }
  const target = event.target as Element | null;
  if (!target || typeof target.closest !== "function") return null;
  const link = target.closest("a[href]");
  if (!link) return null;
  return settingsSectionOfLink(link.getAttribute("href") ?? "", currentHref);
}

/**
 * The cell canvas with what is drawn over it.
 *
 * The canvas takes any press its root sees (a marquee, or a pan), and React
 * carries a press inside a portal (a menu the dock opens) up the component
 * tree to that root. So the
 * chrome in `children` sits in one wrapper that stops the press, tells the
 * shell's hit-tests it is not canvas, and keeps the wheel from panning. The
 * wrapper adds no box: the chrome lays out against the canvas as before.
 */
export function CanvasHost({
  canvas,
  selectionLinks,
  discovery,
  pipeInspector,
  overlays,
  children,
}: CanvasHostProps) {
  const settings = useSettingsRouteActions();
  // The cards' Settings links (the vault footer opens a new tab, the key
  // prompt navigates) open the overlay over the canvas instead, in this tab,
  // without a change to any card (15b).
  const openSettingsLink = (event: React.MouseEvent) => {
    const section = interceptedSettingsSection(
      event.nativeEvent,
      window.location.href,
    );
    if (!section) return;
    event.preventDefault();
    settings.open(section);
  };
  const chrome = (
    <div
      {...canvasChromeProps}
      {...canvasNoWheelProps}
      {...stylex.props(styles.chrome)}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
  if (!canvas) return chrome;
  return (
    <SelectionLinksContext.Provider value={selectionLinks}>
      <div
        data-settings-links=""
        {...stylex.props(styles.chrome)}
        onClickCapture={openSettingsLink}
      >
        <PresenceAwareCellCanvas {...canvas}>
          {overlays}
          {discovery ? (
            <CellContextualNodeDiscovery
              key={discovery.key}
              {...discovery.props}
            />
          ) : null}
          {pipeInspector ? <CellPipeInspector {...pipeInspector} /> : null}
          {chrome}
        </PresenceAwareCellCanvas>
      </div>
    </SelectionLinksContext.Provider>
  );
}

const styles = stylex.create({
  chrome: {
    display: "contents",
  },
});
