"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Maximize2, Minus, Plus } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { MAX_CELL_ZOOM, MIN_CELL_ZOOM } from "./use-cell-viewport";

const ZOOM_BOUND_EPSILON = 0.001;

export interface CanvasZoomControlsProps {
  zoom: number;
  minZoom?: number;
  maxZoom?: number;
  disabled?: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onFitView: () => void;
}

/*
 * Three layouts share one control set:
 *  - desktop: a horizontal pill in the bottom-right corner;
 *  - phone portrait (≤720px wide): a vertical column on the right edge, stacked
 *    above the canvas dock so a thumb reaches Fit without leaving the corner;
 *  - short landscape (≤500px tall): a horizontal pill in the dock's row, so it
 *    spends no extra height.
 * The two phone queries never overlap, and both give every control a 44px target.
 * `PHONE_DOCK_CLEARANCE` is the dock's phone height (44px target, 5px padding,
 * 1px border) plus an 8px gap, mirroring `toolDock` in Workbench.styles.ts.
 */
const PORTRAIT = "@media (max-width: 720px) and (min-height: 501px)";
const SHORT = "@media (max-height: 500px)";
const PHONE_DOCK_CLEARANCE = "64px";

const s = stylex.create({
  root: {
    position: "absolute",
    right: {
      default: "18px",
      [PORTRAIT]: "calc(12px + env(safe-area-inset-right, 0px))",
      [SHORT]: "calc(12px + env(safe-area-inset-right, 0px))",
    },
    bottom: {
      default: "18px",
      [PORTRAIT]: `calc(max(12px, env(safe-area-inset-bottom)) + ${PHONE_DOCK_CLEARANCE})`,
      [SHORT]: "max(8px, env(safe-area-inset-bottom))",
    },
    zIndex: 20,
    display: "flex",
    flexDirection: { default: "row", [PORTRAIT]: "column" },
    alignItems: "center",
    gap: "2px",
    paddingBlock: { default: "5px", [PORTRAIT]: "4px" },
    paddingInline: { default: "6px", [PORTRAIT]: "4px", [SHORT]: "5px" },
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "light-dark(rgba(15, 23, 42, 0.1), rgba(255, 255, 255, 0.15))",
    borderRadius: tokens.radiusLg,
    backgroundColor:
      "light-dark(rgba(255, 255, 255, 0.94), rgba(30, 35, 44, 0.92))",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    boxShadow: tokens.shadowNodeRaised,
  },
  /* One owner for the phone target: the kit sets `width`/`height`, these set `min-*`. */
  touch: {
    minWidth: { default: "unset", [PORTRAIT]: "44px", [SHORT]: "44px" },
    minHeight: { default: "unset", [PORTRAIT]: "44px", [SHORT]: "44px" },
  },
  iconButton: {
    color: {
      default: tokens.colorText,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
      ":disabled": "light-dark(#9CA3AF, #687385)",
    },
  },
  zoomReset: {
    minWidth: { default: "50px", [PORTRAIT]: "44px", [SHORT]: "50px" },
    minHeight: { default: "unset", [PORTRAIT]: "44px", [SHORT]: "44px" },
    paddingInline: { default: "7px", [PORTRAIT]: "0px" },
    fontSize: { default: tokens.fontSizeSm, [PORTRAIT]: tokens.fontSizeXs },
    order: { default: 0, [PORTRAIT]: -1 },
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    color: {
      default: tokens.colorText,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
      ":disabled": "light-dark(#9CA3AF, #687385)",
    },
  },
  /* The column reads top to bottom as + / % / − / Fit, the map convention. */
  zoomInSlot: { order: { default: 0, [PORTRAIT]: -2 } },
  divider: {
    width: { default: "1px", [PORTRAIT]: "24px" },
    height: { default: "18px", [PORTRAIT]: "1px", [SHORT]: "24px" },
    flexShrink: 0,
    marginInline: { default: "4px", [PORTRAIT]: "0px", [SHORT]: "2px" },
    marginBlock: { default: "0px", [PORTRAIT]: "3px" },
    backgroundColor: tokens.colorDivider,
  },
});

/**
 * Floating zoom and fit controls for the cell canvas: a bottom-right pill on a
 * desktop, a thumb-height column on a phone held upright, and a pill in the
 * dock's row on a phone held sideways.
 */
export function CanvasZoomControls({
  zoom,
  minZoom = MIN_CELL_ZOOM,
  maxZoom = MAX_CELL_ZOOM,
  disabled = false,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onFitView,
}: CanvasZoomControlsProps): React.ReactElement {
  const safeZoom = Number.isFinite(zoom) ? zoom : 1;
  const zoomPercent = Math.round(safeZoom * 100);
  const atMinZoom = safeZoom <= minZoom + ZOOM_BOUND_EPSILON;
  const atMaxZoom = safeZoom >= maxZoom - ZOOM_BOUND_EPSILON;

  return (
    <div
      role="group"
      aria-label="Canvas zoom controls"
      data-canvas-fit-clearance="true"
      {...stylex.props(s.root)}
    >
      <IconButton
        size="lg"
        variant="ghost"
        label="Zoom out"
        title="Zoom out"
        disabled={disabled || atMinZoom}
        xstyle={[s.iconButton, s.touch]}
        onClick={onZoomOut}
      >
        <Minus size={14} />
      </IconButton>
      <Button
        type="button"
        variant="ghost"
        size="md"
        aria-label="Reset zoom to 100%"
        title="Reset zoom to 100%"
        disabled={disabled}
        xstyle={s.zoomReset}
        onClick={onResetZoom}
      >
        {zoomPercent}%
      </Button>
      <IconButton
        size="lg"
        variant="ghost"
        label="Zoom in"
        title="Zoom in"
        disabled={disabled || atMaxZoom}
        xstyle={[s.iconButton, s.touch, s.zoomInSlot]}
        onClick={onZoomIn}
      >
        <Plus size={14} />
      </IconButton>
      <span aria-hidden="true" {...stylex.props(s.divider)} />
      <IconButton
        size="lg"
        variant="ghost"
        label="Fit view"
        title="Fit workflow"
        disabled={disabled}
        xstyle={[s.iconButton, s.touch]}
        onClick={onFitView}
      >
        <Maximize2 size={14} />
      </IconButton>
    </div>
  );
}
