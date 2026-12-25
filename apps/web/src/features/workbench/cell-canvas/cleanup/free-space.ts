/** Cells for new boxes and frames on a canvas that must not move. */
import { edgesBetween, flowParts } from "./block";
import {
  arrangedFlow,
  arrangedGroup,
  blockAt,
  boundsOf,
  frameOf,
  membersOf,
  type Block,
} from "./macro";
import {
  bottomOf,
  boundingRect,
  cellOf,
  checkCanvas,
  DEFAULT_LAYOUT_PARAMS,
  frameAround,
  origRect,
  rectsOverlap,
  rightOf,
  storedRect,
  type LayoutEdge,
  type LayoutGroup,
  type LayoutItem,
  type LayoutParams,
  type LayoutPoint,
  type LayoutRect,
  type LayoutResult,
} from "./model";
import { findFreeSpot, nearestFreeSpot } from "./search";

const CANVAS_ASPECT = 16 / 9;

/**
 * Place `newItems` where nothing stands, and move nothing else.
 *
 * New boxes that are wired together land as one laid-out flow. It goes right of
 * what feeds it, or left of what it feeds, or else beside the whole canvas. A box
 * that names a frame lands inside that frame and grows it. A group with neither
 * members nor a stored corner is a new frame, and lands whole.
 *
 * `positions` covers the new boxes only. `frames` covers every group. An empty
 * canvas starts at `origin`.
 */
export function placeInFreeSpace(
  existing: readonly LayoutItem[],
  groups: readonly LayoutGroup[],
  newItems: readonly LayoutItem[],
  edges: readonly LayoutEdge[] = [],
  params: LayoutParams = DEFAULT_LAYOUT_PARAMS,
  { origin = { col: 0, row: 0 } }: { readonly origin?: LayoutPoint } = {},
): LayoutResult {
  checkCanvas([...existing, ...newItems], groups);
  const canvas = new Canvas(existing, params, origin);
  const newFrames: LayoutGroup[] = [];
  for (const group of groups) {
    const frame = frameNow(group, membersOf(existing, group), params);
    if (frame) canvas.frames.set(group.id, frame);
    else newFrames.push(group);
  }

  for (const group of newFrames) {
    const members = membersOf(newItems, group);
    const block = arrangedGroup(group, members, edges, params);
    canvas.settle(besideCanvas(block, canvas, edges), null);
  }

  const waiting = newItems.filter((item) => !canvas.placed.has(item.id));
  for (const groupId of [null, ...canvas.frames.keys()]) {
    const added = waiting.filter((item) => item.groupId === groupId);
    for (const flow of landingFlows(added, canvas, edges)) {
      const block = arrangedFlow(flow, edges, params);
      const landed =
        groupId === null
          ? besideCanvas(block, canvas, edges)
          : insideFrame(block, groupId, canvas, edges);
      canvas.settle(landed, groupId);
    }
  }
  return {
    positions: new Map(
      newItems.map((item) => [item.id, cellOf(canvas.placed, item.id)]),
    ),
    frames: new Map(
      groups.map((group) => [group.id, cellOf(canvas.frames, group.id)]),
    ),
  };
}

/** Where the frame stands: around its members, and as large as it is drawn. */
function frameNow(
  group: LayoutGroup,
  members: readonly LayoutItem[],
  params: LayoutParams,
): LayoutRect | null {
  const stored = storedRect(group);
  const drawn = stored ? [stored] : [];
  if (members.length) drawn.push(frameOf(group, members.map(origRect), params));
  return drawn.length ? boundingRect(drawn) : null;
}

/** What stands already, and what this placement has added to it. */
class Canvas {
  readonly items: LayoutItem[];
  readonly params: LayoutParams;
  readonly origin: LayoutPoint;
  readonly frames = new Map<string, LayoutRect>();
  readonly placed = new Map<string, LayoutPoint>();

  constructor(
    existing: readonly LayoutItem[],
    params: LayoutParams,
    origin: LayoutPoint,
  ) {
    this.items = [...existing];
    this.params = params;
    this.origin = origin;
  }

