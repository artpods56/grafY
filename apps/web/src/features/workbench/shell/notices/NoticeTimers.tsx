"use client";

import * as React from "react";
import { Toast, type ToastObject } from "@base-ui/react/toast";

import type { NoticeData } from "./notice-model";
import { reduceNoticeStack, type NoticeStack } from "./notice-stack";

export type TimedNoticeData = NoticeData & {
  readonly duration: number;
  readonly instanceId?: string;
};

/** Listen even while the stack is empty. Base UI only tracks window focus
 * between the first toast arriving and the last one leaving. */
function subscribe(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  window.addEventListener("focus", listener);
  window.addEventListener("blur", listener);
  return () => {
    document.removeEventListener("visibilitychange", listener);
    window.removeEventListener("focus", listener);
    window.removeEventListener("blur", listener);
  };
}

function windowState() {
  if (document.hidden) return "hidden";
  return document.hasFocus() ? "active" : "blurred";
}

export function useNoticeWindow() {
  return React.useSyncExternalStore(
    subscribe,
    windowState,
    () => "hidden" as const,
  );
}

// IntersectionObserver misses overlays, and Base UI marks the notice portal
// inert even when a non-modal drawer leaves the actions clickable.
function pointerCanReach(root: HTMLElement, target: HTMLElement) {
  if (typeof document.elementsFromPoint !== "function") return true;
  const { left, top, width, height } = target.getBoundingClientRect();
  // A zero-area notice cannot be clicked, so its actions are not reachable.
  if (!width || !height) return false;
  const host = root.parentElement;
  // An oversized message can fill the viewport with its centre outside it.
  let y = top + height / 2;
  if (host?.clientHeight && height > host.clientHeight) {
    y = host.getBoundingClientRect().top + host.clientHeight / 2;
  }
  const hits = document.elementsFromPoint(left + width / 2, y);
  for (const hit of hits) {
    if (hit === host) continue;
    if (root.contains(hit)) return true;
    if (getComputedStyle(hit).pointerEvents !== "none") return false;
  }
  return true;
}

export function NoticeTimers({
  paused,
  toasts,
}: {
  paused: boolean;
  toasts: readonly ToastObject<TimedNoticeData>[];
}) {
  const { close } = Toast.useToastManager();
  const stack = React.useRef<NoticeStack>(new Map());

  React.useLayoutEffect(() => {
    const active = toasts.filter(
      (toast) => toast.transitionStatus !== "ending" && toast.data?.duration,
    );
    const targets = new Map<HTMLElement, string>();
    const inView = new Map<string, HTMLElement>();
    let host: HTMLElement | null = null;
    for (const toast of active) {
      if (paused || toast.limited || toast.transitionStatus) continue;
      const root = toast.ref?.current;
      if (!root) continue;
      host = root.parentElement;
      // A long stack can scroll. Require the action row itself to be in view.
      targets.set(
        root.querySelector<HTMLElement>("[data-notice-actions]") ?? root,
        toast.id,
      );
    }
    // One wake-up for the whole stack, including a final hit test at expiry.
    let timer: number | undefined;
    const reconcile = () => {
      window.clearTimeout(timer);
      const now = performance.now();
      stack.current = reduceNoticeStack(stack.current, {
        now,
        slots: active.map((toast) => {
          const target = inView.get(toast.id);
          const root = toast.ref?.current;
          return {
            id: toast.id,
            revision: `${toast.data!.instanceId ?? ""}:${toast.updateKey ?? 0}`,
            duration: toast.data!.duration,
            visible: !!root && !!target && pointerCanReach(root, target),
          };
        }),
      });
      let delay = 250;
      for (const [id, clock] of stack.current) {
        if (clock.state !== "running") continue;
        if (clock.deadline <= now) {
          inView.delete(id);
          close(id);
        } else {
          delay = Math.min(delay, clock.deadline - now);
        }
      }
      if (inView.size) timer = window.setTimeout(reconcile, delay);
    };
    if (!host) {
      reconcile();
      return;
    }

    const observers: IntersectionObserver[] = [];
    const measure = () => {
      if (!targets.size) return;
      for (const observer of observers.splice(0)) observer.disconnect();
      const height = host?.clientHeight;
      for (const [target, id] of targets) {
        if (typeof IntersectionObserver === "undefined") {
          inView.set(id, target);
          continue;
        }
        // A message taller than the viewport can only fill the viewport.
        const threshold =
          height && target.offsetHeight > height
            ? (0.99 * height) / target.offsetHeight
            : 0.99;
        const observer = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.intersectionRatio >= threshold) inView.set(id, target);
              else inView.delete(id);
            }
            if (targets.size) reconcile();
          },
          { threshold },
        );
        observer.observe(target);
        observers.push(observer);
      }
      reconcile();
    };
    measure();
    const resize =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    resize?.observe(host);
    return () => {
      window.clearTimeout(timer);
      resize?.disconnect();
      targets.clear();
      inView.clear();
      for (const observer of observers) observer.disconnect();
    };
  }, [close, paused, toasts]);
  return null;
}
