"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronLeft,
  ChevronRight,
  ImageIcon,
  Maximize,
  Minus,
  Plus,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneChromeSlots } from "../presentation/chrome-types";
import { usePaneChrome } from "../presentation/pane-chrome-context";
import { useViewSessionPane } from "../presentation/view-session-context";

import {
  INITIAL_IMAGE_VIEWPORT,
  MAX_IMAGE_ZOOM,
  MIN_IMAGE_ZOOM,
  imageViewportReducer,
  imageViewportStateForRegion,
  isImageViewportDefault,
  normalizeSessionImageRegion,
  wheelZoomFactor,
  type ImageViewportDimensions,
} from "./image-viewer-viewport";

const MONO_FONT =
  "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

const s = stylex.create({
  contain: { objectFit: "contain" },
  image: {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "cover",
    pointerEvents: "none",
    userSelect: "none",
  },
  viewport: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    touchAction: "none",
    userSelect: "none",
    cursor: "grab",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  viewportDragging: {
    cursor: "grabbing",
  },
  focusedImage: {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "contain",
    transformOrigin: "center center",
    pointerEvents: "none",
    userSelect: "none",
    willChange: "transform",
  },
  controls: {
    position: "absolute",
    bottom: "6px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: 1,
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    padding: "2px",
    borderRadius: tokens.radiusSm,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: `color-mix(in srgb, ${tokens.colorSurface} 92%, transparent)`,
    backdropFilter: "blur(8px)",
    WebkitBackdropFilter: "blur(8px)",
  },
  zoomLabel: {
    minWidth: "40px",
    paddingInline: "4px",
    fontFamily: MONO_FONT,
    fontSize: "9px",
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorMuted,
  },
  pageDivider: {
    width: "1px",
    height: "12px",
    marginInline: "2px",
    backgroundColor: tokens.colorDivider,
  },
  pageLabel: {
    paddingInline: "4px",
    fontFamily: MONO_FONT,
    fontSize: "9px",
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  placeholder: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    maxWidth: "100%",
    paddingInline: "12px",
    boxSizing: "border-box",
    color: tokens.colorSubtle,
    fontSize: "10px",
    textAlign: "center",
  },
  empty: { height: "100%", fontSize: tokens.fontSizeSm },
  placeholderMeta: {
    fontFamily: MONO_FONT,
    fontSize: "9px",
  },
});

function reportImageSize(
  img: HTMLImageElement | null,
  imageUrl: string | null | undefined,
  onImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void,
) {
  if (
    !img ||
    !imageUrl ||
    !onImageLoad ||
    img.naturalWidth <= 0 ||
    img.naturalHeight <= 0
  ) {
    return;
  }
  onImageLoad(imageUrl, {
    width: img.naturalWidth,
    height: img.naturalHeight,
  });
}

function ancestorCssScale(element: HTMLElement): number {
  if (element.clientWidth <= 0) return 1;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0) return 1;
  return rect.width / element.clientWidth;
}

function localFocalOffset(
  element: HTMLElement,
  clientX: number,
  clientY: number,
): { focalX: number; focalY: number } {
  const rect = element.getBoundingClientRect();
  const cssScale = ancestorCssScale(element);
  return {
    focalX: (clientX - (rect.left + rect.width / 2)) / cssScale,
    focalY: (clientY - (rect.top + rect.height / 2)) / cssScale,
  };
}

function stopControlEvent(event: React.SyntheticEvent) {
  event.stopPropagation();
}

export interface FocusedImagePage {
  readonly imageUrl: string;
  readonly label: string;
}

interface ImagePageMatches {
  readonly positions: readonly number[];
  readonly filter: boolean;
  readonly revision: number | string;
}

