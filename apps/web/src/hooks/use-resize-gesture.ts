"use client";

import * as React from "react";

interface ResizeSession {
  preview(event: PointerEvent): void;
  finish(event: PointerEvent | null): void;
}

/** One captured pointer and at most one preview per frame. A null release
 * rolls back the preview, including on unmount or a lost pointer. */
export function useResizeGesture() {
  const active = React.useRef<{
    handle: HTMLElement;
    cancel: () => void;
  } | null>(null);
  // A compact layout can remove the captured divider without unmounting its owner.
  React.useLayoutEffect(() => {
    const gesture = active.current;
    if (gesture && !gesture.handle.isConnected) gesture.cancel();
  });
  React.useLayoutEffect(() => () => active.current?.cancel(), []);

  return function start(
    event: React.PointerEvent<HTMLElement>,
    begin: () => ResizeSession | null,
  ) {
    if (event.button !== 0 || active.current) return;
    const session = begin();
    if (!session) return;
    event.preventDefault();
    const handle: HTMLElement = event.currentTarget;
    const pointerId = event.pointerId;
    const listeners = new window.AbortController();
    const options = { signal: listeners.signal };
    let frame: number | null = null;
    let latest: PointerEvent;
    const finish = (release: PointerEvent | null) => {
      listeners.abort();
      active.current = null;
      if (frame !== null) cancelAnimationFrame(frame);
      if (handle.hasPointerCapture(pointerId))
        handle.releasePointerCapture(pointerId);
      session.finish(release);
    };
    function abort() {
      finish(null);
    }
    function interrupt(e: PointerEvent) {
      if (e.pointerId === pointerId) abort();
    }
    active.current = { handle, cancel: abort };
    handle.setPointerCapture(pointerId);
    handle.addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerId !== pointerId) return;
        latest = e;
        frame ??= requestAnimationFrame(() => {
          frame = null;
          session.preview(latest);
        });
      },
      options,
    );
    handle.addEventListener(
      "pointerup",
      (e) => {
        if (e.pointerId === pointerId) finish(e);
      },
      options,
    );
    handle.addEventListener("pointercancel", interrupt, options);
    // Removed capture targets deliver lostpointercapture to the document.
    handle.ownerDocument.addEventListener(
      "lostpointercapture",
      (e) => {
        if (e.target === handle || e.target === handle.ownerDocument)
          interrupt(e);
      },
      { ...options, capture: true },
    );
    window.addEventListener("blur", abort, options);
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        abort();
      },
      { ...options, capture: true },
    );
  };
}
