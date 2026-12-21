"use client";

import * as React from "react";

import {
  TOUCH_LONG_PRESS_MS,
  TOUCH_SLOP_PX,
} from "../../cell-canvas/cell-canvas-interaction-reducer";
import {
  CELL_CANVAS_CHROME_SELECTOR,
  CELL_CARD_SELECTOR,
} from "../canvas-host/canvas-dom-contract";
import {
  canvasMenuTarget,
  wantsNativeMenu,
  type CanvasMenuRequest,
} from "./canvas-menu-target";

/** A right button that moves further than this panned the canvas: no menu. */
const CLICK_SLOP_PX = 5;

/**
 * Window after `pointerup` in which a trailing `contextmenu` event belongs to
 * the canvas right-press that just finished. Browsers on Windows and Linux fire
 * `contextmenu` after `pointerup`, by which time the canvas menu's modal
 * backdrop sits over the viewport in a `document.body` portal outside the
 * canvas section.
 */
const POST_POINTERUP_CONTEXTMENU_MS = 250;

type Point = { x: number; y: number };

function distance(from: Point, to: Point): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

/**
 * After a touch ends the browser still sends the mouse events a tap stands
 * for: mousedown, mouseup, click. The open menu would read
 * that mousedown as a press outside it and close, so the lift eats them. The
 * menu listens on the document too, hence stopping the listeners beside this
 * one as well.
 */
function swallowTapMouseEvents(): void {
  const types = ["mousedown", "mouseup", "click"] as const;
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of types) {
    document.addEventListener(type, swallow, { capture: true, once: true });
  }
  window.setTimeout(() => {
    for (const type of types) {
      document.removeEventListener(type, swallow, true);
    }
  }, TOUCH_LONG_PRESS_MS);
}

/**
 * Opens the canvas menu without taking the right button away from panning.
 *
 * A right drag pans the canvas (`CellCanvas` takes the press on its way down,
 * as it does the middle button), and the browser's `contextmenu` event comes
 * too early on macOS (at press) to tell a click from a drag. So the menu opens
 * when the right button is released close to where it went down, and the
 * `contextmenu` Windows and Linux send after the release is eaten either way.
 * A Mac Ctrl-click, Shift+F10 or the Menu key, and a long press on touch open
 * it too. Text fields keep the browser's own menu.
 */
