/** Level 1: lay out the boxes of one frame, or of the loose canvas, as a block. */
import { layOutFlow } from "./flow";
import { placeSharedInputs } from "./input-roles";
import {
  boundingRect,
  cellOf,
  origCorner,
  origRect,
  rectAt,
  separation,
  type LayoutEdge,
  type LayoutItem,
  type LayoutParams,
  type LayoutPoint,
  type LayoutRect,
} from "./model";
import { connectedComponents } from "./ranking";
import { nearestFreeSpot } from "./search";

/** Top to bottom, then left to right. */
export function compareReading(a: LayoutPoint, b: LayoutPoint): number {
  return a.row - b.row || a.col - b.col;
}

function byReading(a: LayoutItem, b: LayoutItem): number {
  return compareReading(origCorner(a), origCorner(b));
}

export function firstRead(items: readonly LayoutItem[]): LayoutPoint {
  return items
    .map(origCorner)
    .reduce((first, corner) =>
      compareReading(corner, first) < 0 ? corner : first,
    );
}

/** The wires with both ends in `items`. Notes and self-loops have none. */
export function edgesBetween(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
): LayoutEdge[] {
  const ids = new Set(
    items.filter((item) => item.kind !== "note").map((item) => item.id),
  );
  return edges.filter(
    ({ sourceId, targetId }) =>
      ids.has(sourceId) && ids.has(targetId) && sourceId !== targetId,
  );
}

/** Boxes that wires hold together, one part per connected flow. */
export function flowParts(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
): LayoutItem[][] {
  const byId = new Map(
    items
      .filter((item) => item.kind !== "note")
      .map((item) => [item.id, item] as const),
  );
  return connectedComponents(
    [...byId.keys()],
    edges.map((edge) => [edge.sourceId, edge.targetId] as const),
  ).map((part) => part.map((id) => cellOf(byId, id)));
}

function layOutPart(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  params: LayoutParams,
): ReadonlyMap<string, LayoutPoint> {
  const inside = edgesBetween(items, edges);
  if (params.layOutPart) return params.layOutPart(items, inside, params);
  const points = layOutFlow(
    items.map((item) => ({
      id: item.id,
      width: item.widthCells,
      height: item.heightCells,
      isCard: item.kind === "card",
      serviceProvider: item.serviceProvider,
    })),
    inside.map((edge) => ({
      source: edge.sourceId,
      target: edge.targetId,
      sourceRow: edge.sourcePortRow,
      targetRow: edge.targetPortRow,
      companion: edge.kind === "companion",
    })),
    {
      columnGap: params.columnGapCells,
      laneGap: params.laneGapCells,
      stackGap: params.stackGapCells,
      tuckProviders: params.tuckProviders,
    },
  );
  placeSharedInputs(points, items, inside, params);
  return points;
}

/** Boxes side by side in rows, a new row when the next one would not fit. */
export function wrapStrip(
  sizes: readonly { readonly width: number; readonly height: number }[],
  { gap, maxWidth }: { readonly gap: number; readonly maxWidth: number },
): LayoutPoint[] {
  let col = 0;
  let row = 0;
  let rowHeight = 0;
  return sizes.map(({ width, height }) => {
    if (col && col + width > maxWidth) {
      col = 0;
      row += rowHeight + gap;
      rowHeight = 0;
    }
    const point = { col, row };
    col += width + gap;
    rowHeight = Math.max(rowHeight, height);
    return point;
  });
}

/**
 * Cells of everything that shares a frame, from (0, 0) and never touching.
 *
 * Connected flows stack in reading order. Boxes without a wire follow in a strip
 * below them. A note keeps its distance to the box it stands next to.
 */
export function layOutMembers(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  params: LayoutParams,
): Map<string, LayoutPoint> {
  const inside = edgesBetween(items, edges);
  const parts = flowParts(items, inside);
  const flows = parts
    .filter((part) => part.length > 1)
    .sort((a, b) => compareReading(firstRead(a), firstRead(b)));
  const singles = parts
    .filter((part) => part.length === 1)
    .flat()
    .sort(byReading);
  const notes = items.filter((item) => item.kind === "note").sort(byReading);

  const points = new Map<string, LayoutPoint>();
  let row = 0;
  for (const part of flows) {
    for (const [id, point] of layOutPart(part, inside, params))
      points.set(id, { col: point.col, row: point.row + row });
    row =
      Math.max(
        ...part.map((item) => cellOf(points, item.id).row + item.heightCells),
      ) + params.componentGapCells;
  }

  if (!parts.length) {
    for (const note of notes) points.set(note.id, origCorner(note));
    return fromOrigin(items, separateNotes(notes, points, params, []));
  }

  const boxes = parts.flat();
  const anchors = noteAnchors(notes, boxes, params);
  for (;;) {
    const placed = withStripAndNotes(
      points,
      row,
      boxes,
      singles,
      notes,
      anchors,
      params,
    );
    // A crowded frame can throw a note clear of what it comments on.
    const moved = items.map((item) => {
      const { col, row } = cellOf(placed, item.id);
      return { ...item, origCol: col, origRow: row };
    });
    const near = noteAnchors(
      moved.filter((item) => item.kind === "note"),
      moved.filter((item) => item.kind !== "note"),
      params,
    );
    const stranded = [...anchors.keys()].filter((id) => !near.has(id));
    if (!stranded.length) return fromOrigin(items, placed);
    for (const id of stranded) anchors.delete(id);
  }
}