  members(groupId: string | null): LayoutRect[] {
    return this.items.filter((item) => item.groupId === groupId).map(origRect);
  }

  framesExcept(groupId: string | null): LayoutRect[] {
    return [...this.frames].flatMap(([id, frame]) =>
      id === groupId ? [] : [frame],
    );
  }

  settle(block: Block, groupId: string | null): void {
    for (const item of block.items) {
      const cell = cellOf(block.cells, item.id);
      this.placed.set(item.id, cell);
      this.items.push({ ...item, origCol: cell.col, origRow: cell.row });
    }
    if (block.frame) this.frames.set(block.id, block.frame);
    if (groupId !== null)
      this.frames.set(groupId, this.grownFrame(groupId, boundsOf(block)));
  }

  grownFrame(groupId: string, added: LayoutRect): LayoutRect {
    return boundingRect([
      cellOf(this.frames, groupId),
      frameAround(added, this.params),
    ]);
  }
}

/** Each flow with a wire to the canvas alone, and all the others together. */
function landingFlows(
  items: readonly LayoutItem[],
  canvas: Canvas,
  edges: readonly LayoutEdge[],
): LayoutItem[][] {
  const standing = new Set(canvas.items.map((item) => item.id));
  const wired = new Set<string>();
  for (const { sourceId, targetId } of edges) {
    if (standing.has(targetId)) wired.add(sourceId);
    if (standing.has(sourceId)) wired.add(targetId);
  }
  const anchored = flowParts(items, edgesBetween(items, edges)).filter((part) =>
    part.some((item) => wired.has(item.id)),
  );
  const anchoredIds = new Set(anchored.flat().map((item) => item.id));
  const rest = items.filter((item) => !anchoredIds.has(item.id));
  return rest.length ? [...anchored, rest] : anchored;
}

/** The cell a block would like, and the columns its wires allow. */
interface Anchor {
  readonly cell: LayoutPoint;
  readonly minCol?: number;
  readonly maxCol?: number;
}

function medianLow(values: readonly number[]): number {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.floor((ordered.length - 1) / 2)]!;
}

/** Beside what the block is wired to, with the first ports level. */
function anchorFor(
  block: Block,
  groupId: string | null,
  canvas: Canvas,
  edges: readonly LayoutEdge[],
  inset: number,
): Anchor | null {
  const { params } = canvas;
  const standing = new Map(canvas.items.map((item) => [item.id, item]));
  const bounds = boundsOf(block);
  const side = (item: LayoutItem): readonly [LayoutRect, gap: number] => {
    if (item.groupId === groupId && !block.frame)
      return [origRect(item), params.columnGapCells];
    const shape =
      item.groupId === null
        ? origRect(item)
        : cellOf(canvas.frames, item.groupId);
    return [shape, params.groupGapCells + inset];
  };

  const left: number[] = [];
  const rows: number[] = [];
  for (const edge of edges) {
    const source = standing.get(edge.sourceId);
    const target = block.cells.get(edge.targetId);
    if (!source || !target) continue;
    const [shape, gap] = side(source);
    left.push(rightOf(shape) + gap);
    const port = target.row - bounds.row + edge.targetPortRow;
    rows.push(source.origRow + edge.sourcePortRow - port);
  }
  if (left.length) {
    const col = Math.max(...left);
    return { cell: { col, row: medianLow(rows) }, minCol: col };
  }

  const right: number[] = [];
  for (const edge of edges) {
    const source = block.cells.get(edge.sourceId);
    const target = standing.get(edge.targetId);
    if (!source || !target) continue;
    const [shape, gap] = side(target);
    right.push(shape.col - gap - bounds.width);
    const port = source.row - bounds.row + edge.sourcePortRow;
    rows.push(target.origRow + edge.targetPortRow - port);
  }
  if (right.length) {
    const col = Math.min(...right);
    return { cell: { col, row: medianLow(rows) }, maxCol: col };
  }
  return null;
}

