"use client";

import * as stylex from "@stylexjs/stylex";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { PlateShine } from "../../artifacts/plate-shine";
import { FLOOR } from "../../cell-canvas/pipe-visuals";
import type { GraphLoadState } from "./graph-load-model";

const appear = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

/** The canvas's own ground, floor under half frost, so nothing flashes. */
const ground = {
  backgroundColor: `color-mix(in srgb, ${FLOOR}, ${tokens.colorBg})`,
};

const s = stylex.create({
  // Under the canvas chrome (10), over whatever the last Graph left behind.
  root: {
    position: "absolute",
    inset: 0,
    paddingInlineStart: "var(--grafy-side-panel-width, 0px)",
    zIndex: 9,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center",
    color: `color-mix(in srgb, ${tokens.colorMuted} 75%, ${tokens.colorText})`,
    fontSize: tokens.fontSizeSm,
  },
  // Paint the ground immediately. Only the illustration and label wait.
  late: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.space4,
    animationName: appear,
    animationDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    animationDelay: "150ms",
    animationFillMode: "both",
  },
  graph: { position: "relative", width: "264px", height: "104px" },
  plate: {
    position: "absolute",
    boxSizing: "border-box",
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${tokens.colorBorder} 75%, transparent)`,
    borderRadius: tokens.radiusLg,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSurface} 85%, transparent)`,
  },
  first: { left: 0, top: "8px", width: "76px", height: "48px" },
  second: { left: "104px", top: "44px", width: "64px", height: "60px" },
  third: { right: 0, top: 0, width: "68px", height: "64px" },
  wires: {
    position: "absolute",
    inset: 0,
    fill: "none",
    stroke: `color-mix(in srgb, ${tokens.colorBorderStrong} 80%, transparent)`,
    strokeWidth: 1.5,
  },
  failure: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.space3,
    color: tokens.colorText,
  },
});

/**
 * Stands on the canvas until the open Graph's document is there: three cards
 * under the plate shine every loading card uses, or what went wrong. The
 * starter and "Nothing here yet" wait for it, so neither can be mistaken for
 * a Graph that has not arrived.
 */
export function GraphLoadOverlay({
  state,
  onReload,
}: {
  state: Exclude<GraphLoadState, "ready">;
  onReload: () => void;
}) {
  if (state === "failed") {
    return (
      <div
        role="alert"
        data-graph-load="failed"
        {...stylex.props(s.root)}
        style={ground}
      >
        <div {...stylex.props(s.failure)}>
          <span>{t("canvas.load.failed")}</span>
          <Button
            size="sm"
            variant="secondary"
            xstyle={phoneTouch.rail}
            onClick={onReload}
          >
            <RefreshCw size={13} aria-hidden="true" />
            {t("project.banner.reload")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div
      role="status"
      aria-busy="true"
      data-graph-load="loading"
      {...stylex.props(s.root)}
      style={ground}
    >
      <div {...stylex.props(s.late)}>
        <div aria-hidden="true" {...stylex.props(s.graph)}>
          <svg viewBox="0 0 264 104" {...stylex.props(s.wires)}>
            <path d="M76 32 C 92 32, 88 74, 104 74" />
            <path d="M168 74 C 186 74, 178 32, 196 32" />
          </svg>
          {[s.first, s.second, s.third].map((place, index) => (
            <span key={index} {...stylex.props(s.plate, place)}>
              <PlateShine />
            </span>
          ))}
        </div>
        <span>{t("canvas.load.loading")}</span>
      </div>
    </div>
  );
}
