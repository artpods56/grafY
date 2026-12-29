/** Level 2: frames and loose flows as rigid blocks on one canvas. */
import {
  compareReading,
  edgesBetween,
  firstRead,
  flowParts,
  layOutMembers,
  wrapStrip,
} from "./block";
import { layOutFlow, type FlowBox, type FlowLink } from "./flow";
import {
  bottomOf,
  boundingRect,
  cellOf,
  frameAround,
  movedRect,
  origCorner,
  origRect,
  rectAt,
  storedRect,
  type LayoutEdge,
  type LayoutGroup,
  type LayoutItem,
  type LayoutParams,
  type LayoutPoint,
  type LayoutRect,
} from "./model";
import { connectedComponents, stronglyConnectedComponents } from "./ranking";

/**
 * A frame with its members, or a loose flow. It only moves as a whole.
 *
 * `cells` and `frame` are on the canvas. A block without a frame still keeps its
 * rectangle to itself.
 */
export interface Block {
  readonly id: string;
  readonly items: readonly LayoutItem[];
  readonly cells: ReadonlyMap<string, LayoutPoint>;
  readonly frame: LayoutRect | null;
}

/** What others must not touch: the frame, or each loose box. */
export function shapesOf(block: Block): readonly LayoutRect[] {
  if (block.frame) return [block.frame];
  return block.items.map((item) => rectAt(item, cellOf(block.cells, item.id)));
}

export function boundsOf(block: Block): LayoutRect {
  return boundingRect(shapesOf(block));
}

export function isPinned(block: Block): boolean {
  return block.items.some((item) => item.pinned);
}

/** Neither a frame with members nor a flow: it can wait in the strip. */
function canPark(block: Block): boolean {
  return block.frame ? block.items.length === 0 : block.items.length === 1;
}

export function movedBlock(block: Block, cols: number, rows: number): Block {
  return {
    ...block,
    cells: new Map(
      [...block.cells].map(([id, cell]) => [
        id,
        { col: cell.col + cols, row: cell.row + rows },
      ]),
    ),
    frame: block.frame && movedRect(block.frame, cols, rows),
  };
}

export function blockAt(block: Block, corner: LayoutPoint): Block {
  const bounds = boundsOf(block);
  return movedBlock(block, corner.col - bounds.col, corner.row - bounds.row);
}

export function membersOf(
  items: readonly LayoutItem[],
  group: LayoutGroup,
): LayoutItem[] {
  return items.filter((item) => item.groupId === group.id);
}

/** The outer box of a frame: its members with padding, or its own size. */
export function frameOf(
  group: LayoutGroup,
  rects: readonly LayoutRect[],
  params: LayoutParams,
): LayoutRect {
  if (rects.length) return frameAround(boundingRect(rects), params);
  return (
    storedRect(group) ?? {
      col: 0,
      row: 0,
      width: group.minWidthCells,
      height: group.minHeightCells,
    }
  );
}

function standingCells(
  items: readonly LayoutItem[],
): ReadonlyMap<string, LayoutPoint> {
  return new Map(items.map((item) => [item.id, origCorner(item)]));
}

/** A frame as it is now, before anything moves. */
export function standingGroup(
  group: LayoutGroup,
  members: readonly LayoutItem[],
  params: LayoutParams,
): Block {
  return {
    id: group.id,
    items: members,
    cells: standingCells(members),
    frame: frameOf(group, members.map(origRect), params),
  };
}

/** A block id no frame has, since a frame may share its id with a box. */
export function flowId(items: readonly LayoutItem[]): string {
  return `flow:${items[0]!.id}`;
}

export function standingFlow(items: readonly LayoutItem[]): Block {
  return {
    id: flowId(items),
    items,
    cells: standingCells(items),
    frame: null,
  };
}

/** A frame with its inside laid out again, still at its old corner. */
export function arrangedGroup(
  group: LayoutGroup,
  members: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  params: LayoutParams,
): Block {
  const standing = standingGroup(group, members, params);
  if (!members.length) return standing;
  const cells = layOutMembers(members, edges, params);
  const rects = members.map((item) => rectAt(item, cellOf(cells, item.id)));
  const frame = frameOf(group, rects, params);
  return blockAt({ ...standing, cells, frame }, boundsOf(standing));
}

export function arrangedFlow(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  params: LayoutParams,
): Block {
  const cells = layOutMembers(items, edges, params);
  return blockAt(
    { id: flowId(items), items, cells, frame: null },
    boundingRect(items.map(origRect)),
  );
}

/** The connected flows no frame holds, without the notes. */
export function looseFlows(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
): LayoutItem[][] {
  const loose = items.filter((item) => item.groupId === null);
  return flowParts(loose, edgesBetween(loose, edges));
}

