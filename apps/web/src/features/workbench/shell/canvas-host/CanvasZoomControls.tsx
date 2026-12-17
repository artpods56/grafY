"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Maximize2, Minus, Plus } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { t } from "@/lib/i18n";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useCellViewportApi } from "../../cell-canvas/CellCanvasContext";
import {
  MAX_CELL_ZOOM,
  MIN_CELL_ZOOM,
} from "../../cell-canvas/use-cell-viewport";

const ZOOM_BOUND_EPSILON = 0.001;

export interface CanvasZoomControlsProps {
  /** Standalone controls can supply a zoom outside the canvas provider. */
  zoom?: number;
  minZoom?: number;
  maxZoom?: number;
  disabled?: boolean;
  /**
   * The compact frame (§4 F12): Fit (44) and a % chip (44) that opens Zoom in
   * · Zoom out · 100% · Fit, bottom-right, 12 above the bottom bar.
   */
  compact?: boolean;
  /** Compact: the selection action bar is up, 16px taller than the tab bar. */
  raised?: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onFitView: () => void;
}

const s = stylex.create({
  /* Wide: a 36px pill, inset 16 from the canvas's bottom-right corner. */
  pill: {
    position: "absolute",
    right: "16px",
    bottom: "16px",
    zIndex: layers.canvasChrome,
    display: "flex",
    alignItems: "center",
    gap: "2px",
    height: "36px",
    boxSizing: "border-box",
    paddingInline: "4px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
    boxShadow: tokens.shadowNodeRaised,
  },
  /* Under a coarse pointer (a tablet) the pill's targets grow to 44. */
  pillCoarse: {
    height: { default: "36px", [breakpoints.coarse]: "52px" },
  },
  touch: {
    minWidth: { default: "unset", [breakpoints.coarse]: "44px" },
    minHeight: { default: "unset", [breakpoints.coarse]: "44px" },
  },
  iconButton: {
    color: {
      default: tokens.colorText,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
      ":disabled": tokens.colorTextDisabled,
    },
  },
  zoomReset: {
    minWidth: "50px",
    paddingInline: "7px",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    color: {
      default: tokens.colorText,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
      ":disabled": tokens.colorTextDisabled,
    },
  },
  divider: {
    width: "1px",
    height: "18px",
    flexShrink: 0,
    marginInline: "4px",
    backgroundColor: tokens.colorDivider,
  },
  /* Compact: a % chip and a round Fit, both 44. */
  compactRoot: {
    position: "absolute",
    right: "calc(12px + env(safe-area-inset-right, 0px))",
    bottom: "12px",
    zIndex: layers.canvasChrome,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    transitionProperty: "bottom",
    transitionDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  compactRaised: { bottom: "28px" },
  compactControl: {
    minWidth: "44px",
    height: "44px",
    boxSizing: "border-box",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurface,
    boxShadow: tokens.shadowNodeRaised,
    color: tokens.colorText,
  },
  chip: {
    paddingInline: tokens.space3,
    borderRadius: "999px",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
  },
  round: { width: "44px", borderRadius: "999px" },
});

/**
 * The canvas's zoom and fit controls (§4 F12). Wide: a pill of − · % (100%)
 * · + · ⤢ Fit to screen with kit tooltips. Compact: a round Fit and a % chip
 * that opens the rest. The group keeps `aria-label="Canvas zoom controls"`
 * and "Zoom in" for the e2e pilot.
 */
export function CanvasZoomControls({
  zoom: suppliedZoom,
  minZoom = MIN_CELL_ZOOM,
  maxZoom = MAX_CELL_ZOOM,
  disabled = false,
  compact = false,
  raised = false,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onFitView,
}: CanvasZoomControlsProps): React.ReactElement {
  const viewportApi = useCellViewportApi();
  const zoom = suppliedZoom ?? viewportApi?.viewport.zoom ?? 1;
  const safeZoom = Number.isFinite(zoom) ? zoom : 1;
  const percent = Math.round(safeZoom * 100);
  const atMinZoom = safeZoom <= minZoom + ZOOM_BOUND_EPSILON;
  const atMaxZoom = safeZoom >= maxZoom - ZOOM_BOUND_EPSILON;

  if (compact) {
    return (
      <div
        role="group"
        aria-label={t("canvas.zoom.controls")}
        data-canvas-fit-clearance="true"
        {...stylex.props(s.compactRoot, raised && s.compactRaised)}
      >
        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="md"
                aria-label={t("canvas.zoom.level", { percent })}
                disabled={disabled}
                xstyle={[s.compactControl, s.chip]}
              />
            }
          >
            {`${percent}%`}
          </MenuTrigger>
          <MenuContent side="top" align="end" sideOffset={8}>
            <MenuItem
              icon={<Plus size={13} />}
              disabled={atMaxZoom}
              onClick={onZoomIn}
            >
              {t("canvas.zoomIn")}
            </MenuItem>
            <MenuItem
              icon={<Minus size={13} />}
              disabled={atMinZoom}
              onClick={onZoomOut}
            >
              {t("canvas.zoomOut")}
            </MenuItem>
            <MenuItem onClick={onResetZoom}>{t("canvas.zoomReset")}</MenuItem>
            <MenuItem icon={<Maximize2 size={13} />} onClick={onFitView}>
              {t("canvas.fit")}
            </MenuItem>
          </MenuContent>
        </Menu>
        <IconButton
          size="lg"
          variant="ghost"
          label={t("canvas.fit")}
          disabled={disabled}
          xstyle={[s.compactControl, s.round]}
          onClick={onFitView}
        >
          <Maximize2 size={18} />
        </IconButton>
      </div>
    );
  }

  return (
    <TooltipProvider>
      <div
        role="group"
        aria-label={t("canvas.zoom.controls")}
        data-canvas-fit-clearance="true"
        {...stylex.props(s.pill, s.pillCoarse)}
      >
        <IconButton
          size="md"
          variant="ghost"
          label={t("canvas.zoomOut")}
          tooltip="kit"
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
          aria-label={t("canvas.zoomReset")}
          disabled={disabled}
          xstyle={[s.zoomReset, s.touch]}
          onClick={onResetZoom}
        >
          {`${percent}%`}
        </Button>
        <IconButton
          size="md"
          variant="ghost"
          label={t("canvas.zoomIn")}
          tooltip="kit"
          disabled={disabled || atMaxZoom}
          xstyle={[s.iconButton, s.touch]}
          onClick={onZoomIn}
        >
          <Plus size={14} />
        </IconButton>
        <span aria-hidden="true" {...stylex.props(s.divider)} />
        <IconButton
          size="md"
          variant="ghost"
          label={t("canvas.fit")}
          tooltip="kit"
          disabled={disabled}
          xstyle={[s.iconButton, s.touch]}
          onClick={onFitView}
        >
          <Maximize2 size={14} />
        </IconButton>
      </div>
    </TooltipProvider>
  );
}
