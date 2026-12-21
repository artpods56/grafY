import {
  CELL_PIPE_STUB_MIN,
  CELL_SIZE,
  PUNCHED_PORT_INSET,
  TRACK_MARGIN,
  type WorldPoint,
  type cardWorldRect,
} from "./cell-model";

type Obstacle = ReturnType<typeof cardWorldRect>;

/**
 * Connect facing ports with horizontal tangents in the open space between
 * their plates. Keep the router's detour anywhere the curve would cut a card.
 * Sampling once gives both list strands, the hit target and the label solver
 * the same centre line, including on a connection drawn backwards.
 */
export function curveConnection(
  route: readonly WorldPoint[],
  obstacles: readonly Obstacle[],
  punched: boolean,
  reverse = false,
): readonly WorldPoint[] {
  const start = route[0];
  const end = route.at(-1);
  if (!start || !end || start.y === end.y) return route;
  // A gutter well draws its own stub in the router's exit direction. Keep
  // vertical exits intact so a horizontal curve cannot split off that stub.
  if (!punched && (route[1]?.x === start.x || route.at(-2)?.x === end.x))
    return route;
  const direction = reverse ? -1 : 1;
  const stub = punched ? PUNCHED_PORT_INSET + TRACK_MARGIN : CELL_PIPE_STUB_MIN;
  const width = (end.x - start.x) * direction - 2 * stub;
  if (width < CELL_SIZE) return route;

  const left = Math.min(start.x, end.x) + stub;
  const right = Math.max(start.x, end.x) - stub;
  const top = Math.min(start.y, end.y);
  const bottom = Math.max(start.y, end.y);
  const nearby = obstacles.filter(
    (box) =>
      box.x < right + TRACK_MARGIN &&
      box.x + box.width > left - TRACK_MARGIN &&
      box.y < bottom + TRACK_MARGIN &&
      box.y + box.height > top - TRACK_MARGIN,
  );

  const from = { x: start.x + direction * stub, y: start.y };
  const to = { x: end.x - direction * stub, y: end.y };
  const points = [start, from];
  const height = to.y - from.y;
  // A cubic with both control points halfway across the gap. A bounded
  // sampling budget keeps long connections cheap while dragging.
  const steps = Math.min(
    48,
    Math.max(12, Math.ceil(Math.hypot(width, height) / 12)),
  );
  let previous = from;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const point = {
      x: from.x + (to.x - from.x) * t * (1.5 - 1.5 * t + t * t),
      y: from.y + height * t * t * (3 - 2 * t),
    };
    for (const box of nearby) {
      if (
        Math.min(previous.x, point.x) < box.x + box.width + TRACK_MARGIN &&
        Math.max(previous.x, point.x) > box.x - TRACK_MARGIN &&
        Math.min(previous.y, point.y) < box.y + box.height + TRACK_MARGIN &&
        Math.max(previous.y, point.y) > box.y - TRACK_MARGIN
      )
        return route;
    }
    points.push(point);
    previous = point;
  }
  points.push(end);
  return points;
}