function wiresBetween(
  blocks: readonly Block[],
  edges: readonly LayoutEdge[],
): FlowLink[] {
  const owner = new Map(
    blocks.flatMap((block) =>
      block.items.map((item) => [item.id, block] as const),
    ),
  );
  const portRow = (block: Block, itemId: string, row: number) =>
    cellOf(block.cells, itemId).row - boundsOf(block).row + row;
  const wires: FlowLink[] = [];
  const items = blocks.flatMap((block) => block.items);
  for (const edge of edgesBetween(items, edges)) {
    const source = cellOf(owner, edge.sourceId);
    const target = cellOf(owner, edge.targetId);
    if (source === target) continue;
    wires.push({
      source: source.id,
      target: target.id,
      sourceRow: portRow(source, edge.sourceId, edge.sourcePortRow),
      targetRow: portRow(target, edge.targetId, edge.targetPortRow),
    });
  }
  return wires;
}

/**
 * Corners of blocks that wires connect, from (0, 0).
 *
 * Frames that feed each other in a circle have no order. Each such circle becomes
 * one larger block first, which leaves a graph without cycles.
 */
function layOutWired(
  blocks: readonly Block[],
  wires: readonly FlowLink[],
  params: LayoutParams,
): ReadonlyMap<string, LayoutPoint> {
  const bounds = new Map(blocks.map((block) => [block.id, boundsOf(block)]));
  const spacing = {
    columnGap: params.groupGapCells,
    laneGap: params.groupGapCells,
    stackGap: params.groupGapCells,
    tuckProviders: false,
  };
  const boxOf = (id: string, { width, height }: LayoutRect): FlowBox => ({
    id,
    width,
    height,
  });

  const circleOf = new Map<string, string>();
  const inner = new Map<string, LayoutPoint>();
  const circles: FlowBox[] = [];
  for (const circle of stronglyConnectedComponents(
    [...bounds.keys()],
    wires.map((wire) => [wire.source, wire.target] as const),
  )) {
    const name = circle[0]!;
    const inside = new Set(circle);
    const corners = layOutFlow(
      circle.map((id) => boxOf(id, cellOf(bounds, id))),
      wires.filter(
        (wire) => inside.has(wire.source) && inside.has(wire.target),
      ),
      spacing,
    );
    for (const id of circle) {
      inner.set(id, cellOf(corners, id));
      circleOf.set(id, name);
    }
    circles.push(
      boxOf(
        name,
        boundingRect(
          circle.map((id) => ({
            ...cellOf(bounds, id),
            ...cellOf(corners, id),
          })),
        ),
      ),
    );
  }
  const links = wires.flatMap((wire): FlowLink[] => {
    const source = cellOf(circleOf, wire.source);
    const target = cellOf(circleOf, wire.target);
    if (source === target) return [];
    return [
      {
        source,
        target,
        sourceRow: cellOf(inner, wire.source).row + wire.sourceRow,
        targetRow: cellOf(inner, wire.target).row + wire.targetRow,
      },
    ];
  });
  const outer = layOutFlow(circles, links, spacing);
  return new Map(
    blocks.map(({ id }) => {
      const circle = cellOf(outer, cellOf(circleOf, id));
      const within = cellOf(inner, id);
      return [
        id,
        { col: circle.col + within.col, row: circle.row + within.row },
      ];
    }),
  );
}

interface Component {
  readonly blocks: readonly Block[];
  readonly bounds: LayoutRect;
  readonly corner: LayoutPoint;
  readonly framed: boolean;
  readonly stage: number | undefined;
}

function stageNumber(name: string | undefined): number | undefined {
  const match = /^[ \t]*([0-9]{1,3})[.)][ \t]+/.exec(name ?? "");
  return match ? Number(match[1]) : undefined;
}

/** Keep the largest possible fit on the same 16:9 canvas as free placement. */
function columnsFor(parts: readonly Component[], gap: number): number {
  let best = 1;
  let bestFit = Infinity;
  let bestArea = Infinity;
  for (let columns = 1; columns <= parts.length; columns++) {
    let width = 0;
    let height = 0;
    let rowWidth = 0;
    let rowHeight = 0;
    for (const [i, { bounds }] of parts.entries()) {
      if (i % columns === 0) {
        height += rowHeight + (i ? gap : 0);
        rowWidth = 0;
        rowHeight = 0;
      }
      rowWidth += (rowWidth ? gap : 0) + bounds.width;
      rowHeight = Math.max(rowHeight, bounds.height);
      width = Math.max(width, rowWidth);
    }
    height += rowHeight;
    const fit = Math.max(width * 9, height * 16);
    const area = width * height;
    if (fit < bestFit || (fit === bestFit && area < bestArea)) {
      best = columns;
      bestFit = fit;
      bestArea = area;
    }
  }
  return best;
}

