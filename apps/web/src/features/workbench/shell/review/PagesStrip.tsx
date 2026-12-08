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
  marks: {
    position: "absolute",
    insetInlineEnd: "1px",
    bottom: "1px",
    display: "flex",
    gap: "1px",
    pointerEvents: "none",
  },
  mark: {
    display: "grid",
    placeItems: "center",
    minWidth: "13px",
    height: "13px",
    paddingInline: "1px",
    borderRadius: tokens.radiusSm,
    fontSize: "9px",
    lineHeight: 1,
    color: tokens.colorText,
    backgroundColor: tokens.colorSurface,
  },
  checkedMark: {
    color: tokens.colorSuccess,
    backgroundColor: tokens.colorSuccessSoft,
  },
  newMark: { backgroundColor: tokens.colorWarningSoft },
  thumb: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    pointerEvents: "none",
  },
});

/**
 * One slot's picture. Having a URL is not the same as getting a picture back:
 * the thumbnail route answers 404 when the artifact or its page is gone, 415 /
 * 422 when what is stored is not a renderable image or has no stored source,
 * and 501 / 503 while TIFF rendering is off or the tiler is busy. A slot whose
 * request failed shows the entry's number, the same fallback a slot with no
 * thumbnail at all has, and stays clickable.
 */
function SlotPicture({
  url,
  number,
}: {
  readonly url: string;
  readonly number: number;
}): React.ReactElement {
  // Which request gave up. A new URL is a different request, so it is tried.
  const [failedUrl, setFailedUrl] = React.useState<string | null>(null);
  if (failedUrl === url) {
    return <>{number}</>;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- proxied thumbnails of stored pages
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setFailedUrl(url)}
      {...stylex.props(s.thumb)}
    />
  );
}

/**
 * The pages strip (§8.2, 64px): virtualised thumbnails of the current
 * filter's entries, the one on screen marked; clicking one opens it. Each
 * shows ✎ corrected · ✓ checked · ◐ new reading; failed entries are framed.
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
    const marks = failed ? null : (view.marksAt?.(at) ?? null);
    const words = marks
      ? [
          marks.corrected ? t("review.filter.corrected") : null,
          marks.checked ? t("review.checked") : null,
          marks.newReading ? t("review.filter.newReading") : null,
        ].filter((word): word is string => word !== null)
      : [];
    const label = [
      t("review.stripItem", { unit, index: at + 1 }),
      ...words,
    ].join(" · ");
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
        {thumb ? <SlotPicture url={thumb} number={at + 1} /> : at + 1}
        {marks && words.length > 0 ? (
          <span aria-hidden="true" {...stylex.props(s.marks)}>
            {marks.corrected ? (
              <span {...stylex.props(s.mark)}>
                {t("review.mark.corrected")}
              </span>
            ) : null}
            {marks.checked ? (
              <span {...stylex.props(s.mark, s.checkedMark)}>
                {t("review.mark.checked")}
              </span>
            ) : null}
            {marks.newReading ? (
              <span {...stylex.props(s.mark, s.newMark)}>
                {t("review.mark.newReading")}
              </span>
            ) : null}
          </span>
        ) : null}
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
