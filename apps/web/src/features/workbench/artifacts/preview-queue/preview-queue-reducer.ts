/**
 * The queue every settled canvas preview loads through.
 *
 * Opening a Graph puts dozens of maps, pictures and tables on screen at once.
 * Asked for together they share one slow link and all arrive late, so only a
 * few load at a time, what a person looks at first. A card holds the previews
 * it wants; a preview nobody holds any more is cancelled and frees its slot.
 *
 * Live viewers, open editors, linked cards and the Stage do not come here:
 * they load on their own and never wait for a slot.
 *
 * Pure: no React, no DOM, no fetch. `preview-queue-store.ts` runs the effects.
 */

/** Background loads share a budget. A selected card still needs the one map. */
export const PREVIEW_SLOTS = 6;
export const PREVIEW_LIGHT_SLOTS = 5;
export const PREVIEW_HEAVY_SLOTS = 2;
export const PREVIEW_MAP_SLOTS = 1;

/**
 * - `user`: the card a person selected. It starts at once, over the limit.
 * - `fresh`: a Run's new result, replacing the picture a card shows.
 * - `view`: on screen.
 * - `detail`: on screen, but the card already says something without it.
 * - `near`: just outside the frame.
 */
export type PreviewPriority = "user" | "fresh" | "view" | "detail" | "near";

const RANK: Record<PreviewPriority, number> = {
  user: 0,
  fresh: 1,
  view: 2,
  detail: 3,
  near: 4,
};

/** Maps draw on one hidden map: one at a time, never while the camera moves. */
export type PreviewLane = "light" | "heavy" | "map";

const LANE_SLOTS: Record<PreviewLane, number> = {
  light: PREVIEW_LIGHT_SLOTS,
  heavy: PREVIEW_HEAVY_SLOTS,
  map: PREVIEW_MAP_SLOTS,
};

export type PreviewPhase = "waiting" | "loading" | "ready" | "failed";

/** One mounted card's wish for a preview. */
export interface PreviewHold {
  readonly priority: PreviewPriority;
  /** The card counted in the progress for this preview, or null for none. */
  readonly countedCardId: string | null;
}

interface PreviewEntry {
  readonly lane: PreviewLane;
  readonly holds: ReadonlyMap<number, PreviewHold>;
  readonly phase: PreviewPhase;
  /** Which start this entry is on: a late answer of an older one is ignored. */
  readonly attempt: number;
  /** Its load took so long that the slot went to the next preview. */
  readonly yielded: boolean;
  /** One transient failure goes back in line by itself. */
  readonly retried: boolean;
  /** Place in line among equals. */
  readonly order: number;
}

export interface PreviewQueueState {
  readonly entries: ReadonlyMap<string, PreviewEntry>;
  readonly cameraMoving: boolean;
  /** Source of `attempt` and `order`. */
  readonly sequence: number;
}

export type PreviewQueueAction =
  | {
      readonly type: "held";
      readonly key: string;
      readonly lane: PreviewLane;
      readonly holder: number;
      readonly hold: PreviewHold;
      /** The card already has this content, however it got it. */
      readonly ready: boolean;
    }
  | { readonly type: "released"; readonly key: string; readonly holder: number }
  /** Everything held and released in one commit is known: cancel and start. */
  | { readonly type: "pumped" }
  | {
      readonly type: "finished";
      readonly key: string;
      readonly attempt: number;
      readonly outcome: "ready" | "failed" | "transient";
    }
  | { readonly type: "stalled"; readonly key: string; readonly attempt: number }
  /** A person asks again for one failed preview, or for every one. */
  | { readonly type: "retried"; readonly key: string | null }
  | { readonly type: "camera"; readonly moving: boolean };

export type PreviewQueueEffect =
  | { readonly type: "start"; readonly key: string; readonly attempt: number }
  | { readonly type: "abort"; readonly key: string; readonly attempt: number };

type Exec = (effect: PreviewQueueEffect) => void;

export const initialPreviewQueue: PreviewQueueState = {
  entries: new Map(),
  cameraMoving: false,
  sequence: 0,
};

export function reducePreviewQueue(
  state: PreviewQueueState,
  action: PreviewQueueAction,
  exec: Exec,
): PreviewQueueState {
  switch (action.type) {
    case "held": {
      const current = state.entries.get(action.key);
      const holds = new Map(current?.holds);
      holds.set(action.holder, action.hold);
      const sequence = state.sequence + 1;
      if (action.ready && current?.phase === "loading") {
        exec({ type: "abort", key: action.key, attempt: current.attempt });
      }
      const entry: PreviewEntry = current
        ? { ...current, holds, phase: action.ready ? "ready" : current.phase }
        : {
            lane: action.lane,
            holds,
            phase: action.ready ? "ready" : "waiting",
            attempt: 0,
            yielded: false,
            retried: false,
            order: sequence,
          };
      return { ...withEntry(state, action.key, entry), sequence };
    }
    case "released": {
      const current = state.entries.get(action.key);
      if (!current?.holds.has(action.holder)) return state;
      const holds = new Map(current.holds);
      holds.delete(action.holder);
      return withEntry(state, action.key, { ...current, holds });
    }
    case "pumped":
      return startNext(yieldToView(dropUnheld(state, exec), exec), exec);
    case "finished": {
      const current = loadingEntry(state, action);
      if (!current) return state;
      const again = action.outcome === "transient" && !current.retried;
      const sequence = state.sequence + 1;
      const next = withEntry(state, action.key, {
        ...current,
        phase: again
          ? "waiting"
          : action.outcome === "ready"
            ? "ready"
            : "failed",
        yielded: false,
        retried: again,
        order: again ? sequence : current.order,
      });
      return startNext({ ...next, sequence }, exec);
    }
    case "stalled": {
      const current = loadingEntry(state, action);
      if (!current) return state;
      // A stalled map must release its WebGL context before another can draw.
      if (current.lane === "map") {
        exec({ type: "abort", key: action.key, attempt: action.attempt });
      }
      return startNext(
        withEntry(state, action.key, { ...current, yielded: true }),
        exec,
      );
    }
    case "retried": {
      const entries = new Map(state.entries);
      for (const [key, entry] of entries) {
        if (entry.phase !== "failed") continue;
        if (action.key !== null && action.key !== key) continue;
        entries.set(key, { ...entry, phase: "waiting", retried: false });
      }
      return startNext({ ...state, entries }, exec);
    }
    case "camera":
      if (state.cameraMoving === action.moving) return state;
      return startNext({ ...state, cameraMoving: action.moving }, exec);
  }
}

