"""Cells for new boxes and frames on a canvas that must not move."""

import statistics
from collections.abc import Sequence
from dataclasses import dataclass, replace

from grafy_core.layout.block import edges_between, flow_parts
from grafy_core.layout.macro import (
    Block,
    arranged_flow,
    arranged_group,
    frame_of,
    members_of,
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
from grafy_core.layout.search import find_free_spot, nearest_free_spot

_CANVAS_ASPECT = 16 / 9


def place_in_free_space(
    existing: Sequence[LayoutItem],
    groups: Sequence[LayoutGroup],
    new_items: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge] = (),
    params: LayoutParams | None = None,
    *,
    origin: CellPoint | None = None,
) -> LayoutResult:
    """Place ``new_items`` where nothing stands, and move nothing else.

    New boxes that are wired together land as one laid-out flow. It goes right
    of what feeds it, or left of what it feeds, or else beside the whole
    canvas. A box that names a frame lands inside that frame and grows it. A
    group with neither members nor a stored corner is a new frame, and lands
    whole.

    ``positions`` covers the new boxes only. ``frames`` covers every group.
    An empty canvas starts at ``origin``.
    """
    params = params or LayoutParams()
    check_canvas([*existing, *new_items], groups)
    canvas = _Canvas(list(existing), {}, params, origin or CellPoint(0, 0))
    new_frames: list[LayoutGroup] = []
    for group in groups:
        frame = _frame_now(group, members_of(existing, group), params)
        if frame is None:
            new_frames.append(group)
        else:
            canvas.frames[group.id] = frame

    for group in new_frames:
        members = members_of(new_items, group)
        block = arranged_group(group, members, edges, params)
        canvas.settle(_beside_canvas(block, canvas, edges))

    waiting = [item for item in new_items if item.id not in canvas.placed]
    for group_id in [None, *canvas.frames]:
        added = [item for item in waiting if item.group_id == group_id]
        for flow in _landing_flows(added, canvas, edges):
            block = arranged_flow(flow, edges, params)
            if group_id is None:
                canvas.settle(_beside_canvas(block, canvas, edges))
            else:
                canvas.settle(_inside_frame(block, group_id, canvas, edges), group_id)
    return LayoutResult(
        {item.id: canvas.placed[item.id] for item in new_items},
        {group.id: canvas.frames[group.id] for group in groups},
    )


def _frame_now(
    group: LayoutGroup, members: Sequence[LayoutItem], params: LayoutParams
) -> CellRect | None:
    """Where the frame stands: around its members, and as large as it is drawn."""
    drawn = [group.stored_rect] if group.stored_rect is not None else []
    if members:
        drawn.append(frame_of(group, [item.orig_rect for item in members], params))
    return bounding_rect(drawn) if drawn else None


class _Canvas:
    """What stands already, and what this placement has added to it."""

    def __init__(
        self,
        items: list[LayoutItem],
        frames: dict[str, CellRect],
        params: LayoutParams,
        origin: CellPoint,
    ) -> None:
        self.items = items
        self.frames = frames
        self.params = params
        self.origin = origin
        self.placed: dict[str, CellPoint] = {}

    def members(self, group_id: str | None) -> list[CellRect]:
        return [item.orig_rect for item in self.items if item.group_id == group_id]

    def frames_except(self, group_id: str | None) -> list[CellRect]:
        return [frame for name, frame in self.frames.items() if name != group_id]

    def settle(self, block: Block, group_id: str | None = None) -> None:
        self.placed |= block.cells
        for item in block.items:
            cell = block.cells[item.id]
            self.items.append(replace(item, orig_col=cell.col, orig_row=cell.row))
        if block.frame is not None:
            self.frames[block.id] = block.frame
        if group_id is not None:
            self.frames[group_id] = self.grown_frame(group_id, block.bounds)

    def grown_frame(self, group_id: str, added: CellRect) -> CellRect:
        return bounding_rect([self.frames[group_id], self.params.frame_around(added)])


def _landing_flows(
    items: Sequence[LayoutItem], canvas: _Canvas, edges: Sequence[LayoutEdge]
) -> list[list[LayoutItem]]:
    """Each flow with a wire to the canvas alone, and all the others together."""
    standing = {item.id for item in canvas.items}
    wired = {edge.source_id for edge in edges if edge.target_id in standing}
    wired |= {edge.target_id for edge in edges if edge.source_id in standing}
    parts = flow_parts(items, edges_between(items, edges))
    anchored = [part for part in parts if any(item.id in wired for item in part)]
    anchored_ids = {item.id for part in anchored for item in part}
    rest = [item for item in items if item.id not in anchored_ids]
    return [*anchored, rest] if rest else anchored


@dataclass(frozen=True, slots=True)
class _Anchor:
    """The cell a block would like, and the columns its wires allow."""

    cell: CellPoint
    min_col: int | None = None
    max_col: int | None = None