function FocusedImageViewport({
  imageUrl,
  alt,
  pages,
  matches,
  unit = "item",
  onImageLoad,
}: {
  imageUrl: string;
  alt: string;
  pages?: readonly FocusedImagePage[];
  matches?: ImagePageMatches;
  unit?: "page" | "item";
  onImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void;
}) {
  const [pageIndex, setPageIndex] = React.useState(0);
  // Store the full sequence position so clearing a filter keeps the current scan.
  const filtered = matches?.filter ? matches.positions : undefined;
  const empty = filtered?.length === 0;
  const pageCount =
    filtered?.length ?? (pages && pages.length > 1 ? pages.length : 0);
  const shownPageIndex = filtered
    ? filtered.indexOf(pageIndex)
    : Math.max(0, Math.min(pageIndex, pageCount - 1));
  const activePage =
    pageCount > 0
      ? pages?.[filtered?.[shownPageIndex] ?? shownPageIndex]
      : undefined;
  const activeImageUrl = activePage?.imageUrl ?? imageUrl;
  const activeAlt = activePage?.label ?? alt;
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const [loadedUrl, setLoadedUrl] = React.useState<string | null>(null);
  const naturalSizeRef = React.useRef<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const pointersRef = React.useRef<Map<number, { x: number; y: number }>>(
    new Map(),
  );
  const [dragging, setDragging] = React.useState(false);
  const [viewport, dispatch] = React.useReducer(
    imageViewportReducer,
    INITIAL_IMAGE_VIEWPORT,
  );

  const [followedRevision, setFollowedRevision] =
    React.useState<ImagePageMatches["revision"]>();
  const firstMatch = matches?.positions[0];
  if (
    matches &&
    firstMatch !== undefined &&
    (matches.revision !== followedRevision || shownPageIndex < 0)
  ) {
    setFollowedRevision(matches.revision);
    if (firstMatch !== pageIndex) {
      setPageIndex(firstMatch);
    }
  }

  const readDims = React.useCallback((): ImageViewportDimensions => {
    const el = viewportRef.current;
    return {
      viewportWidth: el?.clientWidth ?? 0,
      viewportHeight: el?.clientHeight ?? 0,
      naturalWidth: naturalSizeRef.current.width,
      naturalHeight: naturalSizeRef.current.height,
    };
  }, []);

  // An external View Session aims this pane at a region. Each
  // `(session_id, revision)` is applied exactly once, so after the person
  // takes over with their own pan or zoom the camera is never pulled back.
  const session = useViewSessionPane();
  const sessionViewport =
    session?.viewport?.kind === "image" ? session.viewport : null;
  const sessionKey =
    session !== null && sessionViewport !== null
      ? `${session.session_id}\u0002${session.revision}`
      : "";
  const wantedSessionPage =
    sessionKey !== "" && pageCount > 0 && sessionViewport?.page != null
      ? Math.max(0, Math.min(pageCount - 1, sessionViewport.page))
      : null;
  // The page step is pure, so it adjusts during render — the same follow
  // pattern the table renderer uses — and the effect below only ever sees
  // the named page already shown.
  const [pageFollowKey, setPageFollowKey] = React.useState("");
  if (
    wantedSessionPage !== null &&
    pageFollowKey !== sessionKey &&
    wantedSessionPage !== shownPageIndex
  ) {
    setPageFollowKey(sessionKey);
    setPageIndex(filtered?.[wantedSessionPage] ?? wantedSessionPage);
  }
  const appliedSessionKeyRef = React.useRef("");
  React.useEffect(() => {
    if (!sessionViewport || !sessionKey || loadedUrl !== activeImageUrl) return;
    if (appliedSessionKeyRef.current === sessionKey) return;
    const region = normalizeSessionImageRegion(sessionViewport);
    if (region === null) {
      appliedSessionKeyRef.current = sessionKey;
      return;
    }
    if (wantedSessionPage !== null && wantedSessionPage !== shownPageIndex) {
      return; // The render-phase page turn has not landed yet.
    }
    const state = imageViewportStateForRegion(region, readDims());
    if (state === null) return; // Frame not laid out yet; retry on the next revision.
    appliedSessionKeyRef.current = sessionKey;
    dispatch({ type: "session_apply", state });
  }, [
    sessionKey,
    activeImageUrl,
    loadedUrl,
    sessionViewport,
    wantedSessionPage,
    shownPageIndex,
    readDims,
  ]);

  React.useEffect(() => {
    if (empty) return;
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const factor = wheelZoomFactor(
        event.deltaY,
        event.deltaMode,
        event.ctrlKey,
      );
      if (factor === 1) return;
      const { focalX, focalY } = localFocalOffset(
        el,
        event.clientX,
        event.clientY,
      );
      dispatch({
        type: "zoom_by",
        factor,
        focalX,
        focalY,
        dims: readDims(),
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [empty, readDims]);

  React.useEffect(() => {
    if (empty) return;
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      dispatch({ type: "clamp", dims: readDims() });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [empty, readDims]);

  const handleImageLoaded = React.useCallback(
    (img: HTMLImageElement | null) => {
      if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
      naturalSizeRef.current = {
        width: img.naturalWidth,
        height: img.naturalHeight,
      };
      setLoadedUrl(activeImageUrl);
      reportImageSize(img, activeImageUrl, onImageLoad);
    },
    [activeImageUrl, onImageLoad],
  );

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.stopPropagation();
    pointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic PointerEvents in unit tests may not have an active pointer id.
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const previous = pointersRef.current.get(event.pointerId);
    if (!previous) return;
    event.stopPropagation();
    const el = viewportRef.current;
    if (!el) return;
    const cssScale = ancestorCssScale(el);

    if (pointersRef.current.size === 1) {
      const dx = (event.clientX - previous.x) / cssScale;
      const dy = (event.clientY - previous.y) / cssScale;
      pointersRef.current.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });
      dispatch({ type: "pan_by", dx, dy, dims: readDims() });
      return;
    }

    if (pointersRef.current.size === 2) {
      const entries = [...pointersRef.current.entries()];
      const otherEntry = entries.find(([id]) => id !== event.pointerId);
      if (!otherEntry) return;
      const other = otherEntry[1];
      const prevDist = Math.hypot(previous.x - other.x, previous.y - other.y);
      const prevMidX = (previous.x + other.x) / 2;
      const prevMidY = (previous.y + other.y) / 2;

      const nextPoint = { x: event.clientX, y: event.clientY };
      pointersRef.current.set(event.pointerId, nextPoint);

      const nextDist = Math.hypot(nextPoint.x - other.x, nextPoint.y - other.y);
      const nextMidX = (nextPoint.x + other.x) / 2;
      const nextMidY = (nextPoint.y + other.y) / 2;
      const { focalX, focalY } = localFocalOffset(el, nextMidX, nextMidY);

      dispatch({
        type: "pinch",
        scaleFactor: prevDist > 0 ? nextDist / prevDist : 1,
        focalX,
        focalY,
        dx: (nextMidX - prevMidX) / cssScale,
        dy: (nextMidY - prevMidY) / cssScale,
        dims: readDims(),
      });
    }
  };

  const endPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.delete(event.pointerId)) return;
    event.stopPropagation();
    if (pointersRef.current.size === 0) setDragging(false);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore synthetic events without active capture.
    }
  };

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const el = viewportRef.current;
    if (!el) return;
    const { focalX, focalY } = localFocalOffset(
      el,
      event.clientX,
      event.clientY,
    );
    dispatch({
      type: "toggle_double_click",
      focalX,
      focalY,
      dims: readDims(),
    });
  };

  const stepPage = React.useCallback(
    (delta: -1 | 1) => {
      if (pageCount <= 1) return;
      const next = Math.max(0, Math.min(pageCount - 1, shownPageIndex + delta));
      if (next === shownPageIndex) return;
      setPageIndex(filtered?.[next] ?? next);
      dispatch({ type: "reset" });
    },
    [filtered, pageCount, shownPageIndex],
  );

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const step = event.shiftKey ? 120 : 48;
    switch (event.key) {
      case "PageUp":
      case "PageDown":
        if (!inPane || pageCount <= 1 || unit !== "item") return;
        event.preventDefault();
        event.stopPropagation();
        stepPage(event.key === "PageUp" ? -1 : 1);
        return;
      case "ArrowLeft":
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "pan_by", dx: step, dy: 0, dims: readDims() });
        return;
      case "ArrowRight":
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "pan_by", dx: -step, dy: 0, dims: readDims() });
        return;
      case "ArrowUp":
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "pan_by", dx: 0, dy: step, dims: readDims() });
        return;
      case "ArrowDown":
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "pan_by", dx: 0, dy: -step, dims: readDims() });
        return;
      case "+":
      case "=":
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "step_zoom", direction: 1, dims: readDims() });
        return;
      case "-":
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "step_zoom", direction: -1, dims: readDims() });
        return;
      case "0":
        event.preventDefault();
        event.stopPropagation();
        dispatch({ type: "reset" });
        return;
    }
  };

  const atDefault = isImageViewportDefault(viewport);
  const atMinZoom = viewport.zoom <= MIN_IMAGE_ZOOM + 1e-6;
  const atMaxZoom = viewport.zoom >= MAX_IMAGE_ZOOM - 1e-6;

  const zoomBy = React.useCallback(
    (direction: -1 | 1) => {
      dispatch({ type: "step_zoom", direction, dims: readDims() });
    },
    [readDims],
  );
  const resetZoom = React.useCallback(() => {
    dispatch({ type: "reset" });
  }, []);
  const paneSlots = React.useMemo((): PaneChromeSlots | null => {
    if (empty) return null;
    let extra: React.ReactNode;
    if (matches && matches.positions.length > 1) {
      const positions = matches.positions;
      const ordinal = positions.indexOf(pageIndex);
      const next = positions.find((index) => index > pageIndex) ?? positions[0];
      extra = (
        <Button
          size="xs"
          variant="ghost"
          aria-label="Next match"
          title={`Next match (${ordinal < 0 ? "–" : ordinal + 1} / ${positions.length})`}
          onClick={() => {
            if (next === undefined) return;
            setPageIndex(next);
            dispatch({ type: "reset" });
          }}
        >
          Match {ordinal < 0 ? "–" : ordinal + 1} / {positions.length}
          <ChevronRight size={12} aria-hidden="true" />
        </Button>
      );
    }
    return {
      viewportBar: {
        zoom: {
          percent: Math.round(viewport.zoom * 100),
          canZoomOut: !atMinZoom,
          canZoomIn: !atMaxZoom,
          onZoomOut: () => zoomBy(-1),
          onZoomIn: () => zoomBy(1),
          onFit: resetZoom,
        },
        pagination:
          pageCount > 1
            ? {
                label: `${shownPageIndex + 1} / ${pageCount}`,
                canPrev: shownPageIndex > 0,
                canNext: shownPageIndex + 1 < pageCount,
                onPrev: () => stepPage(-1),
                onNext: () => stepPage(1),
                extra,
              }
            : undefined,
      },
    };
  }, [
    atMaxZoom,
    atMinZoom,
    empty,
    matches,
    pageIndex,
    pageCount,
    resetZoom,
    shownPageIndex,
    stepPage,
    viewport.zoom,
    zoomBy,
  ]);
  const inPane = usePaneChrome(paneSlots);

  if (empty) {
    return (
      <div role="status" {...stylex.props(s.placeholder, s.empty)}>
        No matching images
      </div>
    );
  }

  return (
    <div
      ref={viewportRef}
      role="region"
      aria-label={`Image viewport: ${activeAlt}`}
      tabIndex={0}
      data-image-viewport="true"
      data-cell-interactive-viewport="true"
      data-image-zoom={viewport.zoom.toFixed(2)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      {...stylex.props(s.viewport, dragging && s.viewportDragging)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- artifact bytes have no predictable size for the image optimizer */}
      <img
        ref={(img) => {
          if (img?.complete) handleImageLoaded(img);
        }}
        src={activeImageUrl}
        alt={activeAlt}
        draggable={false}
        onLoad={(event) => handleImageLoaded(event.currentTarget)}
        {...stylex.props(s.focusedImage)}
        style={{
          transform: `translate3d(${viewport.panX}px, ${viewport.panY}px, 0) scale(${viewport.zoom})`,
        }}
      />
      {inPane ? null : (
        <div
          data-image-viewport-controls="true"
          onPointerDown={stopControlEvent}
          onDoubleClick={stopControlEvent}
          {...stylex.props(s.controls)}
        >
          {pageCount > 1 ? (
            <>
              <IconButton
                size="2xs"
                variant="ghost"
                label={`Previous ${unit}`}
                disabled={shownPageIndex === 0}
                onClick={() => stepPage(-1)}
              >
                <ChevronLeft size={14} />
              </IconButton>
              <span data-image-page-label="" {...stylex.props(s.pageLabel)}>
                {shownPageIndex + 1} / {pageCount}
              </span>
              <IconButton
                size="2xs"
                variant="ghost"
                label={`Next ${unit}`}
                disabled={shownPageIndex + 1 === pageCount}
                onClick={() => stepPage(1)}
              >
                <ChevronRight size={14} />
              </IconButton>
              <span aria-hidden="true" {...stylex.props(s.pageDivider)} />
            </>
          ) : null}
          <IconButton
            size="2xs"
            variant="ghost"
            label="Zoom out"
            disabled={atMinZoom}
            onClick={() =>
              dispatch({ type: "step_zoom", direction: -1, dims: readDims() })
            }
          >
            <Minus size={14} />
          </IconButton>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-image-zoom-label=""
            title="Reset image zoom"
            aria-label="Reset image zoom"
            xstyle={s.zoomLabel}
            onClick={() => dispatch({ type: "reset" })}
          >
            {Math.round(viewport.zoom * 100)}%
          </Button>
          <IconButton
            size="2xs"
            variant="ghost"
            label="Zoom in"
            disabled={atMaxZoom}
            onClick={() =>
              dispatch({ type: "step_zoom", direction: 1, dims: readDims() })
            }
          >
            <Plus size={14} />
          </IconButton>
          <IconButton
            size="2xs"
            variant="ghost"
            label="Fit image"
            disabled={atDefault}
            onClick={() => dispatch({ type: "reset" })}
          >
            <Maximize size={14} />
          </IconButton>
        </div>
      )}
    </div>
  );
}

