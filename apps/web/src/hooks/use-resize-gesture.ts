"use client";

import * as React from "react";

interface ResizeSession {
  preview(event: PointerEvent): void;
  finish(event: PointerEvent | null): void;
}

/** One captured pointer and at most one preview per frame. A null release
 * rolls back the preview, including on unmount or a lost pointer. */
export function useResizeGesture() {
  const cancel = React.useRef<(() => void) | null>(null);
  React.useLayoutEffect(() => () => cancel.current?.(), []);

  return function start(
    event: React.PointerEvent<HTMLElement>,
    begin: () => ResizeSession | null,
  ) {
    if (event.button !== 0 || cancel.current) return;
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
      cancel.current = null;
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
    cancel.current = abort;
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
    handle.addEventListener("lostpointercapture", interrupt, options);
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
