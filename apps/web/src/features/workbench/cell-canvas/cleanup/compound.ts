/** Smart Layout of a whole canvas, or of the parts a caller names. */
import { nearestBox, noteAnchors } from "./block";
import { placeInFreeSpace } from "./free-space";
import {
  arrangeBlocks,
  arrangedFlow,
  arrangedGroup,
  blockAt,
  boundsOf,
  flowId,
  frameOf,
  isPinned,
  looseFlows,
  membersOf,
  movedBlock,
  shapesOf,
  standingFlow,
  standingGroup,
  type Block,
} from "./macro";
import {
  bottomOf,
  boundingRect,
  cellOf,
  checkCanvas,
  DEFAULT_LAYOUT_PARAMS,
  movedRect,
  origCorner,
  origRect,
  rectAt,
  rectsOverlap,
  separation,
  type LayoutEdge,
  type LayoutGroup,
  type LayoutItem,
  type LayoutParams,
  type LayoutPoint,
  type LayoutRect,
  type LayoutResult,
} from "./model";
import { pushApart } from "./push";
import { nearestFreeSpot } from "./search";

export interface ArrangeOptions {
  /** Frames to lay out where they stand. */
  readonly scopeGroupIds?: ReadonlySet<string>;
  /** Boxes to lay out where they stand. */
  readonly scopeItemIds?: ReadonlySet<string>;
  readonly origin?: LayoutPoint;
}

/**
 * Lay out each frame inside, then the frames and loose flows as blocks.
 *
 * Without a scope everything is laid out from `origin`, by default the corner the
 * canvas, or what is pinned on it, starts at now. With one, only the named frames
 * and boxes are laid out, in place. A neighbour moves, as a whole, only when they
 * grew into it.
 *
 * Pinned items never move. A wire to an item that is not on the canvas is
 * ignored. The answer depends on nothing but the arguments. An arranged canvas
 * comes back as it is, except for a stray note that found no box to stand by.
 */
export function arrangeCompoundCanvas(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[] = [],
  groups: readonly LayoutGroup[] = [],
  params: LayoutParams = DEFAULT_LAYOUT_PARAMS,
  { scopeGroupIds, scopeItemIds, origin }: ArrangeOptions = {},
): LayoutResult {
  checkCanvas(items, groups);
  if (!scopeGroupIds && !scopeItemIds)
    return arrangeAll(items, edges, groups, params, origin);
  return arrangeScope(
    items,
    edges,
    groups,
    params,
    scopeGroupIds ?? new Set(),
    scopeItemIds ?? new Set(),
  );
}

type Cells = ReadonlyMap<string, LayoutPoint>;

/** The frame a group has once every block stands, empty ones included. */
function resultOf(
  items: readonly LayoutItem[],
  groups: readonly LayoutGroup[],
  cells: Cells,
  blocks: readonly Block[],
  params: LayoutParams,
): LayoutResult {
  const emptyFrames = new Map<string, LayoutRect>();
  for (const block of blocks) {
    if (block.frame && !block.items.length)
      emptyFrames.set(block.id, block.frame);
  }
  return {
    positions: new Map(items.map((item) => [item.id, cellOf(cells, item.id)])),
    frames: new Map(
      groups.map((group) => {
        const rects = rectsAt(membersOf(items, group), cells);
        const empty = rects.length ? undefined : emptyFrames.get(group.id);
        return [group.id, empty ?? frameOf(group, rects, params)];
      }),
    ),
  };
}

function rectsAt(items: readonly LayoutItem[], cells: Cells): LayoutRect[] {
  return items.map((item) => rectAt(item, cellOf(cells, item.id)));
}

function cellsOf(blocks: readonly Block[]): Map<string, LayoutPoint> {
  return new Map(blocks.flatMap((block) => [...block.cells]));
}

function looseNotes(items: readonly LayoutItem[]): LayoutItem[] {
  return items.filter((item) => item.kind === "note" && item.groupId === null);
}

// --- The whole canvas --------------------------------------------------------

function arrangeAll(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  groups: readonly LayoutGroup[],
  params: LayoutParams,
  origin: LayoutPoint | undefined,
): LayoutResult {
  const { fixed, free } = splitPinned(items, edges, groups, params);
  const standing = [...fixed, ...free];
  let start = origin;
  if (!start && standing.length) {
    // What is pinned says where the canvas is better than what is about to move.
    start = boundingRect((fixed.length ? fixed : standing).map(boundsOf));
  }
  const placed = [...fixed];
  let previousTop = -Infinity;
  for (const row of arrangeBlocks(
    free,
    edges,
    groups,
    params,
    start ?? { col: 0, row: 0 },
  )) {
    const settled = fixed.length
      ? clearOf(row, placed, params, previousTop)
      : row;
    placed.push(...settled);
    previousTop = Math.min(...settled.map((block) => boundsOf(block).row));
  }

  const cells = cellsOf(placed);
  for (const [id, cell] of followNotes(
    looseNotes(items),
    standing,
    placed,
    params,
  ))
    cells.set(id, cell);
  return resultOf(items, groups, cells, placed, params);
}

