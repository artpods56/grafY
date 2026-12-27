/** Where the steps of one Run sit in time. Pure: every time is ms from the Run's start. */

export interface TimedStep {
  readonly id: string;
  readonly title: string;
  readonly needs: readonly string[];
  /** Null until the step starts. */
  readonly startedAt: number | null;
  /** Null until the step finishes or fails. */
  readonly endedAt: number | null;
  readonly failed?: boolean;
  readonly stopped?: boolean;
  /** How long this step took last time; null when it never ran. */
  readonly expectedMs: number | null;
}

export type PlacedStatus =
  "waiting" | "running" | "done" | "failed" | "stopped";

export interface PlacedStep {
  readonly id: string;
  readonly title: string;
  readonly needs: readonly string[];
  readonly status: PlacedStatus;
  readonly start: number;
  /** The real end, or the expected one while the step waits or runs. */
  readonly end: number;
  /** How far the step has got: `start` while it waits, the clock while it runs. */
  readonly reached: number;
}

/**
 * Steps on the time axis, in the given (topological) order. A waiting step is
 * left out when nothing says when it would start or how long it would take, or
 * when the Run is over and it never will.
 */
export function placeSteps(
  steps: readonly TimedStep[],
  now: number,
  runOver: boolean,
): PlacedStep[] {
  const placed = new Map<string, PlacedStep>();
  // An end that is only "now" because nobody knows better: nothing follows it.
  const openEnded = new Set<string>();
  for (const step of steps) {
    const { id, title, needs, startedAt, endedAt, expectedMs } = step;
    if (startedAt !== null) {
      if (endedAt === null && expectedMs === null) openEnded.add(id);
      placed.set(id, {
        id,
        title,
        needs,
        status: step.stopped
          ? "stopped"
          : step.failed
            ? "failed"
            : endedAt !== null
              ? "done"
              : "running",
        start: startedAt,
        end: endedAt ?? Math.max(now, startedAt + (expectedMs ?? 0)),
        reached: endedAt ?? now,
      });
      continue;
    }
    if (runOver || endedAt !== null || expectedMs === null) continue;
    if (needs.some((need) => !placed.has(need) || openEnded.has(need)))
      continue;
    const start = Math.max(
      now,
      ...needs.map((need) => placed.get(need)?.end ?? now),
    );
    placed.set(id, {
      id,
      title,
      needs,
      status: "waiting",
      start,
      end: start + expectedMs,
      reached: start,
    });
  }
  return [...placed.values()];
}

/**
 * The lane of each step. A step follows another in one lane only when it
 * depends on it, so two steps of a lane can never overlap, and no step changes
 * lane while the Run's timings move.
 */
export function assignLanes(
  steps: readonly Pick<TimedStep, "id" | "needs">[],
): ReadonlyMap<string, number> {
  const ancestors = new Map<string, Set<string>>();
  const lanes = new Map<string, number>();
  const last: string[] = [];
  for (const { id, needs } of steps) {
    const before = new Set<string>();
    for (const need of needs) {
      before.add(need);
      for (const ancestor of ancestors.get(need) ?? []) before.add(ancestor);
    }
    ancestors.set(id, before);
    // Continue the lane of a direct input before any other free one.
    let lane = last.findIndex((occupant) => needs.includes(occupant));
    if (lane < 0) lane = last.findIndex((occupant) => before.has(occupant));
    if (lane < 0) lane = last.length;
    last[lane] = id;
    lanes.set(id, lane);
  }
  return lanes;
}

const TICK_SECONDS = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60,
  120, 300, 600, 1800, 3600,
];

/** Round time marks at least `minGap` px apart, up to `until`. */
export function timeTicks(
  pxPerMs: number,
  until: number,
  minGap = 56,
  minSeconds = 0,
): number[] {
  if (pxPerMs <= 0 || !Number.isFinite(until) || until < 0) return [];
  const seconds =
    TICK_SECONDS.find(
      (step) => step >= minSeconds && step * 1000 * pxPerMs >= minGap,
    ) ?? Math.ceil(minGap / pxPerMs / 3600000) * 3600;
  const step = seconds * 1000;
  return Array.from(
    { length: Math.floor(until / step) + 1 },
    (_, i) => i * step,
  );
}

/** "0:05", "12:30". */
export function clockLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const prefix = hours
    ? `${hours}:${String(minutes).padStart(2, "0")}`
    : String(minutes);
  return `${prefix}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The points of a pipe from an output port to an input port, in px. It turns
 * in the gap right before the target, where no plate of its lane stands.
 */
export function pipePoints(
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  /** Where the target's plate begins. */
  plateLeft: number,
  gap: number,
): { readonly x: number; readonly y: number }[] {
  if (from.y === to.y) return [from, to];
  const turn = plateLeft - gap / 2;
  return [from, { x: turn, y: from.y }, { x: turn, y: to.y }, to];
}
