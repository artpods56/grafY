import { ApiError } from "@/lib/api/client";

import {
  initialPreviewQueue,
  previewProgress,
  reducePreviewQueue,
  type PreviewHold,
  type PreviewLane,
  type PreviewPhase,
  type PreviewProgress,
  type PreviewQueueAction,
  type PreviewQueueEffect,
} from "./preview-queue-reducer";

/**
 * The page's one preview queue. A preview key names immutable content, so
 * cards showing the same artifact share one load, across Graphs too. The React
 * hooks over it live in `use-preview-load.ts`.
 */

/** Loads one preview into the cache its card reads; `signal` cancels it. */
export type PreviewRun = (signal: AbortSignal) => Promise<unknown>;

/** A load still going after this long gives its slot to the next preview. */
const STALL_MS = 20_000;

const runs = new Map<string, PreviewRun>();
const controllers = new Map<number, AbortController>();
/**
 * What a load resolved to, while a card holds it: a decoded picture stays in
 * the browser's memory until the card has drawn it.
 */
const results = new Map<string, unknown>();
const listeners = new Set<() => void>();

let queue = initialPreviewQueue;
let progress = previewProgress(queue);
let pumpScheduled = false;
let lastHolder = 0;

export function createPreviewHolder(): number {
  lastHolder += 1;
  return lastHolder;
}

function dispatch(action: PreviewQueueAction) {
  const effects: PreviewQueueEffect[] = [];
  const previous = queue;
  queue = reducePreviewQueue(queue, action, (effect) => effects.push(effect));
  for (const effect of effects) {
    if (effect.type === "start") void load(effect.key, effect.attempt);
    else {
      controllers.get(effect.attempt)?.abort();
      controllers.delete(effect.attempt);
    }
  }
  // A pump also publishes held/released changes when no work needs starting.
  if (queue === previous && action.type !== "pumped") return;
  for (const key of previous.entries.keys()) {
    if (queue.entries.has(key)) continue;
    runs.delete(key);
    results.delete(key);
  }
  // Mid-commit state (held, released) is not news until the pump settles it.
  if (action.type === "held" || action.type === "released") return;
  const next = previewProgress(queue);
  if (
    next.total !== progress.total ||
    next.settled !== progress.settled ||
    next.failed !== progress.failed
  ) {
    progress = next;
  }
  for (const listener of [...listeners]) listener();
}

async function load(key: string, attempt: number) {
  const run = runs.get(key);
  const controller = new AbortController();
  controllers.set(attempt, controller);
  const stall = setTimeout(
    () => dispatch({ type: "stalled", key, attempt }),
    STALL_MS,
  );
  let outcome: "ready" | "failed" | "transient" = "ready";
  try {
    const result = await run?.(controller.signal);
    if (!controller.signal.aborted) results.set(key, result);
  } catch (error) {
    outcome = isTransient(error) ? "transient" : "failed";
  } finally {
    clearTimeout(stall);
    controllers.delete(attempt);
  }
  dispatch({ type: "finished", key, attempt, outcome });
}

function isTransient(error: unknown): boolean {
  return !(error instanceof ApiError && error.status < 500);
}

/**
 * Starts and cancellations wait for the end of the commit that caused them:
 * every card of a Graph that just opened is in line before the first starts,
 * and a card that only changes its priority keeps its running load.
 */
function schedulePump() {
  if (pumpScheduled) return;
  pumpScheduled = true;
  void Promise.resolve().then(() => {
    pumpScheduled = false;
    dispatch({ type: "pumped" });
  });
}

export interface PreviewRequest extends PreviewHold {
  readonly key: string;
  readonly lane: PreviewLane;
  readonly ready: boolean;
  readonly run: PreviewRun;
}

/** Holds a preview for a card; the returned function lets go of it. */
export function holdPreview(
  holder: number,
  { key, lane, ready, run, priority, countedCardId }: PreviewRequest,
): () => void {
  runs.set(key, run);
  const hold = { priority, countedCardId };
  dispatch({ type: "held", key, lane, holder, hold, ready });
  schedulePump();
  return () => {
    dispatch({ type: "released", key, holder });
    schedulePump();
  };
}

export function retryPreview(key: string) {
  dispatch({ type: "retried", key });
}

export function retryFailedPreviews() {
  dispatch({ type: "retried", key: null });
}

export function setPreviewCameraMoving(moving: boolean) {
  dispatch({ type: "camera", moving });
}

export function subscribePreviews(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readPreviewPhase(key: string): PreviewPhase {
  return queue.entries.get(key)?.phase ?? "waiting";
}

export function readPreviewProgress(): PreviewProgress {
  return progress;
}
