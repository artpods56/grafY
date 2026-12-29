interface Link<T> {
  readonly other: T;
  readonly ownPort: number;
  readonly otherPort: number;
}

interface RowVertex<T> {
  position: number;
  readonly before: readonly Link<T>[];
  readonly after: readonly Link<T>[];
}

type Box = { readonly serviceProvider?: boolean };

/**
 * Compaction can leave a step midway between two branches. Work back from
 * the results and use the slack in each column to straighten a nearby wire.
 * Leave settled pairs, providers and the tracks of longer wires in place.
 */
export function alignNeighbors<T extends RowVertex<T>>(
  layers: readonly (readonly T[])[],
  laneGap: number,
  boxOf: (vertex: T) => Box | null | undefined,
  heightOf: (vertex: T) => number,
  clearance: (above: T, below: T) => number,
): void {
  const boxes = layers.flat().filter(boxOf);
  const top = Math.min(...boxes.map((v) => v.position));
  const bottom = Math.max(...boxes.map((v) => v.position + heightOf(v)));

  for (const layer of [...layers].reverse()) {
    for (const [i, vertex] of layer.entries()) {
      const box = boxOf(vertex);
      if (!box || box.serviceProvider) continue;
      const height = heightOf(vertex);
      const above = layer[i - 1];
      const below = layer[i + 1];
      let first = top;
      let last = bottom - height;
      if (above)
        first = Math.max(
          first,
          above.position + heightOf(above) + clearance(above, vertex),
        );
      if (below)
        last = Math.min(
          last,
          below.position - clearance(vertex, below) - height,
        );

      const row = vertex.position;
      let best: number | undefined;
      const targets: number[] = [];
      for (const { other, ownPort, otherPort } of [
        ...vertex.before,
        ...vertex.after,
      ]) {
        const neighbor = boxOf(other);
        if (!neighbor) continue;
        const at = other.position;
        const target = at + otherPort - ownPort;
        if (row === at || row === target) {
          best = undefined;
          break;
        }
        targets.push(target);
        if (neighbor.serviceProvider || ownPort !== otherPort) continue;
        if (at < first || at > last) continue;
        // Only bridge a normal lane gap. Distant branches keep their rows.
        if (at + heightOf(other) + laneGap < row || row + height + laneGap < at)
          continue;
        if (best === undefined || Math.abs(at - row) < Math.abs(best - row))
          best = at;
      }
      if (best === undefined) continue;
      // Do not pay for one straight run with a longer detour on its siblings.
      const travel = (at: number) =>
        targets.reduce((sum, target) => sum + Math.abs(at - target), 0);
      if (travel(best) <= travel(row)) vertex.position = best;
    }
  }
}
