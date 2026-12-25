"""Level 2: frames and loose flows as rigid blocks on one canvas."""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from grafy_core.layout.block import (
    edges_between,
    flow_parts,
    lay_out_members,
    reading_order,
    wrap_strip,
)
from grafy_core.layout.flow import FlowBox, FlowLink, FlowSpacing, lay_out_flow
from grafy_core.layout.model import (
    CellPoint,
    CellRect,
    LayoutEdge,
    LayoutGroup,
    LayoutItem,
    LayoutParams,
    bounding_rect,
)
from grafy_core.layout.ranking import (
    connected_components,
    strongly_connected_components,
)


@dataclass(frozen=True, slots=True)
class Block:
    """A frame with its members, or a loose flow. It only moves as a whole.

    ``cells`` and ``frame`` are on the canvas. A block without a frame still
    keeps its rectangle to itself.
    """

    id: str
    items: tuple[LayoutItem, ...]
    cells: Mapping[str, CellPoint]
    frame: CellRect | None = None

    @property
    def item_rects(self) -> list[CellRect]:
        return [item.rect_at(self.cells[item.id]) for item in self.items]

    @property
    def shapes(self) -> list[CellRect]:
        """What others must not touch: the frame, or each loose box."""
        return self.item_rects if self.frame is None else [self.frame]

    @property
    def bounds(self) -> CellRect:
        return bounding_rect(self.shapes)

    @property
    def is_single(self) -> bool:
        return self.frame is None and len(self.items) == 1

    @property
    def is_empty_frame(self) -> bool:
        return self.frame is not None and not self.items

    @property
    def is_pinned(self) -> bool:
        return any(item.pinned for item in self.items)

    def moved(self, cols: int, rows: int) -> Block:
        return Block(
            self.id,
            self.items,
            {
                item_id: CellPoint(cell.col + cols, cell.row + rows)
                for item_id, cell in self.cells.items()
            },
            None if self.frame is None else self.frame.moved(cols, rows),
        )

    def at(self, corner: CellPoint) -> Block:
        bounds = self.bounds
        return self.moved(corner.col - bounds.col, corner.row - bounds.row)


def members_of(items: Iterable[LayoutItem], group: LayoutGroup) -> list[LayoutItem]:
    return [item for item in items if item.group_id == group.id]


def frame_of(
    group: LayoutGroup, rects: Sequence[CellRect], params: LayoutParams
) -> CellRect:
    """The outer box of a frame: its members with padding, or its own size."""
    if rects:
        return params.frame_around(bounding_rect(rects))
    return group.stored_rect or CellRect(
        0, 0, group.min_width_cells, group.min_height_cells
    )


def standing_group(
    group: LayoutGroup, members: Sequence[LayoutItem], params: LayoutParams
) -> Block:
    """A frame as it is now, before anything moves."""
    return Block(
        group.id,
        tuple(members),
        {item.id: item.orig_rect.corner for item in members},
        frame_of(group, [item.orig_rect for item in members], params),
    )


def flow_id(items: Sequence[LayoutItem]) -> str:
    """A block id no frame has, since a frame may share its id with a box."""
    return f"flow:{items[0].id}"


def standing_flow(items: Sequence[LayoutItem]) -> Block:
    return Block(
        flow_id(items),
        tuple(items),
        {item.id: item.orig_rect.corner for item in items},
    )


def arranged_group(
    group: LayoutGroup,
    members: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge],
    params: LayoutParams,
) -> Block:
    """A frame with its inside laid out again, still at its old corner."""
    standing = standing_group(group, members, params)
    if not members:
        return standing
    cells = lay_out_members(members, edges, params)
    frame = frame_of(group, [item.rect_at(cells[item.id]) for item in members], params)
    return Block(group.id, tuple(members), cells, frame).at(standing.bounds.corner)


def arranged_flow(
    items: Sequence[LayoutItem], edges: Sequence[LayoutEdge], params: LayoutParams
) -> Block:
    cells = lay_out_members(items, edges, params)
    corner = bounding_rect(item.orig_rect for item in items).corner
    return Block(flow_id(items), tuple(items), cells).at(corner)


def loose_flows(
    items: Sequence[LayoutItem], edges: Sequence[LayoutEdge]
) -> list[list[LayoutItem]]:
    """The connected flows no frame holds, without the notes."""
    loose = [item for item in items if item.group_id is None]
    return flow_parts(loose, edges_between(loose, edges))


@dataclass(frozen=True, slots=True)
class _Wire:
    source: str
    target: str
    source_row: int
    target_row: int


