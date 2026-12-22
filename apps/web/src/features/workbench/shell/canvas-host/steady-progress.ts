/**
 * When to show something about work in progress without it blinking: only
 * once the work has gone on for a moment, and then for at least a moment.
 */
export const PROGRESS_SHOW_AFTER_MS = 400;
export const PROGRESS_SHOW_AT_LEAST_MS = 900;

/** How long to wait before the shown state follows `active`. */
export function steadyDelay(
  active: boolean,
  shownAt: number | null,
  now: number,
): number {
  if (active) return shownAt === null ? PROGRESS_SHOW_AFTER_MS : 0;
  return shownAt === null
    ? 0
    : Math.max(0, shownAt + PROGRESS_SHOW_AT_LEAST_MS - now);
}
