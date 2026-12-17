"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";

import { layoutStyles as s } from "./layout.styles";

/**
 * The Project frame (§3.4, §4 F10): bar · activity bar · panel · canvas ·
 * notices · dialogs, as siblings in one `main`.
 *
 * Review (§8.2) is the canvas region's sibling too: while it is open the
 * canvas stays mounted underneath, hidden and inert, never `display: none`.
 *
 * The panel host, notice host and dialogs are siblings of the canvas region,
 * never inside `CellCanvas`: the canvas root's pointer handler has no
 * containment check, and React bubbles events from portals along the React
 * tree, so a menu portalled from inside the canvas would start a pan. The
 * `main` keeps `touch-action: pan-x pan-y` (e2e).
 */
export function WorkbenchLayout({
  bar,
  banner,
  activityBar,
  bottomBar,
  panel,
  canvas,
  stageHost,
  review,
  children,
}: {
  bar: React.ReactNode;
  /** The room banner (`RoomBanner`), positioned under the bar over the canvas edge. */
  banner?: React.ReactNode;
  activityBar: React.ReactNode;
  /** Compact: the tab bar, or the selection action bar that replaces it. */
  bottomBar?: React.ReactNode;
  panel: React.ReactNode;
  /** The canvas region (`section aria-label="Canvas"`), drawn by the Workbench. */
  canvas: React.ReactNode;
  /** Persistent Stage session owner that renders its own `[data-review-region]` when open. */
  stageHost?: React.ReactNode;
  /** Review mode over the canvas's region, when it is open. */
  review?: React.ReactNode;
  /** Notices, dialogs, menus and the other hosts that float over the frame. */
  children?: React.ReactNode;
}) {
  return (
    <main {...stylex.props(s.shell)}>
      {bar}
      {banner ? <div {...stylex.props(s.banner)}>{banner}</div> : null}
      {activityBar ? (
        <div {...stylex.props(s.activityBar)}>{activityBar}</div>
      ) : null}
      {panel}
      {canvas}
      {stageHost}
      {review ? (
        <div data-review-region="" {...stylex.props(s.review)}>
          {review}
        </div>
      ) : null}
      {bottomBar}
      {children}
    </main>
  );
}

/** The skeleton frame shown while the Workbench loads: bars and plates. */
export function WorkbenchSkeleton() {
  return (
    <main {...stylex.props(s.shell)} aria-busy="true">
      <span role="status" {...stylex.props(s.visuallyHidden)}>
        {t("panel.loading")}
      </span>
      <div {...stylex.props(s.skeletonBar)} />
      <div {...stylex.props(s.activityBar)}>
        <div {...stylex.props(s.skeletonActivity)} />
      </div>
      <div {...stylex.props(s.canvas, s.skeletonCanvas)}>
        <div {...stylex.props(s.skeletonPlates)}>
          <span {...stylex.props(s.skeletonPlate)} />
          <span {...stylex.props(s.skeletonPlate)} />
        </div>
      </div>
    </main>
  );
}
