"use client";

import type * as React from "react";
import * as stylex from "@stylexjs/stylex";

/** The keys the canvas's `window` listener acts on (delete, deselect, focus view). */
const CANVAS_KEYS = new Set(["Backspace", "Delete", "Escape", "f", "F"]);

/** Whether a key pressed inside a boundary must stay out of the canvas. */
export function isCanvasKey(key: string): boolean {
  return CANVAS_KEYS.has(key);
}

const s = stylex.create({
  boundary: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
});

/**
 * Keeps ⌫, Delete, Escape and `f` pressed inside a panel from reaching the
 * canvas's `window` keydown listener (§4 F6), so a Backspace in the Files panel
 * never deletes the selected card. Only keys whose target is inside this box's
 * own DOM stop here: a menu portalled out of it handles its own keys.
 *
 * Escape still means something here: `onEscape` runs first (the overlay panel
 * closes on it).
 */
export function KeyBoundary({
  onEscape,
  children,
}: {
  onEscape?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      data-key-boundary=""
      {...stylex.props(s.boundary)}
      onKeyDown={(event) => {
        if (!isCanvasKey(event.key)) return;
        if (!(event.target instanceof Node)) return;
        if (!event.currentTarget.contains(event.target)) return;
        event.stopPropagation();
        if (event.key === "Escape" && !event.defaultPrevented) onEscape?.();
      }}
    >
      {children}
    </div>
  );
}