/** Right of everything and below it, the more compact canvas first. */
function beside(
  taken: LayoutRect,
  block: LayoutRect,
  gaps: { readonly across: number; readonly down: number },
): readonly [LayoutPoint, LayoutPoint] {
  const right = { col: rightOf(taken) + gaps.across, row: taken.row };
  const below = { col: taken.col, row: bottomOf(taken) + gaps.down };
  const extent = (corner: LayoutPoint) => {
    const whole = boundingRect([taken, { ...block, ...corner }]);
    return Math.max(whole.width / CANVAS_ASPECT, whole.height);
  };
  return extent(right) <= extent(below) ? [right, below] : [below, right];
}

function inflated(rect: LayoutRect, by: number): LayoutRect {
  return {
    col: rect.col - by,
    row: rect.row - by,
    width: rect.width + 2 * by,
    height: rect.height + 2 * by,
  };
}

/** A loose flow or a new frame on the canvas itself. */
function besideCanvas(
  block: Block,
  canvas: Canvas,
  edges: readonly LayoutEdge[],
): Block {
  const { params } = canvas;
  const boxes = canvas.members(null);
  const frames = canvas.framesExcept(null);
  if (!boxes.length && !frames.length) return blockAt(block, canvas.origin);
  const anchor = anchorFor(block, null, canvas, edges, 0);
  if (!anchor) {
    const gap = params.groupGapCells;
    const [corner] = beside(
      boundingRect([...boxes, ...frames]),
      boundsOf(block),
      { across: gap, down: gap },
    );
    return blockAt(block, corner);
  }

  const gap = params.laneGapCells;
  const margin = params.groupGapCells - gap;
  const obstacles = [
    ...frames.map((frame) => inflated(frame, margin)),
    ...(block.frame ? boxes.map((box) => inflated(box, margin)) : boxes),
  ];
  const wanted = boundsOf(blockAt(block, anchor.cell));
  return blockAt(
    block,
    nearestFreeSpot(wanted, obstacles, {
      gap,
      keepsGap: true,
      minCol: anchor.minCol,
      maxCol: anchor.maxCol,
    }),
  );
}

/**
 * New members of a frame that stays where it is and may only grow.
 *
 * It grows towards free canvas when there is any. A frame walled in on every
 * side still takes its new members, since moving a neighbour is not allowed.
 */
function insideFrame(
  block: Block,
  groupId: string,
  canvas: Canvas,
  edges: readonly LayoutEdge[],
): Block {
  const { params } = canvas;
  const frame = cellOf(canvas.frames, groupId);
  const members = canvas.members(groupId);
  const inset = params.framePaddingCells + params.frameHeaderCells;
  const outside = [...canvas.members(null), ...canvas.framesExcept(groupId)];
  const freeSide = outside.filter((shape) => !rectsOverlap(shape, frame));

  const frameStaysClear = (corner: LayoutPoint) => {
    const grown = canvas.grownFrame(groupId, boundsOf(blockAt(block, corner)));
    return !freeSide.some((shape) => rectsOverlap(grown, shape));
  };

  let anchor = anchorFor(block, groupId, canvas, edges, inset);
  if (!anchor && members.length) {
    const corners = beside(boundingRect(members), boundsOf(block), {
      across: params.columnGapCells,
      down: params.componentGapCells,
    });
    anchor = { cell: corners.find(frameStaysClear) ?? corners[0] };
  }
  anchor ??= {
    cell: { col: frame.col + params.framePaddingCells, row: frame.row + inset },
  };
  const wanted = boundsOf(blockAt(block, anchor.cell));
  const obstacles = [
    ...members,
    ...outside.map((shape) => inflated(shape, inset)),
  ];
  const options = {
    gap: params.laneGapCells,
    keepsGap: true,
    minCol: anchor.minCol,
    maxCol: anchor.maxCol,
  };
  return blockAt(
    block,
    findFreeSpot(wanted, obstacles, { ...options, accept: frameStaysClear }) ??
      nearestFreeSpot(wanted, obstacles, options),
  );
}