/**
 * Add the strip from `row` down, then the notes that go with a box.
 *
 * A note without an anchor says nothing about a box. It joins the strip instead
 * of stretching the frame out to where it was left.
 */
function withStripAndNotes(
  flows: ReadonlyMap<string, LayoutPoint>,
  row: number,
  boxes: readonly LayoutItem[],
  singles: readonly LayoutItem[],
  notes: readonly LayoutItem[],
  anchors: ReadonlyMap<string, LayoutItem>,
  params: LayoutParams,
): Map<string, LayoutPoint> {
  const parked = notes.filter((note) => !anchors.has(note.id));
  const strip = [...singles, ...parked];
  const cells = wrapStrip(
    strip.map((item) => ({ width: item.widthCells, height: item.heightCells })),
    { gap: params.parkedGapCells, maxWidth: params.parkedWidthCells },
  );
  const points = new Map(flows);
  for (const [index, item] of strip.entries()) {
    const cell = cells[index]!;
    points.set(item.id, { col: cell.col, row: cell.row + row });
  }
  const attached: LayoutItem[] = [];
  for (const note of notes) {
    const anchor = anchors.get(note.id);
    if (!anchor) continue;
    attached.push(note);
    const at = cellOf(points, anchor.id);
    points.set(note.id, {
      col: at.col + note.origCol - anchor.origCol,
      row: at.row + note.origRow - anchor.origRow,
    });
  }
  return separateNotes(attached, points, params, [...boxes, ...parked]);
}

/** The box a note comments on: the closest one within reach. */
export function nearestBox(
  note: LayoutItem,
  boxes: readonly LayoutItem[],
  params: LayoutParams,
): LayoutItem | null {
  let nearest: LayoutItem | null = null;
  let distance = params.noteReachCells + 1;
  for (const box of boxes) {
    const apart = Math.max(0, separation(origRect(note), origRect(box)));
    if (apart >= distance) continue;
    nearest = box;
    distance = apart;
  }
  return nearest;
}

/**
 * The box each note moves with. A note with nothing near it is left out.
 *
 * A note next to another note goes where that one goes, so a column of notes
 * beside a box stays a column.
 */
export function noteAnchors(
  notes: readonly LayoutItem[],
  boxes: readonly LayoutItem[],
  params: LayoutParams,
): Map<string, LayoutItem> {
  const anchors = new Map<string, LayoutItem>();
  for (const note of notes) {
    const box = nearestBox(note, boxes, params);
    if (box) anchors.set(note.id, box);
  }
  const reached = notes.filter((note) => anchors.has(note.id));
  let waiting = notes.filter((note) => !anchors.has(note.id));
  // The list grows while it is read.
  for (const near of reached) {
    const beside = waiting.filter((note) => nearestBox(note, [near], params));
    for (const note of beside) anchors.set(note.id, cellOf(anchors, near.id));
    waiting = waiting.filter((note) => !beside.includes(note));
    reached.push(...beside);
  }
  return anchors;
}

/** Move each note that covers something, whether or not its box moved. */
function separateNotes(
  notes: readonly LayoutItem[],
  points: ReadonlyMap<string, LayoutPoint>,
  params: LayoutParams,
  others: readonly LayoutItem[],
): Map<string, LayoutPoint> {
  const result = new Map(points);
  const occupied: LayoutRect[] = others.map((item) =>
    rectAt(item, cellOf(points, item.id)),
  );
  for (const note of notes) {
    const spot = nearestFreeSpot(
      rectAt(note, cellOf(points, note.id)),
      occupied,
      { gap: params.noteGapCells },
    );
    result.set(note.id, spot);
    occupied.push(rectAt(note, spot));
  }
  return result;
}

function fromOrigin(
  items: readonly LayoutItem[],
  points: ReadonlyMap<string, LayoutPoint>,
): Map<string, LayoutPoint> {
  const bounds = boundingRect(
    items.map((item) => rectAt(item, cellOf(points, item.id))),
  );
  return new Map(
    items.map((item) => {
      const { col, row } = cellOf(points, item.id);
      return [item.id, { col: col - bounds.col, row: row - bounds.row }];
    }),
  );
}