/**
 * Blocks held by a pinned item, and the ones free to go anywhere.
 *
 * A pinned item holds its whole frame or flow in place. The other boxes there
 * take the free cells around it.
 */
function splitPinned(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  groups: readonly LayoutGroup[],
  params: LayoutParams,
): { readonly fixed: Block[]; readonly free: Block[] } {
  const flows = looseFlows(items, edges);
  const heldGroups = new Set<string>();
  for (const { pinned, groupId } of items) {
    if (pinned && groupId !== null) heldGroups.add(groupId);
  }
  const held = new Set<string>();
  for (const flow of flows) {
    if (flow.some((item) => item.pinned))
      for (const item of flow) held.add(item.id);
  }
  for (const { id, groupId } of items) {
    if (groupId !== null && heldGroups.has(groupId)) held.add(id);
  }

  const cells = aroundPinned(
    items.filter((item) => held.has(item.id) || item.pinned),
    groups.filter((group) => heldGroups.has(group.id)),
    edges,
    params,
  );
  const cellsFor = (members: readonly LayoutItem[]) =>
    new Map(members.map((item) => [item.id, cellOf(cells, item.id)]));

  const fixed = looseNotes(items)
    .filter((note) => note.pinned)
    .map((note) => standingFlow([note]));
  const free: Block[] = [];
  for (const group of groups) {
    const members = membersOf(items, group);
    if (!heldGroups.has(group.id)) {
      free.push(arrangedGroup(group, members, edges, params));
      continue;
    }
    fixed.push({
      id: group.id,
      items: members,
      cells: cellsFor(members),
      frame: frameOf(group, rectsAt(members, cells), params),
    });
  }
  for (const flow of flows) {
    if (!held.has(flow[0]!.id)) {
      free.push(arrangedFlow(flow, edges, params));
      continue;
    }
    fixed.push({
      id: flowId(flow),
      items: flow,
      cells: cellsFor(flow),
      frame: null,
    });
  }
  return { fixed, free };
}

/** Cells of pinned items and of the rest, which fill the space they leave. */
function aroundPinned(
  items: readonly LayoutItem[],
  groups: readonly LayoutGroup[],
  edges: readonly LayoutEdge[],
  params: LayoutParams,
): Cells {
  const pinned = items.filter((item) => item.pinned);
  const waiting = items.filter((item) => !item.pinned);
  const placed = placeInFreeSpace(pinned, groups, waiting, edges, params);
  return new Map([
    ...pinned.map((item) => [item.id, origCorner(item)] as const),
    ...placed.positions,
  ]);
}

/** Slide a row of blocks down until it clears everything that is pinned. */
function clearOf(
  row: readonly Block[],
  placed: readonly Block[],
  params: LayoutParams,
  previousTop: number,
): readonly Block[] {
  const gap = params.groupGapCells;
  const obstacles = placed.flatMap(shapesOf);
  const shapes = row.flatMap(shapesOf);
  // A pin can push a wide row past the short one that follows. Keep
  // reading order stable when the next Tidy up uses these new corners.
  const top = Math.min(...shapes.map((shape) => shape.row));
  let shift = Math.max(0, previousTop + 1 - top);
  for (;;) {
    let next = Infinity;
    for (const shape of shapes) {
      for (const obstacle of obstacles) {
        if (separation(movedRect(shape, 0, shift), obstacle) >= gap) continue;
        next = Math.min(next, bottomOf(obstacle) + gap - shape.row);
      }
    }
    if (next === Infinity)
      return row.map((block) => movedBlock(block, 0, shift));
    shift = next;
  }
}

/**
 * Carry each loose note along with what it stands next to.
 *
 * `before` holds the blocks where they stood. A note is checked against the final
 * canvas even when nothing next to it moved.
 */
function followNotes(
  notes: readonly LayoutItem[],
  before: readonly Block[],
  after: readonly Block[],
  params: LayoutParams,
): Map<string, LayoutPoint> {
  const landmarks: LayoutItem[] = [];
  const movedTo = new Map<string, LayoutPoint>();
  const newBlocks = new Map(after.map((block) => [block.id, block]));
  for (const block of before) {
    for (const item of block.items) {
      if (item.kind === "note") continue;
      landmarks.push(item);
      movedTo.set(item.id, cellOf(cellOf(newBlocks, block.id).cells, item.id));
    }
  }
  const occupied = [
    ...after.flatMap(shapesOf),
    ...notes.filter((note) => note.pinned).map(origRect),
  ];
  const anchors = noteAnchors(notes, landmarks, params);
  const cells = new Map<string, LayoutPoint>();
  for (const note of notes) {
    if (note.pinned) {
      cells.set(note.id, origCorner(note));
      continue;
    }
    const landmark = anchors.get(note.id);
    let rect = origRect(note);
    if (landmark) {
      const target = cellOf(movedTo, landmark.id);
      rect = movedRect(
        rect,
        target.col - landmark.origCol,
        target.row - landmark.origRow,
      );
    }
    const spot = nearestFreeSpot(rect, occupied, { gap: params.noteGapCells });
    cells.set(note.id, spot);
    occupied.push(rectAt(note, spot));
  }
  return cells;
}

