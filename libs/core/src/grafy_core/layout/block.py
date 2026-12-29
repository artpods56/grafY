"""Level 1: lay out the boxes of one frame, or of the loose canvas, as a block."""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace

from grafy_core.layout.flow import FlowBox, FlowLink, FlowSpacing, lay_out_flow
from grafy_core.layout.input_roles import place_shared_inputs
from grafy_core.layout.model import (
    CellPoint,
    LayoutEdge,
    LayoutItem,
    LayoutParams,
    bounding_rect,
)
from grafy_core.layout.ranking import connected_components
from grafy_core.layout.search import nearest_free_spot


def reading_order(item: LayoutItem) -> tuple[int, int]:
    return item.orig_row, item.orig_col


def edges_between(
    items: Iterable[LayoutItem], edges: Iterable[LayoutEdge]
) -> list[LayoutEdge]:
    """The wires with both ends in ``items``. Notes and self-loops have none."""
    ids = {item.id for item in items if item.kind != "note"}
    return [
        edge
        for edge in edges
        if edge.source_id in ids
        and edge.target_id in ids
        and edge.source_id != edge.target_id
    ]


def flow_parts(
    items: Sequence[LayoutItem], edges: Sequence[LayoutEdge]
) -> list[list[LayoutItem]]:
    """Boxes that wires hold together, one part per connected flow."""
    by_id = {item.id: item for item in items if item.kind != "note"}
    arcs = [(edge.source_id, edge.target_id) for edge in edges]
    return [
        [by_id[item_id] for item_id in part]
        for part in connected_components(list(by_id), arcs)
    ]


def lay_out_part(
    items: Sequence[LayoutItem], edges: Sequence[LayoutEdge], params: LayoutParams
) -> dict[str, CellPoint]:
    inside = edges_between(items, edges)
    boxes = [
        FlowBox(
            item.id,
            item.width_cells,
            item.height_cells,
            is_card=item.kind == "card",
            service_provider=item.service_provider,
        )
        for item in items
    ]
    links = [
        FlowLink(
            edge.source_id,
            edge.target_id,
            edge.source_port_row,
            edge.target_port_row,
            companion=edge.kind == "companion",
        )
        for edge in inside
    ]
    spacing = FlowSpacing(
        column_gap=params.column_gap_cells,
        lane_gap=params.lane_gap_cells,
        stack_gap=params.stack_gap_cells,
        tuck_providers=params.tuck_providers,
    )
    points = lay_out_flow(boxes, links, spacing)
    place_shared_inputs(points, items, inside, params)
    return points


def wrap_strip(
    sizes: Sequence[tuple[int, int]], *, gap: int, max_width: int
) -> list[CellPoint]:
    """Boxes side by side in rows, a new row when the next one would not fit."""
    points: list[CellPoint] = []
    col = row = row_height = 0
    for width, height in sizes:
        if col and col + width > max_width:
            col = 0
            row += row_height + gap
            row_height = 0
        points.append(CellPoint(col, row))
        col += width + gap
        row_height = max(row_height, height)
    return points


def lay_out_members(
    items: Sequence[LayoutItem], edges: Sequence[LayoutEdge], params: LayoutParams
) -> dict[str, CellPoint]:
    """Cells of everything that shares a frame, from (0, 0) and never touching.

    Connected flows stack in reading order. Boxes without a wire follow in a
    strip below them. A note keeps its distance to the box it stands next to.
    """
    inside = edges_between(items, edges)
    parts = flow_parts(items, inside)
    flows = [part for part in parts if len(part) > 1]
    flows.sort(key=lambda part: min(map(reading_order, part)))
    strip = [part[0] for part in parts if len(part) == 1]
    strip.sort(key=reading_order)
    notes = sorted((item for item in items if item.kind == "note"), key=reading_order)

    points: dict[str, CellPoint] = {}
    row = 0
    for part in flows:
        placed = lay_out_part(part, inside, params)
        points |= {
            item_id: CellPoint(point.col, point.row + row)
            for item_id, point in placed.items()
        }
        row = max(points[item.id].row + item.height_cells for item in part)
        row += params.component_gap_cells

    if not parts:
        points |= {note.id: note.orig_rect.corner for note in notes}
        points = _separate_notes(notes, points, params)
        return _from_origin(items, points)

    boxes = [item for part in parts for item in part]
    anchors = note_anchors(notes, boxes, params)
    while True:
        placed = _with_strip_and_notes(
            points, row, boxes, strip, notes, anchors, params
        )
        # A crowded frame can throw a note clear of what it comments on.
        moved = [
            replace(item, orig_col=placed[item.id].col, orig_row=placed[item.id].row)
            for item in items
        ]
        near = note_anchors(
            [item for item in moved if item.kind == "note"],
            [item for item in moved if item.kind != "note"],
            params,
        )
        stranded = [note_id for note_id in anchors if note_id not in near]
        if not stranded:
            return _from_origin(items, placed)
        for note_id in stranded:
            del anchors[note_id]


