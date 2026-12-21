"use client";

import * as React from "react";
import { Toast } from "@base-ui/react/toast";

import type { NoticeData } from "./notice-model";
import { reduceNoticeStack } from "./notice-stack";

export type TimedNoticeData = NoticeData & { readonly duration: number };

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

export function NoticeTimers({ paused }: { paused: boolean }) {
  const { toasts, close } = Toast.useToastManager<TimedNoticeData>();
  const [stack, sync] = React.useReducer(reduceNoticeStack, new Map());

  React.useLayoutEffect(() => {
    const active = toasts.filter(
      (toast) => toast.transitionStatus !== "ending" && toast.data?.duration,
    );
    const targets = new Map<Element, string>();
    const visible = new Set<string>();
    for (const toast of active) {
      if (paused || toast.limited || toast.transitionStatus) continue;
      const root = toast.ref?.current;
      if (!root) continue;
      if (typeof IntersectionObserver === "undefined") {
        visible.add(toast.id);
        continue;
      }
      // A long stack can scroll. Require the action row itself to be in view.
      targets.set(
        root.querySelector("[data-notice-actions]") ?? root,
        toast.id,
      );
    }
    const reconcile = () =>
      sync({
        now: performance.now(),
        slots: active.map((toast) => ({
          id: toast.id,
          revision: toast.updateKey ?? 0,
          duration: toast.data!.duration,
          visible: visible.has(toast.id),
        })),
      });
    reconcile();
    if (!targets.size) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = targets.get(entry.target);
          if (!id) continue;
          if (entry.intersectionRatio >= 0.99) visible.add(id);
          else visible.delete(id);
        }
        if (targets.size) reconcile();
      },
      { threshold: 0.99 },
    );
    for (const target of targets.keys()) observer.observe(target);
    return () => {
      targets.clear();
      observer.disconnect();
    };
  }, [paused, toasts]);

  React.useLayoutEffect(() => {
    const timers: number[] = [];
    for (const [id, clock] of stack) {
      if (clock.state === "running") {
        timers.push(
          window.setTimeout(
            () => close(id),
            clock.deadline - performance.now(),
          ),
        );
      }
    }
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [close, stack]);
  return null;
}
