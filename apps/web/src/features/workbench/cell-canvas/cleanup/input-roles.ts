import type { LayoutSettings } from "./contract";
import {
  bottomOf,
  cellOf,
  rectAt,
  type LayoutEdge,
  type LayoutItem,
  type LayoutPoint,
  type LayoutRect,
} from "./model";
import { freeRows } from "./search";

type Settings = Pick<
  LayoutSettings,
  "laneGapCells" | "tuckProviders" | "columnGapCells"
> &
  Partial<Pick<LayoutSettings, "algorithm" | "alignPorts">>;

interface Reader {
  id: string;
  row: number;
  wanted: number;
}

/** A terminal reader can trade equal slots without moving a downstream branch. */
function orderReaders(
  groups: Map<string, Reader[]>,
  move: (id: string, row: number) => void,
): void {
  for (const readers of groups.values()) {
    readers.sort((a, b) => a.row - b.row);
    const ordered = [...readers].sort((a, b) => a.wanted - b.wanted);
    ordered.forEach((reader, i) => move(reader.id, readers[i]!.row));
  }
}

/**
 * The median minimises total vertical travel. Give the longest run half
 * an extra vote so a wide median interval doesn't strand the last reader.
 * Check both free slots around the median without growing the flow.
 */
function nearReaders(
  box: LayoutRect,
  rows: number[],
  obstacles: LayoutRect[],
  gap: number,
  limit: number,
): number {
  rows.sort((a, b) => a - b);
  const mid = Math.floor(rows.length / 2);
  const median = Math.round((rows[mid]! + rows[rows.length - 1 - mid]!) / 2);
  const cost = (row: number) =>
    2 * rows.reduce((total, target) => total + Math.abs(row - target), 0) +
    Math.max(row - rows[0]!, rows[rows.length - 1]! - row);

  const [above, below] = freeRows({ ...box, row: median }, obstacles, gap);
  let best = box.row;
  for (const row of [below, above]) {
    if (row >= 0 && row + box.height <= limit && cost(row) < cost(best))
      best = row;
  }
  return best;
}

/**
 * Work inside the ranks already allocated by the layout. A shared service
 * follows its readers. An origin can be a reference on one wire and the
 * main input on another. Never relocate a producer with inputs of its own.
 */
export function placeSharedInputs(
  points: Map<string, LayoutPoint>,
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  settings: Settings,
): void {
  const byId = new Map(items.map((item) => [item.id, item]));
  const incoming = new Map<string, LayoutEdge[]>();
  const outgoing = new Map<string, LayoutEdge[]>();
  const fromStep = new Set<string>();
  const fromOrigin = new Set<string>();
  for (const edge of edges) {
    const inputs = incoming.get(edge.targetId) ?? [];
    inputs.push(edge);
    incoming.set(edge.targetId, inputs);
    const outputs = outgoing.get(edge.sourceId) ?? [];
    outputs.push(edge);
    outgoing.set(edge.sourceId, outputs);
    const source = cellOf(byId, edge.sourceId);
    if (
      edge.kind === "data" &&
      source.kind === "node" &&
      !source.serviceProvider
    )
      fromStep.add(edge.targetId);
    if (edge.kind === "origin") fromOrigin.add(edge.targetId);
  }
  const sources = items.filter((item) => {
    if (incoming.has(item.id)) return false;
    const outputs = outgoing.get(item.id);
    if (!outputs || new Set(outputs.map((edge) => edge.targetId)).size < 2)
      return false;
    if (item.serviceProvider)
      return (
        settings.tuckProviders && outputs.every((edge) => edge.kind === "data")
      );
    return (
      item.kind === "card" && outputs.every((edge) => edge.kind === "origin")
    );
  });
  if (!sources.length) return;

  // In a vertical layout the free direction is horizontal and ports stay
  // on the sides. Aim the right edge at the next card’s left edge.
  const vertical = settings.algorithm === "vertical";
  const boxes = new Map(
    items.map((item) => {
      const rect = rectAt(item, cellOf(points, item.id));
      return [
        item.id,
        vertical
          ? {
              col: rect.row,
              row: rect.col,
              width: rect.height,
              height: rect.width,
            }
          : rect,
      ];
    }),
  );
  function move(id: string, row: number) {
    const box = cellOf(boxes, id);
    if (box.row === row) return;
    boxes.set(id, { ...box, row });
    points.set(
      id,
      vertical ? { col: row, row: box.col } : { col: box.col, row },
    );
  }
  function offset(edge: LayoutEdge) {
    if (vertical)
      return cellOf(boxes, edge.sourceId).height + settings.columnGapCells;
    return settings.alignPorts === false
      ? 0
      : edge.sourcePortRow - edge.targetPortRow;
  }

  const shared = new Set(sources.map((item) => item.id));
  const slots = new Map<string, Reader[]>();
  for (const item of items) {
    if (item.kind !== "node" || !fromStep.has(item.id) || outgoing.has(item.id))
      continue;
    const inputs = incoming.get(item.id)!;
    if (inputs.length < 2) continue;
    const main = inputs.filter((edge) => !shared.has(edge.sourceId));
    if (main.length !== 1) continue;
    const edge = main[0]!;
    const box = cellOf(boxes, item.id);
    const source = cellOf(boxes, edge.sourceId);
    const key = [source.col, box.col, box.width, box.height].join(",");
    const group = slots.get(key) ?? [];
    group.push({
      id: item.id,
      row: box.row,
      wanted: source.row + offset(edge),
    });
    slots.set(key, group);
  }
  orderReaders(slots, move);

  const limit = Math.max(...Array.from(boxes.values(), bottomOf));
  for (const item of sources) {
    const outputs = outgoing.get(item.id)!;
    // Preserve the position that anchors a primary input, even when the
    // same card serves as a reference further along the flow.
    if (
      !outputs.every(
        ({ targetId }) =>
          fromStep.has(targetId) ||
          (item.serviceProvider && fromOrigin.has(targetId)),
      )
    )
      continue;
    const box = cellOf(boxes, item.id);
    const rows = outputs.map(
      (edge) => cellOf(boxes, edge.targetId).row - offset(edge),
    );
    const obstacles = Array.from(boxes.values()).filter((rect) => rect !== box);
    move(
      item.id,
      nearReaders(box, rows, obstacles, settings.laneGapCells, limit),
    );
  }
}
