"use client";

import * as React from "react";

import { FEEDBACK_UI_ATTRIBUTE } from "./element-description";

const POINTER_EVENTS = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "pointercancel",
] as const;
const BLOCKED_EVENTS = [
  "mouseover",
  "mouseout",
  "pointerover",
  "pointerout",
  "click",
  "contextmenu",
  "wheel",
] as const;

const FROZEN_ATTRIBUTE = "data-feedback-frozen";
const RESUME_EVENT = "grafy:feedback-resume";

/** Defer a JavaScript animation frame until the frozen feedback target is captured. */
export function deferWhileFeedbackFrozen(resume: () => void): boolean {
  if (!document.documentElement.hasAttribute(FROZEN_ATTRIBUTE)) return false;
  document.addEventListener(RESUME_EVENT, resume, { once: true });
  return true;
}

/**
 * True while the feedback picker holds the page. A transient surface that
 * would dismiss on the picker's focus grab — an open dropdown, for instance —
 * checks this and keeps its state instead, so the thing a report is about
 * stays on the page to be marked.
 */
export function isFeedbackFrozen(): boolean {
  return document.documentElement.hasAttribute(FROZEN_ATTRIBUTE);
}

function isFeedbackInput(event: Event): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest(`[${FEEDBACK_UI_ATTRIBUTE}]`) !== null
  );
}

function stop(event: Event): void {
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** Hold the current app gesture and animations while the shortcut picker is open. */
export function useFeedbackFreeze(picking: boolean): () => void {
  const pointers = React.useRef(new Map<number, PointerEvent>());
  const frozen = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    const active = pointers.current;
    const track = (event: PointerEvent) => {
      if (event.type === "pointerdown") {
        active.set(event.pointerId, event);
      } else if (event.type === "pointerup" || event.type === "pointercancel") {
        active.delete(event.pointerId);
      }
    };
    const clear = () => {
      if (!frozen.current) active.clear();
    };
    for (const type of POINTER_EVENTS) {
      if (type !== "pointermove") window.addEventListener(type, track, true);
    }
    window.addEventListener("blur", clear);
    return () => {
      for (const type of POINTER_EVENTS) {
        if (type !== "pointermove")
          window.removeEventListener(type, track, true);
      }
      window.removeEventListener("blur", clear);
      frozen.current?.();
    };
  }, []);

  React.useLayoutEffect(() => {
    if (!picking) frozen.current?.();
  }, [picking]);

  return React.useCallback(() => {
    if (frozen.current) return;
    document.documentElement.setAttribute(FROZEN_ATTRIBUTE, "");
    const pointersAtStart = [...pointers.current.values()];
    const held = new Set(pointers.current.keys());
    const animations = (document.getAnimations?.() ?? []).filter(
      (animation) => animation.playState === "running",
    );
    for (const animation of animations) animation.pause();

    const blockPointer = (event: PointerEvent) => {
      if (held.has(event.pointerId) && event.type === "pointerup") {
        // The release belongs to the old gesture. The next down starts a pick.
        stop(event);
        return;
      }
      if (event.type === "pointerdown") held.delete(event.pointerId);
      if (isFeedbackInput(event)) {
        // Let the picker handle the event. Its portal stops bubbling to window.
        return;
      }
      stop(event);
    };
    const blockOther = (event: Event) => {
      if (event.type === "wheel" || !isFeedbackInput(event)) stop(event);
    };
    for (const type of POINTER_EVENTS)
      window.addEventListener(type, blockPointer, true);
    for (const type of BLOCKED_EVENTS) {
      window.addEventListener(type, blockOther, {
        capture: true,
        passive: false,
      });
    }

    frozen.current = () => {
      frozen.current = null;
      for (const type of POINTER_EVENTS)
        window.removeEventListener(type, blockPointer, true);
      for (const type of BLOCKED_EVENTS)
        window.removeEventListener(type, blockOther, true);
      for (const animation of animations) {
        if (animation.playState === "paused") animation.play();
      }
      for (const pointer of pointersAtStart) {
        const target =
          pointer.target instanceof Element && pointer.target.isConnected
            ? pointer.target
            : window;
        target.dispatchEvent(
          new PointerEvent("pointercancel", {
            bubbles: true,
            pointerId: pointer.pointerId,
            pointerType: pointer.pointerType,
            isPrimary: pointer.isPrimary,
            clientX: pointer.clientX,
            clientY: pointer.clientY,
          }),
        );
      }
      document.documentElement.removeAttribute(FROZEN_ATTRIBUTE);
      document.dispatchEvent(new Event(RESUME_EVENT));
    };
  }, []);
}
