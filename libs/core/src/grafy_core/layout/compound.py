"""Smart Layout of a whole canvas, or of the parts a caller names."""

from collections.abc import Collection, Mapping, Sequence
from dataclasses import replace

from grafy_core.layout.block import nearest_box, note_anchors
from grafy_core.layout.free_space import place_in_free_space
from grafy_core.layout.macro import (
    Block,
    arrange_blocks,
    arranged_flow,
    arranged_group,
    flow_id,
    frame_of,
    loose_flows,
    members_of,
    standing_flow,
    standing_group,
)
from grafy_core.layout.model import (
    CellPoint,
    CellRect,
    LayoutEdge,
    LayoutGroup,
    LayoutItem,
    LayoutParams,
    LayoutResult,
    bounding_rect,
    check_canvas,
)
from grafy_core.layout.push import push_apart
from grafy_core.layout.search import nearest_free_spot


def arrange_compound_canvas(
    items: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge] = (),
    groups: Sequence[LayoutGroup] = (),
    params: LayoutParams | None = None,
    *,
    scope_group_ids: Collection[str] | None = None,
    scope_item_ids: Collection[str] | None = None,
    origin: CellPoint | None = None,
) -> LayoutResult:
    """Lay out each frame inside, then the frames and loose flows as blocks.

    Without a scope everything is laid out from ``origin``, by default the
    corner the canvas, or what is pinned on it, starts at now. With one, only the named frames and boxes
    are laid out, in place. A neighbour moves, as a whole, only when they grew
    into it.

    Pinned items never move. A wire to an item that is not on the canvas is
    ignored. The answer depends on nothing but the arguments. An arranged canvas
    comes back as it is, except for a stray note that found no box to stand by.
    """
    params = params or LayoutParams()
    check_canvas(items, groups)
    if scope_group_ids is None and scope_item_ids is None:
        return _arrange_all(items, edges, groups, params, origin)
    return _arrange_scope(
        items,
        edges,
        groups,
        params,
        frozenset(scope_group_ids or ()),
        frozenset(scope_item_ids or ()),
    )


def _result(
    items: Sequence[LayoutItem],
    groups: Sequence[LayoutGroup],
    cells: Mapping[str, CellPoint],
    params: LayoutParams,
    empty_frames: Mapping[str, CellRect],
) -> LayoutResult:
    frames: dict[str, CellRect] = {}
    for group in groups:
        rects = [item.rect_at(cells[item.id]) for item in members_of(items, group)]
        frames[group.id] = (
            empty_frames[group.id]
            if not rects and group.id in empty_frames
            else frame_of(group, rects, params)
        )
    return LayoutResult({item.id: cells[item.id] for item in items}, frames)


def _loose_notes(items: Sequence[LayoutItem]) -> list[LayoutItem]:
    return [item for item in items if item.kind == "note" and item.group_id is None]


def _empty_frames(blocks: Sequence[Block]) -> dict[str, CellRect]:
    return {
        block.id: block.frame
        for block in blocks
        if block.frame is not None and not block.items
    }


# --- The whole canvas --------------------------------------------------------


def _arrange_all(
    items: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge],
    groups: Sequence[LayoutGroup],
    params: LayoutParams,
    origin: CellPoint | None,
) -> LayoutResult:
    fixed, free_blocks = _split_pinned(items, edges, groups, params)

    standing = [*fixed, *free_blocks]
    if origin is None and standing:
        # What is pinned says where the canvas is better than what is about to move.
        origin = bounding_rect(block.bounds for block in fixed or standing).corner
    placed = list(fixed)
    previous_top: int | None = None
    for row in arrange_blocks(
        free_blocks, edges, groups, params, origin or CellPoint(0, 0)
    ):
        cleared = _clear_of(row, fixed, placed, params, previous_top)
        placed += cleared
        previous_top = min(block.bounds.row for block in cleared)

    cells = {item_id: cell for block in placed for item_id, cell in block.cells.items()}
    cells |= _follow_notes(_loose_notes(items), standing, placed, params)
    return _result(items, groups, cells, params, _empty_frames(placed))