export function useCanvasMenuTrigger(
  onOpen: (request: CanvasMenuRequest) => void,
): {
  onPointerDownCapture: (event: React.PointerEvent<HTMLElement>) => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
} {
  const onOpenRef = React.useRef(onOpen);
  React.useLayoutEffect(() => {
    onOpenRef.current = onOpen;
  });
  const pending = React.useRef<(() => void) | null>(null);

  React.useEffect(() => () => pending.current?.(), []);

  function watch(listeners: [string, EventListener][]): () => void {
    for (const [type, listener] of listeners) {
      document.addEventListener(type, listener, true);
    }
    const stop = () => {
      for (const [type, listener] of listeners) {
        document.removeEventListener(type, listener, true);
      }
      if (pending.current === stop) pending.current = null;
    };
    pending.current?.();
    pending.current = stop;
    return stop;
  }

  function onRightPress(
    event: React.PointerEvent<HTMLElement>,
    target: Element,
  ) {
    const menuTarget = canvasMenuTarget(target);
    if (!menuTarget) return;
    const start = { x: event.clientX, y: event.clientY };
    const pointerId = event.pointerId;
    let movedBeyondClick = false;
    let sawContextMenu = false;

    const suppressLateContextMenu = () => {
      let timer = 0;
      const stopLate = () => {
        window.clearTimeout(timer);
        stopWatchingLate();
        if (pending.current === stopLate) pending.current = null;
      };
      const stopWatchingLate = watch([
        [
          "contextmenu",
          ((cm: MouseEvent) => {
            cm.preventDefault();
            stopLate();
          }) as EventListener,
        ],
        ["pointerdown", () => stopLate()],
        ["keydown", () => stopLate()],
      ]);
      timer = window.setTimeout(stopLate, POST_POINTERUP_CONTEXTMENU_MS);
      pending.current = stopLate;
    };

    const stop = watch([
      [
        "contextmenu",
        ((cm: MouseEvent) => {
          sawContextMenu = true;
          cm.preventDefault();
        }) as EventListener,
      ],
      [
        "pointermove",
        ((move: PointerEvent) => {
          if (move.pointerId !== pointerId || movedBeyondClick) return;
          movedBeyondClick =
            distance(start, { x: move.clientX, y: move.clientY }) >
            CLICK_SLOP_PX;
        }) as EventListener,
      ],
      [
        "pointerup",
        ((up: PointerEvent) => {
          if (up.pointerId !== pointerId || up.button !== 2) return;
          stop();
          if (!sawContextMenu) {
            suppressLateContextMenu();
          }
          const end = { x: up.clientX, y: up.clientY };
          if (movedBeyondClick || distance(start, end) > CLICK_SLOP_PX) return;
          onOpenRef.current({ point: end, target: menuTarget });
        }) as EventListener,
      ],
      [
        "pointercancel",
        ((cancel: PointerEvent) => {
          if (cancel.pointerId === pointerId) stop();
        }) as EventListener,
      ],
    ]);
  }

  function onTouchPress(
    event: React.PointerEvent<HTMLElement>,
    target: Element,
  ) {
    const menuTarget = canvasMenuTarget(target);
    if (!menuTarget) return;
    const start = { x: event.clientX, y: event.clientY };
    const pointerId = event.pointerId;
    let opened = false;
    const timer = window.setTimeout(() => {
      opened = true;
      onOpenRef.current({ point: start, target: menuTarget, touch: true });
      navigator.vibrate?.(10);
    }, TOUCH_LONG_PRESS_MS);
    // Every way a press ends also ends its timer.
    const end = () => {
      window.clearTimeout(timer);
      stopWatching();
      if (pending.current === end) pending.current = null;
    };
    const stopWatching = watch([
      [
        "pointermove",
        ((move: PointerEvent) => {
          if (opened || move.pointerId !== pointerId) return;
          const moved = { x: move.clientX, y: move.clientY };
          if (distance(start, moved) >= TOUCH_SLOP_PX) end();
        }) as EventListener,
      ],
      [
        "pointerup",
        ((up: PointerEvent) => {
          if (up.pointerId !== pointerId) return;
          end();
          if (opened) swallowTapMouseEvents();
        }) as EventListener,
      ],
      ["pointercancel", end],
      // A second finger is a pinch.
      [
        "pointerdown",
        ((down: PointerEvent) => {
          if (!opened && down.pointerId !== pointerId) end();
        }) as EventListener,
      ],
    ]);
    pending.current = end;
  }

  return {
    onPointerDownCapture(event) {
      if (!(event.target instanceof Element) || wantsNativeMenu(event.target)) {
        return;
      }
      if (event.pointerType === "mouse" && event.button === 2) {
        onRightPress(event, event.target);
      } else if (event.pointerType === "touch" && event.isPrimary) {
        onTouchPress(event, event.target);
      }
    },
    onContextMenu(event) {
      if (!(event.target instanceof Element) || wantsNativeMenu(event.target)) {
        return;
      }
      if (!canvasMenuTarget(event.target)) return;
      event.preventDefault();
      // A Mac Ctrl-click never presses the right button; answer the event.
      if (event.button === 0 && event.ctrlKey) {
        const target = canvasMenuTarget(event.target);
        if (target) {
          onOpenRef.current({
            point: { x: event.clientX, y: event.clientY },
            target,
          });
        }
      }
    },
    onKeyDown(event) {
      const asked =
        event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
      if (!asked || !(event.target instanceof Element)) return;
      if (wantsNativeMenu(event.target)) return;
      const focused = event.target;
      // Chrome over the canvas (the dock, the zoom pill) is not canvas: it
      // opens no canvas menu by key, as it opens none by right-click.
      if (focused.closest(CELL_CANVAS_CHROME_SELECTOR)) return;
      const node = focused.closest(CELL_CARD_SELECTOR);
      const box = (node ?? event.currentTarget).getBoundingClientRect();
      const target = node ? canvasMenuTarget(node) : { kind: "pane" as const };
      if (!target) return;
      event.preventDefault();
      onOpenRef.current({
        point: node
          ? { x: box.left + 24, y: box.top + 24 }
          : { x: box.left + box.width / 2, y: box.top + box.height / 2 },
        target,
      });
    },
  };
}
