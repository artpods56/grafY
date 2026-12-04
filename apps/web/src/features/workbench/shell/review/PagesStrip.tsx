"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { entryCount } from "./review-reducer";
import type { ReviewView } from "./review-view";
import { unitLabel } from "./unit-for";

/** One thumbnail's slot: 40 wide plus a 6px gap. */
export const STRIP_SLOT = 46;
/** Slots drawn either side of the visible window. */
const OVERSCAN = 6;

/**
 * The slots to draw for a strip scrolled to `scrollLeft` and `width` wide:
 * only those in view, plus a few either side (virtualised, §8.2). Pure.
 */
export function stripWindow(
  scrollLeft: number,
  width: number,
  count: number,
): { start: number; end: number } {
  if (count <= 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, scrollLeft) / STRIP_SLOT);
  const visible = Math.ceil(Math.max(width, STRIP_SLOT) / STRIP_SLOT);
  return {
    start: Math.max(0, first - OVERSCAN),
    end: Math.min(count, first + visible + OVERSCAN),
  };
}

const s = stylex.create({
  strip: {
    position: "relative",
    height: "64px",
    overflowX: "auto",
    overflowY: "hidden",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
    scrollbarWidth: "thin",
  },
  track: { position: "relative", height: "100%" },
  slot: {
    position: "absolute",
    top: "8px",
    width: "40px",
    height: "48px",
    padding: 0,
    display: "grid",
    placeItems: "center",
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    cursor: "pointer",
    ":hover": { borderColor: tokens.colorBorderStrong },
  },
  current: {
    borderColor: tokens.colorAccent,
    boxShadow: `0 0 0 1px ${tokens.colorAccent}`,
    color: tokens.colorText,
  },
  failed: { borderColor: tokens.colorDanger },
  thumb: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    pointerEvents: "none",
  },
});

/**
 * The pages strip (§8.2, 64px): virtualised thumbnails of the current
 * filter's entries, the one on screen marked; clicking one opens it. Marks
 * for corrected, checked and new readings arrive with 14b.
 */
export function PagesStrip({ view }: { view: ReviewView }) {
  const count = entryCount(view.state);
  const ref = React.useRef<HTMLDivElement | null>(null);
  const [scroll, setScroll] = React.useState({ left: 0, width: 1200 });
  const index = view.state.index;
  const unit = unitLabel(view.unit);
  const failed = view.state.filter === "failed";

  // Keep the entry on screen in view as it changes.
  React.useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const left = index * STRIP_SLOT;
    if (
      left < strip.scrollLeft ||
      left + STRIP_SLOT > strip.scrollLeft + strip.clientWidth
    ) {
      strip.scrollLeft = Math.max(0, left - strip.clientWidth / 2);
    }
    setScroll({ left: strip.scrollLeft, width: strip.clientWidth });
  }, [index, count]);

  const { start, end } = stripWindow(scroll.left, scroll.width, count);
  const slots = Array.from({ length: end - start }, (_, offset) => {
    const at = start + offset;
    const thumb = view.thumbnailOf(at);
    const label = t("review.stripItem", { unit, index: at + 1 });
    return (
      <button
        key={at}
        type="button"
        aria-label={label}
        aria-current={at === index ? "true" : undefined}
        title={label}
        data-review-strip-item={at + 1}
        style={{ insetInlineStart: `${at * STRIP_SLOT + 8}px` }}
        {...stylex.props(s.slot, failed && s.failed, at === index && s.current)}
        onClick={() => view.dispatch({ type: "goTo", index: at })}
      >
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element -- proxied thumbnails of stored pages
          <img src={thumb} alt="" loading="lazy" {...stylex.props(s.thumb)} />
        ) : (
          at + 1
        )}
      </button>
    );
  });

  return (
    <nav
      ref={ref}
      aria-label={t(
        view.unit === "page" ? "review.strip.page" : "review.strip.item",
      )}
      data-review-strip=""
      {...stylex.props(s.strip)}
      onScroll={(event) =>
        setScroll({
          left: event.currentTarget.scrollLeft,
          width: event.currentTarget.clientWidth,
        })
      }
    >
      <div
        style={{ width: `${count * STRIP_SLOT + 16}px` }}
        {...stylex.props(s.track)}
      >
        {slots}
      </div>
    </nav>
  );
}
