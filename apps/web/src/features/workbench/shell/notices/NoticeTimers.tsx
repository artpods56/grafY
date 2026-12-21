"use client";

import * as React from "react";
import { Toast, type ToastObject } from "@base-ui/react/toast";

import type { NoticeData } from "./notice-model";
import { reduceNoticeStack } from "./notice-stack";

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

export function NoticeTimers({
  paused,
  toasts,
}: {
  paused: boolean;
  toasts: readonly ToastObject<TimedNoticeData>[];
}) {
  const { close } = Toast.useToastManager();
  const [stack, sync] = React.useReducer(reduceNoticeStack, new Map());

  React.useLayoutEffect(() => {
    const active = toasts.filter(
      (toast) => toast.transitionStatus !== "ending" && toast.data?.duration,
    );
    const targets = new Map<HTMLElement, string>();
    const visible = new Set<string>();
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
    const reconcile = () => {
      // Base UI exempts live regions from aria-hidden, but still marks
      // the portal outside a dialog as part of the inert background.
      const blocked =
        host?.closest('[inert], [aria-hidden="true"], [data-base-ui-inert]') ||
        document.querySelector(
          'dialog[open], [aria-modal="true"]:not([hidden])',
        );
      sync({
        now: performance.now(),
        slots: active.map((toast) => ({
          id: toast.id,
          revision: `${toast.data!.instanceId ?? ""}:${toast.updateKey ?? 0}`,
          duration: toast.data!.duration,
          visible: !blocked && visible.has(toast.id),
        })),
      });
    };
    reconcile();
    if (!host) return;
    const background = new MutationObserver(reconcile);
    for (
      let ancestor: HTMLElement | null = host;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      background.observe(ancestor, {
        attributeFilter: ["inert", "aria-hidden", "data-base-ui-inert"],
        childList: ancestor === document.body,
      });
    }
    // Native dialogs make the background inert without changing its attributes.
    document.addEventListener("toggle", reconcile, true);

    const observers: IntersectionObserver[] = [];
    const measure = () => {
      for (const observer of observers.splice(0)) observer.disconnect();
      const height = host?.clientHeight;
      for (const [target, id] of targets) {
        if (typeof IntersectionObserver === "undefined") {
          visible.add(id);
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
              if (entry.intersectionRatio >= threshold) visible.add(id);
              else visible.delete(id);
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
      background.disconnect();
      document.removeEventListener("toggle", reconcile, true);
      resize?.disconnect();
      targets.clear();
      for (const observer of observers) observer.disconnect();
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
