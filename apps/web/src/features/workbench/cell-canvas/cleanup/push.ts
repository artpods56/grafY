/** Making room for blocks that grew, by moving their neighbours whole. */
import {
  cellOf,
  bottomOf,
  rightOf,
  separation,
  type LayoutParams,
} from "./model";
import type { LayoutRect } from "./model";
import { isPinned, movedBlock, shapesOf, type Block } from "./macro";

/**
 * Keep `grown` in place and push what is too close to it right or down.
 *
 * A pushed block pushes on. Each one moves once, clear of all that settled, so
 * this always ends. A pinned neighbour never moves: there the grown block gives
 * way.
 */
export function pushApart(
  grown: readonly Block[],
  neighbours: readonly Block[],
  params: LayoutParams,
): Block[] {
  const gap = params.groupGapCells;
  const settled = neighbours.filter(isPinned);
  let waiting = neighbours.filter((block) => !isPinned(block));
  // The list grows while it is read.
  const queue: Block[] = [];
  for (const block of grown) {
    const placed = isPinned(block) ? block : pushedClear(block, settled, gap);
    settled.push(placed);
    queue.push(placed);
  }

  for (const mover of queue) {
    const near = waiting
      .filter((block) => apart(mover, block) < gap)
      .sort((a, b) => apart(mover, a) - apart(mover, b));
    waiting = waiting.filter((block) => !near.includes(block));
    for (const block of near) {
      const pushed = pushedClear(block, settled, gap);
      settled.push(pushed);
      queue.push(pushed);
    }
  }

  const final = new Map(
    [...settled, ...waiting].map((block) => [block.id, block]),
  );
  return [...grown, ...neighbours].map((block) => cellOf(final, block.id));
}

function apart(a: Block, b: Block): number {
  const others = shapesOf(b);
  return Math.min(
    ...shapesOf(a).flatMap((one) =>
      others.map((other) => separation(one, other)),
    ),
  );
}

/** The block moved right or down, whichever is shorter, past all settled. */
function pushedClear(
  block: Block,
  settled: readonly Block[],
  gap: number,
): Block {
  const obstacles = settled.flatMap(shapesOf);
  const shapes = shapesOf(block);
  const across = distanceClear(shapes, obstacles, gap, "across");
  const down = distanceClear(shapes, obstacles, gap, "down");
  return across <= down
    ? movedBlock(block, across, 0)
    : movedBlock(block, 0, down);
}

/** How far the shapes slide one way until nothing is closer than `gap`. */
function distanceClear(
  shapes: readonly LayoutRect[],
  obstacles: readonly LayoutRect[],
  gap: number,
  way: "across" | "down",
): number {
  let distance = 0;
  for (;;) {
    let step = Infinity;
    for (const shape of shapes) {
      const moved =
        way === "across"
          ? { ...shape, col: shape.col + distance }
          : { ...shape, row: shape.row + distance };
      for (const obstacle of obstacles) {
        if (separation(moved, obstacle) >= gap) continue;
        const past =
          way === "across"
            ? rightOf(obstacle) + gap - moved.col
            : bottomOf(obstacle) + gap - moved.row;
        step = Math.min(step, past);
      }
    }
    if (step === Infinity) return distance;
    distance += step;
  }
}
