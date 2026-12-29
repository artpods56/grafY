"""Level 2: frames and loose flows as rigid blocks on one canvas."""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
import re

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
    groups: Sequence[LayoutGroup],
    params: LayoutParams,
    origin: CellPoint,
) -> list[list[Block]]:
    """Keep connected blocks together and pack independent frames in rows.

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

    stages = {group.id: _stage_number(group.name) for group in groups}
    components: list[_Component] = []
    for part in flows:
        ids = {block.id for block in part}
        inside = [wire for wire in wires if wire.source in ids]
        corners = _lay_out_wired(part, inside, params)
        arranged = tuple(block.at(corners[block.id]) for block in part)
        numbers: list[int] = []
        for block in part:
            stage = stages.get(block.id)
            if stage is not None:
                numbers.append(stage)
        components.append(
            _Component(
                arranged,
                bounding_rect(block.bounds for block in arranged),
                bounding_rect(block.bounds for block in part).corner,
                min(numbers, default=None),
            )
        )

    rows: list[list[Block]] = []
    placed: list[CellRect] = []
    gap = params.group_gap_cells
    top = origin.row
    for parts_in_row in _rows_of(components, gap):
        width = sum(part.bounds.width for part in parts_in_row) + gap * (
            len(parts_in_row) - 1
        )
        # A short row can fit below the first frame even if the other
        # columns are taller. Loose flows stay below all the frames.
        row_pos = top
        if parts_in_row[0].framed:
            row_pos = origin.row
            for rect in placed:
                if rect.col < origin.col + width + gap:
                    row_pos = max(row_pos, rect.bottom + gap)
        col = origin.col
        line: list[Block] = []
        for part in parts_in_row:
            bounds = part.bounds
            line.extend(
                block.moved(col - bounds.col, row_pos - bounds.row)
                for block in part.blocks
            )
            placed.append(CellRect(col, row_pos, bounds.width, bounds.height))
            col += bounds.width + gap
            top = max(top, row_pos + bounds.height + gap)
        rows.append(line)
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


_STAGE_NUMBER = re.compile(r"^[ \t]*([0-9]{1,3})[.)][ \t]+")


@dataclass(frozen=True, slots=True)
class _Component:
    blocks: tuple[Block, ...]
    bounds: CellRect
    corner: CellPoint
    stage: int | None

    @property
    def framed(self) -> bool:
        return any(block.frame is not None for block in self.blocks)


def _stage_number(name: str) -> int | None:
    found = _STAGE_NUMBER.match(name)
    return None if found is None else int(found.group(1))


def _columns_for(parts: Sequence[_Component], gap: int) -> int:
    """Keep the largest possible fit on the same 16:9 canvas as placement."""
    best = 1
    best_score: tuple[int, int] | None = None
    for columns in range(1, len(parts) + 1):
        width = height = row_width = row_height = 0
        for index, part in enumerate(parts):
            if index % columns == 0:
                height += row_height + (gap if index else 0)
                row_width = row_height = 0
            row_width += (gap if row_width else 0) + part.bounds.width
            row_height = max(row_height, part.bounds.height)
            width = max(width, row_width)
        height += row_height
        score = max(width * 9, height * 16), width * height
        if best_score is None or score < best_score:
            best = columns
            best_score = score
    return best


def _rows_of(parts: list[_Component], gap: int) -> list[list[_Component]]:
    """Wires order a component. Numbers apply only between components."""
    framed = [part for part in parts if part.framed]
    if len(framed) < 2:
        return [[part] for part in parts]
    numbered = len({part.stage for part in framed if part.stage is not None}) >= 2
    if numbered:
        framed.sort(
            key=lambda part: (
                part.stage is None,
                part.stage if part.stage is not None else 0,
                part.corner.row,
                part.corner.col,
            )
        )
    else:
        framed.sort(key=lambda part: (part.corner.row, part.corner.col))
    columns = _columns_for(framed, gap)
    rows = [framed[index : index + columns] for index in range(0, len(framed), columns)]
    rows.extend([part] for part in parts if not part.framed)
    return rows


def _block_order(block: Block) -> tuple[int, int]:
    """Reading order of where the block stood before anything moved."""
    if block.items:
        return min(map(reading_order, block.items))
    return block.bounds.row, block.bounds.col