// --- A part of it ------------------------------------------------------------

function arrangeScope(
  items: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  groups: readonly LayoutGroup[],
  params: LayoutParams,
  groupIds: ReadonlySet<string>,
  itemIds: ReadonlySet<string>,
): LayoutResult {
  const knownGroups = new Set(groups.map((group) => group.id));
  const knownItems = new Set(items.map((item) => item.id));
  const unknown = [
    ...[...groupIds].filter((id) => !knownGroups.has(id)),
    ...[...itemIds].filter((id) => !knownItems.has(id)),
  ];
  if (unknown.length)
    throw new Error(`Layout scope names unknown ids: ${unknown.join(", ")}`);

  const grown: Block[] = [];
  const neighbours: Block[] = [];
  const before: Block[] = [];
  for (const group of groups) {
    const members = membersOf(items, group);
    const standing = standingGroup(group, members, params);
    const chosen = members.filter(
      (item) =>
        !item.pinned && (groupIds.has(group.id) || itemIds.has(item.id)),
    );
    if (!chosen.length) {
      neighbours.push(standing);
      continue;
    }
    before.push(standing);
    grown.push(tidiedInside(standing, group, chosen, edges, params));
  }

  const boxes = items.filter(
    (item) => item.groupId === null && item.kind !== "note",
  );
  const chosen = boxes.filter((item) => itemIds.has(item.id) && !item.pinned);
  if (chosen.length) {
    before.push(standingFlow(chosen));
    grown.push(arrangedFlow(chosen, edges, params));
  }
  const left = boxes.filter((item) => !chosen.includes(item));
  neighbours.push(...looseFlows(left, edges).map(standingFlow));
  const notes = looseNotes(items);
  for (const note of notes) {
    if (note.pinned) neighbours.push(standingFlow([note]));
  }

  const blocks = pushApart(grown, neighbours, params);
  const cells = cellsOf(blocks);
  for (const [id, cell] of followNotes(
    holdFarNotes(notes, neighbours, blocks, params),
    [...before, ...neighbours],
    blocks,
    params,
  ))
    cells.set(id, cell);
  return resultOf(items, groups, cells, blocks, params);
}

/** Pin the notes that a local change neither carries along nor covers. */
function holdFarNotes(
  notes: readonly LayoutItem[],
  neighbours: readonly Block[],
  after: readonly Block[],
  params: LayoutParams,
): LayoutItem[] {
  // A neighbour nothing pushed comes back as the same block.
  const untouched = new Set(neighbours);
  const changed = after.filter((block) => !untouched.has(block));
  const changedItems = changed.flatMap((block) => block.items);
  const shapes = changed.flatMap(shapesOf);
  return notes.map((note) => {
    const touched =
      nearestBox(note, changedItems, params) !== null ||
      shapes.some((shape) => rectsOverlap(origRect(note), shape));
    return touched ? note : { ...note, pinned: true };
  });
}

/**
 * A frame with some or all of its members laid out.
 *
 * It keeps its corner, unless a pinned member already holds it in place.
 */
function tidiedInside(
  standing: Block,
  group: LayoutGroup,
  chosen: readonly LayoutItem[],
  edges: readonly LayoutEdge[],
  params: LayoutParams,
): Block {
  if (chosen.length === standing.items.length)
    return arrangedGroup(group, standing.items, edges, params);
  const tidied = new Set(chosen.map((item) => item.id));
  const held = isPinned(standing);
  let cells: Cells;
  if (held) {
    cells = aroundPinned(
      standing.items.map((item) => ({ ...item, pinned: !tidied.has(item.id) })),
      [{ ...group, emptyCol: null, emptyRow: null }],
      edges,
      params,
    );
  } else {
    const tidy = arrangedFlow(chosen, edges, params);
    const others = standing.items
      .filter((item) => !tidied.has(item.id))
      .map(origRect);
    const spot = nearestFreeSpot(boundsOf(tidy), others, {
      gap: params.laneGapCells,
    });
    cells = new Map([...standing.cells, ...blockAt(tidy, spot).cells]);
  }
  const block: Block = {
    ...standing,
    cells,
    frame: frameOf(group, rectsAt(standing.items, cells), params),
  };
  return held ? block : blockAt(block, boundsOf(standing));
}