def _split_pinned(
    items: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge],
    groups: Sequence[LayoutGroup],
    params: LayoutParams,
) -> tuple[list[Block], list[Block]]:
    """Blocks held by a pinned item, and the ones free to go anywhere.

    A pinned item holds its whole frame or flow in place. The other boxes
    there take the free cells around it.
    """
    flows = loose_flows(items, edges)
    held_groups = {i.group_id for i in items if i.pinned and i.group_id is not None}
    held_flows = [flow for flow in flows if any(item.pinned for item in flow)]
    held = {item.id for flow in held_flows for item in flow}
    held |= {item.id for item in items if item.group_id in held_groups}

    cells = _around_pinned(
        [item for item in items if item.id in held or item.pinned],
        [group for group in groups if group.id in held_groups],
        edges,
        params,
    )

    fixed = [standing_flow([note]) for note in _loose_notes(items) if note.pinned]
    free: list[Block] = []
    for group in groups:
        members = members_of(items, group)
        if group.id not in held_groups:
            free.append(arranged_group(group, members, edges, params))
            continue
        rects = [item.rect_at(cells[item.id]) for item in members]
        fixed.append(
            Block(
                group.id,
                tuple(members),
                {item.id: cells[item.id] for item in members},
                frame_of(group, rects, params),
            )
        )
    for flow in flows:
        if flow[0].id not in held:
            free.append(arranged_flow(flow, edges, params))
            continue
        fixed.append(
            Block(
                flow_id(flow), tuple(flow), {item.id: cells[item.id] for item in flow}
            )
        )
    return fixed, free


def _around_pinned(
    items: Sequence[LayoutItem],
    groups: Sequence[LayoutGroup],
    edges: Sequence[LayoutEdge],
    params: LayoutParams,
) -> dict[str, CellPoint]:
    """Cells of pinned items and of the rest, which fill the space they leave."""
    pinned = [item for item in items if item.pinned]
    waiting = [item for item in items if not item.pinned]
    placed = place_in_free_space(pinned, groups, waiting, edges, params)
    return {item.id: item.orig_rect.corner for item in pinned} | dict(placed.positions)


def _clear_of(
    row: Sequence[Block],
    fixed: Sequence[Block],
    placed: Sequence[Block],
    params: LayoutParams,
    previous_top: int | None,
) -> list[Block]:
    """Slide a row of blocks down until it clears everything that is pinned."""
    if not fixed:
        return list(row)
    gap = params.group_gap_cells
    obstacles = [shape for block in placed for shape in block.shapes]
    # A pin can push a wide row past the short one that follows. Keep
    # their reading order so the next layout sees the same sequence.
    shift = 0
    if previous_top is not None:
        shift = max(0, previous_top + 1 - min(block.bounds.row for block in row))
    while True:
        blocked = [
            obstacle.bottom + gap - shape.row
            for block in row
            for shape in block.shapes
            for obstacle in obstacles
            if shape.moved(0, shift).separation(obstacle) < gap
        ]
        if not blocked:
            return [block.moved(0, shift) for block in row]
        shift = min(blocked)


def _follow_notes(
    notes: Sequence[LayoutItem],
    before: Sequence[Block],
    after: Sequence[Block],
    params: LayoutParams,
) -> dict[str, CellPoint]:
    """Carry each loose note along with what it stands next to.

    ``before`` holds the blocks where they stood. A note is checked against
    the final canvas even when nothing next to it moved.
    """
    landmarks: list[LayoutItem] = []
    moved_to: dict[str, CellPoint] = {}
    new_blocks = {block.id: block for block in after}
    for block in before:
        for item in block.items:
            if item.kind == "note":
                continue
            landmarks.append(item)
            moved_to[item.id] = new_blocks[block.id].cells[item.id]
    occupied = [shape for block in after for shape in block.shapes]
    occupied += [note.orig_rect for note in notes if note.pinned]
    anchors = note_anchors(notes, landmarks, params)
    cells: dict[str, CellPoint] = {}
    for note in notes:
        if note.pinned:
            cells[note.id] = note.orig_rect.corner
            continue
        landmark = anchors.get(note.id)
        rect = note.orig_rect
        if landmark is not None:
            target = moved_to[landmark.id]
            rect = rect.moved(
                target.col - landmark.orig_col, target.row - landmark.orig_row
            )
        spot = nearest_free_spot(rect, occupied, gap=params.note_gap_cells)
        cells[note.id] = spot
        occupied.append(note.rect_at(spot))
    return cells


