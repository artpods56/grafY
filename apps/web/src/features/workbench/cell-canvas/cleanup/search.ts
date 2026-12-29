/** Finding a free cell among boxes that stay where they are. */
import {
  bottomOf,
  rightOf,
  separation,
  type LayoutPoint,
  type LayoutRect,
} from "./model";

/** The nearest free rows at and above, then at and below, the box's own row. */
export function freeRows(
  rect: LayoutRect,
  obstacles: readonly LayoutRect[],
  gap: number,
): readonly [above: number, below: number] {
  const column = obstacles.filter(
    (obstacle) =>
      obstacle.col < rightOf(rect) + gap && rect.col < rightOf(obstacle) + gap,
  );
  const blocks = (obstacle: LayoutRect, row: number) =>
    obstacle.row < row + rect.height + gap && row < bottomOf(obstacle) + gap;
  let above = rect.row;
  for (const obstacle of [...column].sort(
    (a, b) => bottomOf(b) - bottomOf(a),
  )) {
    if (blocks(obstacle, above)) above = obstacle.row - gap - rect.height;
  }
  let below = rect.row;
  for (const obstacle of [...column].sort((a, b) => a.row - b.row)) {
    if (blocks(obstacle, below)) below = bottomOf(obstacle) + gap;
  }
  return [above, below];
}

export interface FreeSpotOptions {
  readonly gap: number;
  /**
   * A box that covers nothing stays, even closer than `gap`, unless this asks
   * for the distance there too.
   */
  readonly keepsGap?: boolean;
  readonly minCol?: number | null;
  readonly maxCol?: number | null;
}

/** The free cell closest to where `rect` stands. A tie goes down, then right. */
export function nearestFreeSpot(
  rect: LayoutRect,
  obstacles: readonly LayoutRect[],
  options: FreeSpotOptions,
): LayoutPoint {
  const spot = findFreeSpot(rect, obstacles, {
    ...options,
    accept: () => true,
  });
  if (!spot) throw new Error("No column lies between the two limits");
  return spot;
}

/** Like `nearestFreeSpot`, among the cells that `accept` allows. */
export function findFreeSpot(
  rect: LayoutRect,
  obstacles: readonly LayoutRect[],
  {
    gap,
    keepsGap = false,
    minCol = null,
    maxCol = null,
    accept,
  }: FreeSpotOptions & { readonly accept: (corner: LayoutPoint) => boolean },
): LayoutPoint | null {
  const allowed = (col: number) =>
    (minCol === null || col >= minCol) && (maxCol === null || col <= maxCol);
  const corner = { col: rect.col, row: rect.row };
  const clear = keepsGap ? gap : 0;
  if (
    obstacles.every((obstacle) => separation(rect, obstacle) >= clear) &&
    allowed(rect.col) &&
    accept(corner)
  )
    return corner;

  const cols = new Set([rect.col]);
  for (const obstacle of obstacles) {
    cols.add(rightOf(obstacle) + gap);
    cols.add(obstacle.col - gap - rect.width);
  }
  let best: Score | null = null;
  for (const col of cols) {
    const across = Math.abs(col - rect.col);
    if (!allowed(col) || (best && across > best[0])) continue;
    for (const row of freeRows({ ...rect, col }, obstacles, gap)) {
      const down = row - rect.row;
      const score: Score = [
        across + Math.abs(down),
        down < 0 ? 1 : 0,
        col < rect.col ? 1 : 0,
        col,
        row,
      ];
      if ((!best || isLess(score, best)) && accept({ col, row })) best = score;
    }
  }
  return best && { col: best[3], row: best[4] };
}

/** Distance, whether it goes up, whether it goes left, then the cell. */
type Score = readonly [number, number, number, col: number, row: number];

function isLess(a: Score, b: Score): boolean {
  for (const [index, value] of a.entries()) {
    if (value !== b[index]) return value < b[index]!;
  }
  return false;
}