function withEntry(
  state: PreviewQueueState,
  key: string,
  entry: PreviewEntry,
): PreviewQueueState {
  const entries = new Map(state.entries);
  entries.set(key, entry);
  return { ...state, entries };
}

/** The entry an answer belongs to, or undefined when it came too late. */
function loadingEntry(
  state: PreviewQueueState,
  { key, attempt }: { readonly key: string; readonly attempt: number },
): PreviewEntry | undefined {
  const entry = state.entries.get(key);
  return entry?.phase === "loading" && entry.attempt === attempt
    ? entry
    : undefined;
}

function dropUnheld(state: PreviewQueueState, exec: Exec): PreviewQueueState {
  const entries = new Map(state.entries);
  for (const [key, entry] of state.entries) {
    if (entry.holds.size > 0) continue;
    if (entry.phase === "loading") {
      exec({ type: "abort", key, attempt: entry.attempt });
    }
    entries.delete(key);
  }
  return entries.size === state.entries.size ? state : { ...state, entries };
}

/**
 * Puts loads that left the frame back in line while something in it waits.
 * Without this the cards under the camera wait for the ones it moved away
 * from: opening a Graph starts a few before the canvas fits it into view.
 */
function yieldToView(state: PreviewQueueState, exec: Exec): PreviewQueueState {
  const wanted = [...state.entries.values()].some(
    (entry) => entry.phase === "waiting" && rankOf(entry) <= RANK.view,
  );
  if (!wanted) return state;
  const entries = new Map(state.entries);
  for (const [key, entry] of state.entries) {
    if (entry.phase !== "loading" || rankOf(entry) !== RANK.near) continue;
    exec({ type: "abort", key, attempt: entry.attempt });
    entries.set(key, { ...entry, phase: "waiting", yielded: false });
  }
  return { ...state, entries };
}

function rankOf(entry: PreviewEntry): number {
  let rank = RANK.near;
  for (const hold of entry.holds.values()) {
    rank = Math.min(rank, RANK[hold.priority]);
  }
  return rank;
}

function startNext(state: PreviewQueueState, exec: Exec): PreviewQueueState {
  let busy = 0;
  const active: Record<PreviewLane, number> = { light: 0, heavy: 0, map: 0 };
  function count(lane: PreviewLane, rank: number) {
    if (rank !== RANK.user) busy += 1;
    if (rank !== RANK.user || lane === "map") active[lane] += 1;
  }
  const waiting: { key: string; entry: PreviewEntry; rank: number }[] = [];
  for (const [key, entry] of state.entries) {
    if (entry.phase === "loading") {
      if (!entry.yielded) count(entry.lane, rankOf(entry));
    } else if (entry.phase === "waiting" && entry.holds.size > 0) {
      waiting.push({ key, entry, rank: rankOf(entry) });
    }
  }
  waiting.sort((a, b) => a.rank - b.rank || a.entry.order - b.entry.order);

  let next = state;
  for (const { key, entry, rank } of waiting) {
    if (busy >= PREVIEW_SLOTS && rank !== RANK.user) break;
    const { lane } = entry;
    if (lane === "map" && state.cameraMoving) continue;
    if (
      (rank !== RANK.user || lane === "map") &&
      active[lane] >= LANE_SLOTS[lane]
    )
      continue;
    // What a pan only passes by is not worth a request.
    if (state.cameraMoving && rank > RANK.view) continue;
    const attempt = next.sequence + 1;
    next = {
      ...withEntry(next, key, { ...entry, phase: "loading", attempt }),
      sequence: attempt,
    };
    count(lane, rank);
    exec({ type: "start", key, attempt });
  }
  return next;
}

export interface PreviewProgress {
  /** Cards in view that show a preview. */
  readonly total: number;
  /** Of those, the ones done loading, failed ones included. */
  readonly settled: number;
  readonly failed: number;
}

export function previewProgress(state: PreviewQueueState): PreviewProgress {
  const pending = new Map<string, boolean>();
  const failed = new Set<string>();
  for (const entry of state.entries.values()) {
    const loading = entry.phase === "waiting" || entry.phase === "loading";
    for (const { countedCardId } of entry.holds.values()) {
      if (countedCardId === null) continue;
      pending.set(
        countedCardId,
        loading || (pending.get(countedCardId) ?? false),
      );
      if (entry.phase === "failed") failed.add(countedCardId);
    }
  }
  let settled = 0;
  for (const isPending of pending.values()) if (!isPending) settled += 1;
  return { total: pending.size, settled, failed: failed.size };
}