# --- A part of it ------------------------------------------------------------


def _arrange_scope(
    items: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge],
    groups: Sequence[LayoutGroup],
    params: LayoutParams,
    group_ids: frozenset[str],
    item_ids: frozenset[str],
) -> LayoutResult:
    unknown = group_ids - {group.id for group in groups}
    unknown |= item_ids - {item.id for item in items}
    if unknown:
        raise ValueError(f"Layout scope names unknown ids: {sorted(unknown)}")

    grown: list[Block] = []
    neighbours: list[Block] = []
    before: list[Block] = []
    for group in groups:
        members = members_of(items, group)
        standing = standing_group(group, members, params)
        chosen = [
            item
            for item in members
            if not item.pinned and (group.id in group_ids or item.id in item_ids)
        ]
        if not chosen:
            neighbours.append(standing)
            continue
        before.append(standing)
        grown.append(_tidied_inside(standing, group, chosen, edges, params))

    boxes = [item for item in items if item.group_id is None and item.kind != "note"]
    chosen = [item for item in boxes if item.id in item_ids and not item.pinned]
    if chosen:
        before.append(standing_flow(chosen))
        grown.append(arranged_flow(chosen, edges, params))
    left = [item for item in boxes if item not in chosen]
    neighbours += [standing_flow(flow) for flow in loose_flows(left, edges)]
    notes = _loose_notes(items)
    neighbours += [standing_flow([note]) for note in notes if note.pinned]

    blocks = push_apart(grown, neighbours, params)
    cells = {item_id: cell for block in blocks for item_id, cell in block.cells.items()}
    standing_blocks = [*before, *neighbours]
    cells |= _follow_notes(
        _hold_far_notes(notes, neighbours, blocks, params),
        standing_blocks,
        blocks,
        params,
    )
    return _result(items, groups, cells, params, _empty_frames(blocks))


def _hold_far_notes(
    notes: Sequence[LayoutItem],
    neighbours: Sequence[Block],
    after: Sequence[Block],
    params: LayoutParams,
) -> list[LayoutItem]:
    """Pin the notes that a local change neither carries along nor covers."""
    changed = [block for block in after if block not in neighbours]
    changed_items = [item for block in changed for item in block.items]
    shapes = [shape for block in changed for shape in block.shapes]
    held: list[LayoutItem] = []
    for note in notes:
        touched = nearest_box(note, changed_items, params) is not None or any(
            note.orig_rect.overlaps(shape) for shape in shapes
        )
        held.append(note if touched else replace(note, pinned=True))
    return held


def _tidied_inside(
    standing: Block,
    group: LayoutGroup,
    chosen: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge],
    params: LayoutParams,
) -> Block:
    """A frame with some or all of its members laid out.

    It keeps its corner, unless a pinned member already holds it in place.
    """
    if len(chosen) == len(standing.items):
        return arranged_group(group, standing.items, edges, params)
    if standing.is_pinned:
        tidied = {item.id for item in chosen}
        cells = _around_pinned(
            [replace(i, pinned=i.id not in tidied) for i in standing.items],
            [replace(group, empty_col=None, empty_row=None)],
            edges,
            params,
        )
    else:
        tidy = arranged_flow(chosen, edges, params)
        others = [i.orig_rect for i in standing.items if i.id not in tidy.cells]
        spot = nearest_free_spot(tidy.bounds, others, gap=params.lane_gap_cells)
        cells = {**standing.cells, **tidy.at(spot).cells}
    rects = [item.rect_at(cells[item.id]) for item in standing.items]
    block = Block(group.id, standing.items, cells, frame_of(group, rects, params))
    return block if standing.is_pinned else block.at(standing.bounds.corner)
