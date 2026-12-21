"use client";

import { useSyncExternalStore } from "react";

/** One timer per cadence, regardless of how many rows show a timestamp. */
function createClock(interval: number) {
  const listeners = new Set<() => void>();
  let snapshot = 0;
  let timer: number | undefined;

  function tick() {
    snapshot = Date.now();
    for (const listener of listeners) listener();
  }

  function resumeIfVisible() {
    window.clearInterval(timer);
    if (document.hidden) return;
    tick();
    timer = window.setInterval(tick, interval);
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
      document.addEventListener("visibilitychange", resumeIfVisible);
      resumeIfVisible();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", resumeIfVisible);
      }
    };
  }

  return { subscribe, read: () => snapshot };
}

const relative = createClock(30_000);
const elapsed = createClock(1000);
const initial = () => 0;
const inactive = { subscribe: () => () => {}, read: initial };

export function useRelativeClock(
  cadence: "relative" | "elapsed" | "off" = "relative",
) {
  const clock =
    cadence === "elapsed" ? elapsed : cadence === "off" ? inactive : relative;
  return useSyncExternalStore(clock.subscribe, clock.read, initial);
}