def _with_strip_and_notes(
    flows: Mapping[str, CellPoint],
    row: int,
    boxes: Sequence[LayoutItem],
    singles: Sequence[LayoutItem],
    notes: Sequence[LayoutItem],
    anchors: Mapping[str, LayoutItem],
    params: LayoutParams,
) -> dict[str, CellPoint]:
    """Add the strip from ``row`` down, then the notes that go with a box.

    A note without an anchor says nothing about a box. It joins the strip
    instead of stretching the frame out to where it was left.
    """
    strip = [*singles, *(note for note in notes if note.id not in anchors)]
    cells = wrap_strip(
        [(item.width_cells, item.height_cells) for item in strip],
        gap=params.parked_gap_cells,
        max_width=params.parked_width_cells,
    )
    points = dict(flows)
    for item, cell in zip(strip, cells, strict=True):
        points[item.id] = CellPoint(cell.col, cell.row + row)
    attached = [note for note in notes if note.id in anchors]
    for note in attached:
        anchor = anchors[note.id]
        points[note.id] = CellPoint(
            points[anchor.id].col + note.orig_col - anchor.orig_col,
            points[anchor.id].row + note.orig_row - anchor.orig_row,
        )
    parked = [item for item in strip if item.kind == "note"]
    return _separate_notes(attached, points, params, others=[*boxes, *parked])


def nearest_box(
    note: LayoutItem, boxes: Iterable[LayoutItem], params: LayoutParams
) -> LayoutItem | None:
    """The box a note comments on: the closest one within reach."""
    nearest: LayoutItem | None = None
    distance = params.note_reach_cells + 1
    for box in boxes:
        separation = max(0, note.orig_rect.separation(box.orig_rect))
        if separation < distance:
            nearest, distance = box, separation
    return nearest


def note_anchors(
    notes: Sequence[LayoutItem], boxes: Sequence[LayoutItem], params: LayoutParams
) -> dict[str, LayoutItem]:
    """The box each note moves with. A note with nothing near it is left out.

    A note next to another note goes where that one goes, so a column of notes
    beside a box stays a column.
    """
    anchors: dict[str, LayoutItem] = {}
    for note in notes:
        box = nearest_box(note, boxes, params)
        if box is not None:
            anchors[note.id] = box
    reached = [note for note in notes if note.id in anchors]
    waiting = [note for note in notes if note.id not in anchors]
    for near in reached:
        beside = [note for note in waiting if nearest_box(note, [near], params)]
        for note in beside:
            anchors[note.id] = anchors[near.id]
            waiting.remove(note)
        reached += beside
    return anchors


def _separate_notes(
    notes: Sequence[LayoutItem],
    points: Mapping[str, CellPoint],
    params: LayoutParams,
    *,
    others: Sequence[LayoutItem] = (),
) -> dict[str, CellPoint]:
    """Move each note that covers something, whether or not its box moved."""
    result = dict(points)
    occupied = [item.rect_at(points[item.id]) for item in others]
    for note in notes:
        rect = note.rect_at(points[note.id])
        spot = nearest_free_spot(rect, occupied, gap=params.note_gap_cells)
        result[note.id] = spot
        occupied.append(note.rect_at(spot))
    return result


def _from_origin(
    items: Sequence[LayoutItem], points: Mapping[str, CellPoint]
) -> dict[str, CellPoint]:
    bounds = bounding_rect(item.rect_at(points[item.id]) for item in items)
    return {
        item.id: CellPoint(
            points[item.id].col - bounds.col, points[item.id].row - bounds.row
        )
        for item in items
    }
