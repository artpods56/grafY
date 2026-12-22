"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { retryFailedPreviews } from "../../artifacts/preview-queue/preview-queue-store";
import { usePreviewProgress } from "../../artifacts/preview-queue/use-preview-load";
import { workbenchStyles } from "../Workbench.styles";
import { steadyDelay } from "./steady-progress";

const s = stylex.create({
  // Above the zoom controls, in their corner.
  root: {
    position: "absolute",
    right: "16px",
    bottom: "60px",
    zIndex: layers.canvasChrome,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    padding: "5px 9px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
  },
  passive: { pointerEvents: "none" },
  compact: {
    right: "calc(12px + env(safe-area-inset-right, 0px))",
    bottom: "68px",
  },
  compactRaised: { bottom: "84px" },
  track: {
    width: "48px",
    height: "3px",
    overflow: "hidden",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorDivider,
  },
  bar: {
    display: "block",
    width: "100%",
    height: "100%",
    transformOrigin: "left",
    backgroundColor: tokens.colorAccent,
    transitionProperty: "transform",
    transitionDuration: {
      default: "200ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
});

/** Follows `active` without blinking (`steady-progress.ts`). */
function useSteady(active: boolean): boolean {
  const [shown, setShown] = React.useState(false);
  const shownAt = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (active === shown) return;
    const timer = window.setTimeout(
      () => {
        shownAt.current = active ? performance.now() : null;
        setShown(active);
      },
      steadyDelay(active, shownAt.current, performance.now()),
    );
    return () => window.clearTimeout(timer);
  }, [active, shown]);
  return shown;
}

/**
 * How many of the previews in the frame have loaded, while some have not. The
 * canvas works all along, so this only says why some plates are still empty.
 * A screen reader hears the start and the end, not every step.
 */
export function CanvasPreviewProgress({
  compact,
  raised,
}: {
  compact: boolean;
  /** Compact: the selection action bar is up. */
  raised: boolean;
}) {
  const { total, settled, failed } = usePreviewProgress();
  const loading = useSteady(settled < total);
  const [wasLoading, setWasLoading] = React.useState(false);
  if (loading && !wasLoading) setWasLoading(true);

  let announcement = "";
  if (loading) announcement = t("canvas.preview.loading");
  else if (failed > 0) {
    announcement = t("canvas.preview.failedCount", { count: failed });
  } else if (wasLoading) announcement = t("canvas.preview.loaded");

  const place = [
    s.root,
    compact && s.compact,
    compact && raised && s.compactRaised,
  ];
  return (
    <>
      <span role="status" {...stylex.props(workbenchStyles.visuallyHidden)}>
        {announcement}
      </span>
      {loading ? (
        <div
          role="progressbar"
          aria-label={t("canvas.preview.loading")}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={settled}
          aria-valuetext={t("canvas.preview.progress", { settled, total })}
          data-preview-progress="loading"
          {...stylex.props(place, s.passive)}
        >
          <span>{t("canvas.preview.progress", { settled, total })}</span>
          <span aria-hidden="true" {...stylex.props(s.track)}>
            <span
              {...stylex.props(s.bar)}
              style={{ transform: `scaleX(${total ? settled / total : 1})` }}
            />
          </span>
        </div>
      ) : failed > 0 && settled === total ? (
        <div data-preview-progress="failed" {...stylex.props(place)}>
          <span aria-hidden="true">
            {t("canvas.preview.failedCount", { count: failed })}
          </span>
          <Button
            size="text"
            variant="plain"
            aria-label={t("canvas.preview.retryAll")}
            onClick={retryFailedPreviews}
          >
            {t("canvas.preview.retry")}
          </Button>
        </div>
      ) : null}
    </>
  );
}
