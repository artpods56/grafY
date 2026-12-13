"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { Kbd } from "./kbd";

/** How long a pointer rests on a control before its tooltip opens. */
export const TOOLTIP_DELAY_MS = 500;

export type TooltipSide = "top" | "bottom" | "left" | "right";

export type TooltipProps = {
  /** What the control does, in a few words. Usually the control's own label. */
  label: string;
  /** The keyboard shortcut, drawn as a key cap after the label, e.g. "⌘K". */
  shortcut?: string;
  /**
   * Lines under the label, for a control whose state needs more than a few
   * words: a progress meter's breakdown. The popup then stacks its contents.
   */
  detail?: React.ReactNode;
  /**
   * The one element the tooltip describes. Base UI draws its trigger through
   * this element (`render`), so it keeps its own tag, props and ref.
   */
  children: React.ReactElement<Record<string, unknown>>;
  /** Which side of the control the tooltip opens on. Default "top". */
  side?: TooltipSide;
  /** Wait before opening, in ms. Default `TOOLTIP_DELAY_MS`. */
  delay?: number;
  /** Keeps the tooltip closed; the control itself is unchanged. */
  disabled?: boolean;
};

const s = stylex.create({
  positioner: {
    zIndex: layers.popups,
  },
  popup: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    boxSizing: "border-box",
    maxWidth: "min(280px, calc(100vw - 16px))",
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorderStrong,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: tokens.shadowNodeRaised,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    lineHeight: tokens.lineHeightTight,
    pointerEvents: "none",
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    opacity: {
      default: 1,
      ":is([data-starting-style], [data-ending-style])": 0,
    },
    transform: {
      default: "none",
      ":is([data-starting-style], [data-ending-style])": "scale(0.97)",
    },
  },
  popupStacked: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: tokens.space1,
    paddingBlock: tokens.space2,
  },
  detail: {
    display: "grid",
    gap: "2px",
    fontWeight: 400,
    color: tokens.colorMuted,
  },
});

/**
 * Groups tooltips so that once one is open, its neighbours open at once: wrap a
 * bar or a dock in it. A tooltip works without one.
 */
export function TooltipProvider({ children }: { children: React.ReactNode }) {
  return (
    <BaseTooltip.Provider delay={TOOLTIP_DELAY_MS}>
      {children}
    </BaseTooltip.Provider>
  );
}

/**
 * A styled tooltip for frame chrome: a label and an optional shortcut, opened
 * after `TOOLTIP_DELAY_MS` on hover or keyboard focus. Never put one inside a
 * canvas card: a card's buttons keep their native `title` (see `IconButton`).
 */
export function Tooltip({
  label,
  shortcut,
  detail,
  children,
  side = "top",
  delay = TOOLTIP_DELAY_MS,
  disabled = false,
}: TooltipProps) {
  return (
    <BaseTooltip.Root disabled={disabled}>
      <BaseTooltip.Trigger delay={delay} render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner
          side={side}
          sideOffset={6}
          collisionPadding={8}
          {...stylex.props(s.positioner)}
        >
          <BaseTooltip.Popup
            {...stylex.props(s.popup, detail != null && s.popupStacked)}
          >
            <span>{label}</span>
            {shortcut ? <Kbd>{shortcut}</Kbd> : null}
            {detail != null ? (
              <span {...stylex.props(s.detail)}>{detail}</span>
            ) : null}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
