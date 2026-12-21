"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight, Maximize, Minus, Plus } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneViewportBarModel, ViewportZoomModel } from "./chrome-types";

const s = stylex.create({
  bar: {
    containerType: "inline-size",
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    height: 32,
    minWidth: 0,
    boxSizing: "border-box",
    paddingInline: tokens.space1,
    backgroundColor: tokens.colorSurface,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  cluster: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  paginationCluster: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    minWidth: 0,
    flexShrink: 1,
    overflow: "hidden",
  },
  editorPagination: {
    flexShrink: { default: 0, "@container (max-width: 859px)": 1 },
  },
  editorPageLabel: {
    minWidth: { default: 94, "@container (max-width: 859px)": 48 },
  },
  paginationExtra: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    flexShrink: 1,
    overflow: "hidden",
  },
  /** Sized for `12 / 120` so paging never shifts the buttons beside it. */
  pageLabel: {
    flexShrink: 0,
    minWidth: 48,
    paddingInline: 2,
    textAlign: "center",
    whiteSpace: "nowrap",
    color: tokens.colorText,
  },
  status: {
    flex: "1 1 auto",
    minWidth: 0,
    paddingInline: tokens.space1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorSubtle,
  },
  /** Holds `100%` and `1600%` alike. */
  zoomLabel: {
    minWidth: 40,
    textAlign: "center",
    whiteSpace: "nowrap",
    color: tokens.colorText,
  },
  /** A hairline between the caller's controls and the zoom cluster. */
  rule: {
    flexShrink: 0,
    width: 1,
    height: 14,
    backgroundColor: tokens.colorDivider,
  },
});

/** The scale as a person reads it; an unknown one keeps its seat as a dash. */
function zoomText(zoom: ViewportZoomModel): string {
  if (zoom.label) return zoom.label;
  if (zoom.percent == null || !Number.isFinite(zoom.percent)) return "–";
  return `${Math.round(zoom.percent)}%`;
}

/**
 * The 32px bar under a pane's workspace: paging on the left, one line of status
 * in the middle, the caller's controls and zoom on the right. Numbers are tabular
 * so a counter that ticks does not jitter the row.
 */
export function PaneViewportBar({ bar }: { bar: PaneViewportBarModel }) {
  const { pagination, zoom, statusText, trailing } = bar;
  return (
    <div
      onKeyDown={
        bar.onEscape
          ? (e) => {
              e.stopPropagation();
              if (e.key === "Escape") bar.onEscape?.();
            }
          : undefined
      }
      onKeyUp={bar.onEscape ? (e) => e.stopPropagation() : undefined}
      data-pane-slot="viewport-bar"
      {...stylex.props(s.bar)}
    >
      {pagination ? (
        <div
          {...stylex.props(
            s.paginationCluster,
            !!bar.onEscape && s.editorPagination,
          )}
        >
          <IconButton
            label={t("review.prev.page")}
            size="xs"
            disabled={!pagination.canPrev}
            onClick={pagination.onPrev}
          >
            <ChevronLeft size={14} aria-hidden="true" />
          </IconButton>
          <span
            aria-live="polite"
            {...stylex.props(s.pageLabel, !!bar.onEscape && s.editorPageLabel)}
          >
            {pagination.label}
          </span>
          <IconButton
            label={t("review.next.page")}
            size="xs"
            disabled={!pagination.canNext}
            onClick={pagination.onNext}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </IconButton>
          {pagination.extra ? (
            <span {...stylex.props(s.paginationExtra)}>{pagination.extra}</span>
          ) : null}
        </div>
      ) : null}
      <span title={statusText} {...stylex.props(s.status)}>
        {statusText}
      </span>
      {trailing ? <div {...stylex.props(s.cluster)}>{trailing}</div> : null}
      {trailing && zoom ? (
        <span aria-hidden="true" {...stylex.props(s.rule)} />
      ) : null}
      {zoom ? (
        <div {...stylex.props(s.cluster)}>
          <IconButton
            label={t("canvas.zoomOut")}
            size="xs"
            disabled={!zoom.canZoomOut}
            onClick={zoom.onZoomOut}
          >
            <Minus size={13} aria-hidden="true" />
          </IconButton>
          <span {...stylex.props(s.zoomLabel)}>{zoomText(zoom)}</span>
          <IconButton
            label={t("canvas.zoomIn")}
            size="xs"
            disabled={!zoom.canZoomIn}
            onClick={zoom.onZoomIn}
          >
            <Plus size={13} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={t("canvas.fit")}
            size="xs"
            disabled={zoom.canFit === false}
            onClick={zoom.onFit}
          >
            <Maximize size={12} aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}
    </div>
  );
}
