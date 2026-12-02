"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import { Crosshair, LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  describeTarget,
  elementAtPoint,
  FEEDBACK_UI_ATTRIBUTE,
  meaningfulTarget,
} from "./element-description";
import type { PickedTarget } from "./feedback-reducer";

const spin = stylex.keyframes({ to: { transform: "rotate(360deg)" } });

const s = stylex.create({
  layer: {
    position: "fixed",
    inset: 0,
    zIndex: 2147483000,
    cursor: "crosshair",
    touchAction: "none",
  },
  layerBusy: { cursor: "progress" },
  highlight: {
    position: "fixed",
    pointerEvents: "none",
    boxSizing: "border-box",
    borderWidth: "2px",
    borderStyle: "solid",
    borderColor: tokens.colorInfo,
    borderRadius: tokens.radiusSm,
    backgroundColor:
      "light-dark(rgba(74, 143, 212, 0.12), rgba(96, 165, 250, 0.14))",
    transitionProperty: {
      default: "top, left, width, height",
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    transitionDuration: "70ms",
    transitionTimingFunction: "ease-out",
  },
  chip: {
    position: "fixed",
    pointerEvents: "none",
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    maxWidth: "min(360px, calc(100vw - 16px))",
    paddingBlock: "3px",
    paddingInline: "8px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorAccent,
    color: tokens.colorOnAccent,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    lineHeight: "16px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  bar: {
    position: "fixed",
    top: "max(12px, env(safe-area-inset-top))",
    left: "50%",
    transform: "translateX(-50%)",
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    maxWidth: "calc(100vw - 32px)",
    paddingBlock: "6px",
    paddingInlineStart: tokens.space3,
    paddingInlineEnd: "6px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: tokens.shadowNodeRaised,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    cursor: "default",
  },
  barText: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  barHint: {
    color: tokens.colorMuted,
    display: { default: "inline", "@media (max-width: 620px)": "none" },
  },
  spinner: {
    animationName: {
      default: spin,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "800ms",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
});

interface Highlight {
  readonly element: Element | null;
  readonly rect: { x: number; y: number; width: number; height: number };
  readonly name: string;
}

const CHIP_HEIGHT = 24;

function findToolbarButton(
  bar: HTMLElement,
  label: string,
): HTMLButtonElement | null {
  for (const button of bar.querySelectorAll<HTMLButtonElement>("button")) {
    if (button.textContent?.trim() === label) return button;
  }
  return null;
}

function toolbarTabStops(bar: HTMLElement): HTMLButtonElement[] {
  const stops: HTMLButtonElement[] = [];
  for (const button of bar.querySelectorAll<HTMLButtonElement>("button")) {
    if (!button.disabled) stops.push(button);
  }
  return stops;
}

/** Tab and Shift+Tab stay on the picker's buttons, ahead of the dialog underneath. */
function trapToolbarTab(event: KeyboardEvent, bar: HTMLElement | null): void {
  if (event.key !== "Tab" || !bar) return;
  const stops = toolbarTabStops(bar);
  event.preventDefault();
  event.stopPropagation();
  if (stops.length === 0) return;
  const active = document.activeElement;
  const index =
    active instanceof HTMLButtonElement ? stops.indexOf(active) : -1;
  const last = stops.length - 1;
  if (index < 0) {
    stops[event.shiftKey ? last : 0]?.focus();
    return;
  }
  const next = event.shiftKey
    ? stops[(index - 1 + stops.length) % stops.length]
    : stops[(index + 1) % stops.length];
  next?.focus();
}

/**
 * A transparent layer over the whole app. Moving the pointer outlines what a click
 * would pick; a click picks it. Its own chrome carries `data-feedback-ui`, so it
 * looks through itself and stays out of the screenshot.
 */
export function FeedbackPicker({
  capturing,
  onPick,
  onSkip,
  onCancel,
}: {
  /** The target being photographed; the layer stops picking meanwhile. */
  capturing: PickedTarget | null;
  onPick: (target: PickedTarget) => void;
  onSkip: () => void;
  onCancel: () => void;
}) {
  const [hover, setHover] = React.useState<Highlight | null>(null);
  const busy = capturing !== null;
  const barRef = React.useRef<HTMLDivElement | null>(null);
  const onCancelRef = React.useRef(onCancel);
  const busyOnMount = React.useRef(busy);
  const cancelledRef = React.useRef(false);

  React.useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  const cancelPicker = () => {
    cancelledRef.current = true;
    onCancelRef.current();
  };

  React.useLayoutEffect(() => {
    const previous = document.activeElement;
    let frame = 0;
    let disposed = false;

    const focusPicker = () => {
      const bar = barRef.current;
      if (!bar) return;
      const wholePage = busyOnMount.current
        ? null
        : findToolbarButton(bar, "Whole page");
      const cancel = findToolbarButton(bar, "Cancel");
      (wholePage ?? cancel ?? bar).focus();
    };
    // An open dialog moves focus back to itself on the next frame. Take it
    // now, then again after that frame, so the picker keeps it.
    focusPicker();
    queueMicrotask(() => {
      if (disposed) return;
      frame = requestAnimationFrame(() => {
        if (!disposed) focusPicker();
      });
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancelledRef.current = true;
        onCancelRef.current();
        return;
      }
      trapToolbarTab(event, barRef.current);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
      if (!cancelledRef.current) return;
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus();
      }
    };
  }, []);

  const targetAt = (event: React.PointerEvent | React.MouseEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-feedback-bar]")
    )
      return null;
    const hit = elementAtPoint(event.clientX, event.clientY);
    return hit ? meaningfulTarget(hit) : null;
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (busy) return;
    const target = targetAt(event);
    if (!target) {
      setHover(null);
      return;
    }
    if (hover?.element === target) return;
    const picked = describeTarget(target);
    setHover({ element: target, rect: picked.element.rect, name: picked.name });
  };

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (busy) return;
    const target = targetAt(event);
    if (!target) return;
    event.preventDefault();
    onPick(describeTarget(target));
  };

  const shown: Highlight | null = capturing
    ? { element: null, rect: capturing.element.rect, name: capturing.name }
    : hover;
  const chipTop = shown
    ? shown.rect.y > CHIP_HEIGHT + 4
      ? shown.rect.y - CHIP_HEIGHT - 4
      : shown.rect.y + shown.rect.height + 4
    : 0;

  const picker = (
    <div
      {...{ [FEEDBACK_UI_ATTRIBUTE]: "" }}
      {...stylex.props(s.layer, busy && s.layerBusy)}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerCancel={(event) => event.stopPropagation()}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setHover(null)}
      onClick={onClick}
    >
      {shown ? (
        <>
          <div
            {...stylex.props(s.highlight)}
            style={{
              top: shown.rect.y,
              left: shown.rect.x,
              width: shown.rect.width,
              height: shown.rect.height,
            }}
            aria-hidden="true"
          />
          <div
            {...stylex.props(s.chip)}
            style={{ top: chipTop, left: Math.max(8, shown.rect.x) }}
            aria-hidden="true"
          >
            {shown.name}
          </div>
        </>
      ) : null}
      <div
        ref={barRef}
        data-feedback-bar=""
        role="toolbar"
        aria-label="Pick what your feedback is about"
        tabIndex={-1}
        {...stylex.props(s.bar)}
      >
        <span {...stylex.props(s.barText)} role="status">
          {busy ? (
            <>
              <LoaderCircle
                size={14}
                aria-hidden="true"
                {...stylex.props(s.spinner)}
              />
              Taking a screenshot…
            </>
          ) : (
            <>
              <Crosshair size={14} aria-hidden="true" />
              Click what your feedback is about
              <span {...stylex.props(s.barHint)}>· Esc to cancel</span>
            </>
          )}
        </span>
        {busy ? null : (
          <Button type="button" variant="ghost" size="sm" onClick={onSkip}>
            Whole page
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={cancelPicker}
        >
          Cancel
        </Button>
      </div>
    </div>
  );

  // Portal directly to document.body so an open modal's aria-hidden on the app
  // root cannot hide the picker and no stacking context can trap it below a modal.
  return typeof document !== "undefined"
    ? createPortal(picker, document.body)
    : picker;
}