/** Wires determine order inside a component. Numbers apply only between components. */
function rowsOf(parts: readonly Component[], gap: number): Component[][] {
  const framed = parts.filter((part) => part.framed);
  if (framed.length < 2) return parts.map((part) => [part]);
  const numbered =
    new Set(framed.flatMap(({ stage }) => (stage === undefined ? [] : [stage])))
      .size >= 2;
  framed.sort((a, b) => {
    if (numbered && a.stage !== b.stage)
      return (a.stage ?? Infinity) - (b.stage ?? Infinity);
    return compareReading(a.corner, b.corner);
  });
  const columns = columnsFor(framed, gap);
  const rows: Component[][] = [];
  for (let i = 0; i < framed.length; i += columns)
    rows.push(framed.slice(i, i + columns));
  for (const part of parts) if (!part.framed) rows.push([part]);
  return rows;
}

/**
 * Each connected component moves as a unit. Independent frames can share a
 * row. Return rigid rows so the caller can still clear pinned obstacles.
 */
export function arrangeBlocks(
  blocks: readonly Block[],
  edges: readonly LayoutEdge[],
  groups: readonly LayoutGroup[],
  params: LayoutParams,
  origin: LayoutPoint,
): Block[][] {
  const wires = wiresBetween(blocks, edges);
  const byId = new Map(blocks.map((block) => [block.id, block]));
  const parts = connectedComponents(
    [...byId.keys()],
    wires.map((wire) => [wire.source, wire.target] as const),
  ).map((part) => part.map((id) => cellOf(byId, id)));
  const isParked = (part: readonly Block[]) =>
    part.length === 1 && canPark(part[0]!);
  const parked = parts
    .filter(isParked)
    .flat()
    .sort((a, b) => compareReading(blockCorner(a), blockCorner(b)));
  const firstCorner = (part: readonly Block[]) =>
    part
      .map(blockCorner)
      .reduce((first, corner) =>
        compareReading(corner, first) < 0 ? corner : first,
      );
  const flows = parts
    .filter((part) => !isParked(part))
    .sort((a, b) => compareReading(firstCorner(a), firstCorner(b)));

  const stages = new Map(groups.map((g) => [g.id, stageNumber(g.name)]));
  const components = flows.map((part): Component => {
    const ids = new Set(part.map((block) => block.id));
    const corners = layOutWired(
      part,
      wires.filter((wire) => ids.has(wire.source)),
      params,
    );
    const arranged = part.map((block) =>
      blockAt(block, cellOf(corners, block.id)),
    );
    const numbers = part.flatMap((block) => {
      const stage = stages.get(block.id);
      return stage === undefined ? [] : [stage];
    });
    return {
      blocks: arranged,
      bounds: boundingRect(arranged.map(boundsOf)),
      corner: boundingRect(part.map(boundsOf)),
      framed: part.some((block) => block.frame),
      stage: numbers.length ? Math.min(...numbers) : undefined,
    };
  });
  const rows: Block[][] = [];
  const placed: LayoutRect[] = [];
  const gap = params.groupGapCells;
  let top = origin.row;
  for (const parts of rowsOf(components, gap)) {
    const width = parts.reduce((w, part) => w + part.bounds.width + gap, -gap);
    // A short row can fit directly beneath the first frame even if other
    // columns are taller. Loose flows still begin below all the frames.
    let row = top;
    if (parts[0]!.framed) {
      row = origin.row;
      for (const rect of placed)
        if (rect.col < origin.col + width + gap)
          row = Math.max(row, bottomOf(rect) + gap);
    }
    let col = origin.col;
    const line: Block[] = [];
    for (const part of parts) {
      const { bounds } = part;
      line.push(
        ...part.blocks.map((block) =>
          movedBlock(block, col - bounds.col, row - bounds.row),
        ),
      );
      placed.push({ ...bounds, col, row });
      col += bounds.width + gap;
      top = Math.max(top, row + bounds.height + gap);
    }
    rows.push(line);
  }
  if (parked.length) {
    const hasFrame = parked.some((block) => block.frame);
    const cells = wrapStrip(parked.map(boundsOf), {
      gap: hasFrame ? params.groupGapCells : params.parkedGapCells,
      maxWidth: params.parkedWidthCells,
    });
    rows.push(
      parked.map((block, index) => {
        const cell = cells[index]!;
        return blockAt(block, {
          col: origin.col + cell.col,
          row: top + cell.row,
        });
      }),
    );
  }
  return rows;
}

/** Where the block was first read, before anything moved. */
function blockCorner(block: Block): LayoutPoint {
  return block.items.length ? firstRead(block.items) : boundsOf(block);
}