def _wires_between(blocks: Sequence[Block], edges: Sequence[LayoutEdge]) -> list[_Wire]:
    owner = {item.id: block for block in blocks for item in block.items}
    wires: list[_Wire] = []
    for edge in edges_between([i for block in blocks for i in block.items], edges):
        source, target = owner[edge.source_id], owner[edge.target_id]
        if source is target:
            continue
        wires.append(
            _Wire(
                source.id,
                target.id,
                source.cells[edge.source_id].row
                - source.bounds.row
                + edge.source_port_row,
                target.cells[edge.target_id].row
                - target.bounds.row
                + edge.target_port_row,
            )
        )
    return wires


def _lay_out_wired(
    blocks: Sequence[Block], wires: Sequence[_Wire], params: LayoutParams
) -> dict[str, CellPoint]:
    """Corners of blocks that wires connect, from (0, 0).

    Frames that feed each other in a circle have no order. Each such circle
    becomes one larger block first, which leaves a graph without cycles.
    """
    by_id = {block.id: block for block in blocks}
    spacing = FlowSpacing(
        column_gap=params.group_gap_cells,
        lane_gap=params.group_gap_cells,
        stack_gap=params.group_gap_cells,
        tuck_providers=False,
    )

    def flow(ids: Sequence[str]) -> dict[str, CellPoint]:
        boxes = [FlowBox(i, by_id[i].bounds.width, by_id[i].bounds.height) for i in ids]
        links = [
            FlowLink(wire.source, wire.target, wire.source_row, wire.target_row)
            for wire in wires
            if wire.source in ids and wire.target in ids
        ]
        return lay_out_flow(boxes, links, spacing)

    circle_of: dict[str, str] = {}
    inner: dict[str, CellPoint] = {}
    circles: list[FlowBox] = []
    arcs = [(wire.source, wire.target) for wire in wires]
    for circle in strongly_connected_components(list(by_id), arcs):
        corners = flow(circle)
        bounds = bounding_rect(
            CellRect(
                corners[i].col,
                corners[i].row,
                by_id[i].bounds.width,
                by_id[i].bounds.height,
            )
            for i in circle
        )
        inner |= corners
        circle_of |= dict.fromkeys(circle, circle[0])
        circles.append(FlowBox(circle[0], bounds.width, bounds.height))
    links = [
        FlowLink(
            circle_of[wire.source],
            circle_of[wire.target],
            inner[wire.source].row + wire.source_row,
            inner[wire.target].row + wire.target_row,
        )
        for wire in wires
        if circle_of[wire.source] != circle_of[wire.target]
    ]
    outer = lay_out_flow(circles, links, spacing)
    return {
        block.id: CellPoint(
            outer[circle_of[block.id]].col + inner[block.id].col,
            outer[circle_of[block.id]].row + inner[block.id].row,
        )
        for block in blocks
    }


def arrange_blocks(
    blocks: Sequence[Block],
    edges: Sequence[LayoutEdge],
    params: LayoutParams,
    origin: CellPoint,
) -> list[list[Block]]:
    """Place every block, wired ones in columns and the rest below them.

    Returns the blocks in rigid rows from top to bottom, so a caller that has
    to clear an obstacle can move one row without breaking the flow in it.
    """
    wires = _wires_between(blocks, edges)
    by_id = {block.id: block for block in blocks}
    arcs = [(wire.source, wire.target) for wire in wires]
    parts = [
        [by_id[i] for i in part] for part in connected_components(list(by_id), arcs)
    ]
    parked = [
        part[0]
        for part in parts
        if len(part) == 1 and (part[0].is_single or part[0].is_empty_frame)
    ]
    parked.sort(key=_block_order)
    parked_ids = {block.id for block in parked}
    flows = [part for part in parts if part[0].id not in parked_ids]
    flows.sort(key=lambda part: min(map(_block_order, part)))

    rows: list[list[Block]] = []
    top = origin.row
    for part in flows:
        ids = {block.id for block in part}
        inside = [wire for wire in wires if wire.source in ids]
        corners = _lay_out_wired(part, inside, params)
        row = [
            block.at(
                CellPoint(
                    origin.col + corners[block.id].col, top + corners[block.id].row
                )
            )
            for block in part
        ]
        rows.append(row)
        top = max(block.bounds.bottom for block in row) + params.group_gap_cells
    if parked:
        has_frame = any(block.frame is not None for block in parked)
        cells = wrap_strip(
            [(block.bounds.width, block.bounds.height) for block in parked],
            gap=params.group_gap_cells if has_frame else params.parked_gap_cells,
            max_width=params.parked_width_cells,
        )
        rows.append(
            [
                block.at(CellPoint(origin.col + cell.col, top + cell.row))
                for block, cell in zip(parked, cells, strict=True)
            ]
        )
    return rows


def _block_order(block: Block) -> tuple[int, int]:
    """Reading order of where the block stood before anything moved."""
    if block.items:
        return min(map(reading_order, block.items))
    return block.bounds.row, block.bounds.col
