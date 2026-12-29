import type { Point } from "./pipe-path";

interface Span {
  pipe: number;
  at: number;
  low: number;
  high: number;
}

type Event = { x: number; span: Span; kind: "open" | "close" | "cross" };

// Half the span of the shadow along the upper wire. Cover the 10.4px list
// sheath below it without reaching the next track.
const HALF_SPAN = 6;

/**
 * Short strokes immediately beneath the upper wire. The routes are in paint
 * order, already split at forks. Sweep along x so we only check horizontal
 * spans that are open at the current vertical track.
 */
export function crossingPaths(
  routes: readonly (readonly Point[])[],
  radius: number,
): Map<number, string> {
  const events: Event[] = [];
  // Exclude the tips of turns and keep the shadow away from forks.
  // At least half a radius back from the corner along either axis, the
  // quadratic bend is within 2.1px of the grid line even at radius 24.
  const inset = Math.max(HALF_SPAN, radius / 2);
  routes.forEach((points, pipe) => {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const horizontal = a.y === b.y;
      if (!horizontal && a.x !== b.x) continue;
      const start = horizontal ? a.x : a.y;
      const end = horizontal ? b.x : b.y;
      const low = Math.min(start, end) + inset;
      const high = Math.max(start, end) - inset;
      if (low >= high) continue;
      const span = { pipe, at: horizontal ? a.y : a.x, low, high };
      if (horizontal) {
        events.push(
          { x: low, span, kind: "open" },
          { x: high, span, kind: "close" },
        );
      } else {
        events.push({ x: a.x, span, kind: "cross" });
      }
    }
  });
  events.sort((a, b) => a.x - b.x);
  const active = new Set<Span>();
  const paths = new Map<number, string>();
  for (const { x, span, kind } of events) {
    if (kind === "open") {
      active.add(span);
      continue;
    }
    if (kind === "close") {
      active.delete(span);
      continue;
    }
    for (const h of active) {
      const y = h.at;
      if (
        h.pipe === span.pipe ||
        x <= h.low ||
        x >= h.high ||
        y <= span.low ||
        y >= span.high
      )
        continue;
      const upper = Math.max(h.pipe, span.pipe);
      const stroke =
        upper === h.pipe
          ? `M${x - HALF_SPAN},${y}h${HALF_SPAN * 2}`
          : `M${x},${y - HALF_SPAN}v${HALF_SPAN * 2}`;
      paths.set(upper, (paths.get(upper) ?? "") + stroke);
    }
  }
  return paths;
}
