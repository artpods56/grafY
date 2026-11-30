"use client";

import * as React from "react";

/**
 * Whether a body styled `overflow-y: auto` has more than it shows, kept
 * current as its size or its rows change.
 *
 * A finger needs this before it lands. A scroll container is where the
 * browser stops intersecting `touch-action` with its ancestors, so a list
 * that leaves `touch-action` alone hands every swipe to the browser — even
 * when it is too short to scroll — and the browser cancels the canvas's pan a
 * few pixels in. The browser reads `touch-action` when the touch starts, so a
 * pointerdown handler is too late to decide; the body has to already say
 * `none` while it fits and `pan-y` once it overflows.
 */
export function useOverflowsY<T extends HTMLElement>(): [
  (element: T | null) => void,
  boolean,
] {
  const [element, setElement] = React.useState<T | null>(null);
  const [overflows, setOverflows] = React.useState(false);

  React.useLayoutEffect(() => {
    if (!element) return;
    const measure = () =>
      setOverflows(element.scrollHeight > element.clientHeight + 1);
    // The body's own box stops growing at its cap, and a flex-grown body
    // never tracks its rows, so the rows are watched too.
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    const observeRows = () => {
      if (resize) {
        resize.disconnect();
        resize.observe(element);
        for (const row of element.children) resize.observe(row);
      }
      measure();
    };
    observeRows();
    const rows = new MutationObserver(observeRows);
    rows.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      resize?.disconnect();
      rows.disconnect();
    };
  }, [element]);

  return [setElement, element !== null && overflows];
}