/**
 * Canvas plate for preview kind `image`.
 *
 * `ArtifactPreview` calls this with fields the scene already stored on the
 * surface. When `focused` is true, it fits the full image in the pane and
 * enables independent zoom and pan without scaling card chrome.
 */
export function ImageCardPreview({
  contain = false,
  imageUrl,
  alt,
  dimensionsLabel,
  showDimensions = true,
  focused = false,
  pages,
  matches,
  unit,
  onImageLoad,
}: {
  contain?: boolean;
  imageUrl?: string | null;
  alt: string;
  dimensionsLabel?: string | null;
  showDimensions?: boolean;
  focused?: boolean;
  pages?: readonly FocusedImagePage[];
  matches?: ImagePageMatches;
  unit?: "page" | "item";
  onImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void;
}) {
  if (!imageUrl) {
    return (
      <div data-artifact-placeholder="image" {...stylex.props(s.placeholder)}>
        <ImageIcon size={18} aria-hidden="true" />
        {showDimensions && dimensionsLabel ? (
          <span {...stylex.props(s.placeholderMeta)}>{dimensionsLabel}</span>
        ) : null}
      </div>
    );
  }
  if (focused) {
    return (
      <FocusedImageViewport
        key={imageUrl}
        imageUrl={imageUrl}
        alt={alt}
        pages={pages}
        matches={matches}
        unit={unit}
        onImageLoad={onImageLoad}
      />
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- artifact bytes have no predictable size for the image optimizer
    <img
      ref={(img) => {
        if (img?.complete) reportImageSize(img, imageUrl, onImageLoad);
      }}
      src={imageUrl}
      alt={alt}
      draggable={false}
      onLoad={(event) =>
        reportImageSize(event.currentTarget, imageUrl, onImageLoad)
      }
      {...stylex.props(s.image, contain && s.contain)}
    />
  );
}