def _anchor(
    block: Block,
    group_id: str | None,
    canvas: _Canvas,
    edges: Sequence[LayoutEdge],
    *,
    inset: int,
) -> _Anchor | None:
    """Beside what the block is wired to, with the first ports level."""
    params = canvas.params
    standing = {item.id: item for item in canvas.items}
    bounds = block.bounds

    def side(item: LayoutItem) -> tuple[CellRect, int]:
        if item.group_id == group_id and block.frame is None:
            return item.orig_rect, params.column_gap_cells
        shape = item.orig_rect
        if item.group_id is not None:
            shape = canvas.frames[item.group_id]
        return shape, params.group_gap_cells + inset

    left: list[int] = []
    rows: list[int] = []
    for edge in edges:
        if edge.source_id in standing and edge.target_id in block.cells:
            source = standing[edge.source_id]
            shape, gap = side(source)
            left.append(shape.right + gap)
            port = block.cells[edge.target_id].row - bounds.row + edge.target_port_row
            rows.append(source.orig_row + edge.source_port_row - port)
    if left:
        col = max(left)
        return _Anchor(CellPoint(col, statistics.median_low(rows)), min_col=col)

    right: list[int] = []
    for edge in edges:
        if edge.source_id in block.cells and edge.target_id in standing:
            target = standing[edge.target_id]
            shape, gap = side(target)
            right.append(shape.col - gap - bounds.width)
            port = block.cells[edge.source_id].row - bounds.row + edge.source_port_row
            rows.append(target.orig_row + edge.target_port_row - port)
    if right:
        col = min(right)
        return _Anchor(CellPoint(col, statistics.median_low(rows)), max_col=col)
    return None


def _beside(
    taken: CellRect, block: CellRect, *, across: int, down: int
) -> tuple[CellPoint, CellPoint]:
    """Right of everything and below it, the more compact canvas first."""
    right = CellPoint(taken.right + across, taken.row)
    below = CellPoint(taken.col, taken.bottom + down)

    def extent(corner: CellPoint) -> float:
        whole = bounding_rect(
            [taken, CellRect(corner.col, corner.row, block.width, block.height)]
        )
        return max(whole.width / _CANVAS_ASPECT, whole.height)

    return (right, below) if extent(right) <= extent(below) else (below, right)


def _inflated(rect: CellRect, by: int) -> CellRect:
    return CellRect(
        rect.col - by, rect.row - by, rect.width + 2 * by, rect.height + 2 * by
    )


def _beside_canvas(block: Block, canvas: _Canvas, edges: Sequence[LayoutEdge]) -> Block:
    """A loose flow or a new frame on the canvas itself."""
    params = canvas.params
    boxes, frames = canvas.members(None), canvas.frames_except(None)
    if not boxes and not frames:
        return block.at(canvas.origin)
    anchor = _anchor(block, None, canvas, edges, inset=0)
    if anchor is None:
        gap = params.group_gap_cells
        corner, _ = _beside(
            bounding_rect([*boxes, *frames]), block.bounds, across=gap, down=gap
        )
        return block.at(corner)

    gap = params.lane_gap_cells
    margin = params.group_gap_cells - gap
    obstacles = [_inflated(frame, margin) for frame in frames]
    obstacles += (
        boxes if block.frame is None else [_inflated(box, margin) for box in boxes]
    )
    spot = nearest_free_spot(
        block.at(anchor.cell).bounds,
        obstacles,
        gap=gap,
        keeps_gap=True,
        min_col=anchor.min_col,
        max_col=anchor.max_col,
    )
    return block.at(spot)


def _inside_frame(
    block: Block, group_id: str, canvas: _Canvas, edges: Sequence[LayoutEdge]
) -> Block:
    """New members of a frame that stays where it is and may only grow.

    It grows towards free canvas when there is any. A frame walled in on every
    side still takes its new members, since moving a neighbour is not allowed.
    """
    params = canvas.params
    frame = canvas.frames[group_id]
    members = canvas.members(group_id)
    inset = params.frame_padding_cells + params.frame_header_cells
    anchor = _anchor(block, group_id, canvas, edges, inset=inset)
    outside = [*canvas.members(None), *canvas.frames_except(group_id)]
    already_met = {shape for shape in outside if shape.overlaps(frame)}
    free_side = [shape for shape in outside if shape not in already_met]

    def frame_stays_clear(corner: CellPoint) -> bool:
        grown = canvas.grown_frame(group_id, block.at(corner).bounds)
        return not any(grown.overlaps(shape) for shape in free_side)

    if anchor is None and members:
        corners = _beside(
            bounding_rect(members),
            block.bounds,
            across=params.column_gap_cells,
            down=params.component_gap_cells,
        )
        clear = [corner for corner in corners if frame_stays_clear(corner)]
        anchor = _Anchor(clear[0] if clear else corners[0])
    if anchor is None:
        anchor = _Anchor(
            CellPoint(frame.col + params.frame_padding_cells, frame.row + inset)
        )
    wanted = block.at(anchor.cell).bounds
    obstacles = [*members, *(_inflated(shape, inset) for shape in outside)]
    spot = find_free_spot(
        wanted,
        obstacles,
        gap=params.lane_gap_cells,
        accept=frame_stays_clear,
        keeps_gap=True,
        min_col=anchor.min_col,
        max_col=anchor.max_col,
    )
    if spot is None:
        spot = nearest_free_spot(
            wanted,
            obstacles,
            gap=params.lane_gap_cells,
            keeps_gap=True,
            min_col=anchor.min_col,
            max_col=anchor.max_col,
        )
    return block.at(spot)
