import type { WorldPoint } from "./cell-model";

export interface ChannelPipe {
  readonly id: string;
  readonly sourceKey?: string;
  readonly points: readonly WorldPoint[];
}

export interface PipeChannel {
  readonly pipeIds: readonly string[];
  readonly points: readonly WorldPoint[];
}

export interface PipeChannels {
  readonly channels: readonly PipeChannel[];
  /** Only tails cut from a shared run. All other pipes keep their full path. */
  readonly branches: ReadonlyMap<string, readonly WorldPoint[]>;
}

interface Route {
  id: string;
  points: WorldPoint[];
  next: number;
}

type Direction = "left" | "right" | "top" | "bottom";

function direction(from: WorldPoint, to: WorldPoint): Direction | null {
  if (from.y === to.y) return to.x > from.x ? "right" : "left";
  if (from.x === to.x) return to.y > from.y ? "bottom" : "top";
  return null;
}

function orthogonalPoints(points: readonly WorldPoint[]): WorldPoint[] | null {
  const result: WorldPoint[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous?.x === point.x && previous.y === point.y) continue;
    if (previous && !direction(previous, point)) return null;
    result.push(point);
  }
  return result.length > 1 ? result : null;
}

/**
 * Walk from each output to its forks, never joining later crossings.
 * Advance everyone to the nearest actual bend, even when it falls in
 * the middle of a longer straight stretch on another route.
 */
export function splitPipeChannels(pipes: readonly ChannelPipe[]): PipeChannels {
  const channels: PipeChannel[] = [];
  const branches = new Map<string, readonly WorldPoint[]>();
  const groups = new Map<string, Route[]>();
  for (const pipe of pipes) {
    if (!pipe.sourceKey) continue;
    const points = orthogonalPoints(pipe.points);
    if (!points) continue;
    const first = points[0]!;
    const key = JSON.stringify([pipe.sourceKey, first.x, first.y]);
    const group = groups.get(key) ?? [];
    group.push({ id: pipe.id, points, next: 1 });
    groups.set(key, group);
  }

  function walk(start: WorldPoint, members: Route[]) {
    const directions = new Map<Direction, Route[]>();
    for (const route of members) {
      const travel = direction(start, route.points[route.next]!)!;
      const group = directions.get(travel) ?? [];
      group.push(route);
      directions.set(travel, group);
    }
    for (const shared of directions.values()) {
      if (shared.length < 2) continue;
      const points = [start];
      let at = start;
      for (;;) {
        let distance = Infinity;
        let bend = at;
        for (const route of shared) {
          const end = route.points[route.next]!;
          const length = Math.abs(end.x - at.x) + Math.abs(end.y - at.y);
          if (length < distance) {
            distance = length;
            bend = end;
          }
        }
        at = bend;
        points.push(at);
        for (const route of shared) {
          const end = route.points[route.next]!;
          if (end.x === at.x && end.y === at.y) route.next += 1;
        }
        // Never eat the entire hit target of a branch ending on the run.
        if (shared.some((route) => route.next === route.points.length)) break;
        const first = shared[0]!;
        const travel = direction(at, first.points[first.next]!);
        if (
          shared.every(
            (route) => direction(at, route.points[route.next]!) === travel,
          )
        )
          continue;

        channels.push({ pipeIds: shared.map((route) => route.id), points });
        for (const route of shared) {
          branches.set(route.id, [at, ...route.points.slice(route.next)]);
        }
        walk(at, shared);
        break;
      }
    }
  }

  for (const group of groups.values()) walk(group[0]!.points[0]!, group);
  return { channels, branches };
}

interface ChannelRun {
  tree: number;
  points: WorldPoint[];
  startsAtTangent: boolean;
}

interface Fork {
  stem: ChannelRun;
  arms: ChannelRun[];
}

/**
 * Move the split back along the incoming wire. All arms leave along the
 * same tangent, limited by the shortest approach or exit. Keep the original
 * routes for crossing tests, so rounding a fork never joins unrelated wires.
 */
export function channelRuns(
  { channels, branches }: PipeChannels,
  radius: number,
): ReadonlyMap<readonly WorldPoint[], ChannelRun> {
  const parentById = new Map<string, Fork>();
  const runs = new Map<readonly WorldPoint[], ChannelRun>();
  const forks: Fork[] = [];
  function add(points: readonly WorldPoint[], id: string) {
    const parent = parentById.get(id);
    const tree = parent?.stem.tree ?? forks.length + 1;
    const run = { tree, points: points.slice(), startsAtTangent: false };
    runs.set(points, run);
    parent?.arms.push(run);
    return run;
  }

  // Parents appear before their subchannels, and each leaf retains the
  // last fork it traversed. Coincident coordinates alone imply no joint.
  for (const { points, pipeIds } of channels) {
    const fork: Fork = { stem: add(points, pipeIds[0]!), arms: [] };
    forks.push(fork);
    for (const id of pipeIds) parentById.set(id, fork);
  }
  for (const [id, points] of branches) add(points, id);
  if (!radius) return runs;

  for (const { stem, arms } of forks) {
    const at = stem.points.at(-1)!;
    const before = stem.points.at(-2)!;
    const dx = before.x - at.x;
    const dy = before.y - at.y;
    const length = Math.hypot(dx, dy);
    let bend = Math.min(radius, length / 2);
    for (const arm of arms) {
      const next = arm.points[1]!;
      bend = Math.min(bend, Math.hypot(next.x - at.x, next.y - at.y) / 2);
    }
    if (bend < 0.5) continue;
    const tangent = {
      x: at.x + (dx * bend) / length,
      y: at.y + (dy * bend) / length,
    };
    stem.points[stem.points.length - 1] = tangent;
    for (const arm of arms) {
      const next = arm.points[1]!;
      if (next.x === tangent.x || next.y === tangent.y) {
        arm.points[0] = tangent;
      } else {
        arm.points.unshift(tangent);
        arm.startsAtTangent = true;
      }
    }
  }
  return runs;
}
