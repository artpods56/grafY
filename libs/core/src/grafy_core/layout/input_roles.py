"""Refine shared service and reference inputs inside allocated flow ranks."""

from collections.abc import MutableMapping, Sequence
from dataclasses import dataclass

from grafy_core.layout.model import (
    CellPoint,
    CellRect,
    LayoutEdge,
    LayoutItem,
    LayoutParams,
)
from grafy_core.layout.search import free_row


def place_shared_inputs(
    points: MutableMapping[str, CellPoint],
    items: Sequence[LayoutItem],
    edges: Sequence[LayoutEdge],
    params: LayoutParams,
) -> None:
    """Put shared root inputs near their readers without changing flow ranks."""
    by_id = {item.id: item for item in items}
    incoming: dict[str, list[LayoutEdge]] = {}
    outgoing: dict[str, list[LayoutEdge]] = {}
    from_step: set[str] = set()
    from_origin: set[str] = set()
    for edge in edges:
        incoming.setdefault(edge.target_id, []).append(edge)
        outgoing.setdefault(edge.source_id, []).append(edge)
        source = by_id[edge.source_id]
        if (
            edge.kind == "data"
            and source.kind == "node"
            and not source.service_provider
        ):
            from_step.add(edge.target_id)
        if edge.kind == "origin":
            from_origin.add(edge.target_id)

    def is_shared_source(item: LayoutItem) -> bool:
        if item.id in incoming:
            return False
        outputs = outgoing.get(item.id)
        if outputs is None or len({edge.target_id for edge in outputs}) < 2:
            return False
        if item.service_provider:
            return params.tuck_providers and all(
                edge.kind == "data" for edge in outputs
            )
        return item.kind == "card" and all(edge.kind == "origin" for edge in outputs)

    sources = [item for item in items if is_shared_source(item)]
    if not sources:
        return

    boxes = {item.id: item.rect_at(points[item.id]) for item in items}

    def move(item_id: str, row: int) -> None:
        box = boxes[item_id]
        boxes[item_id] = CellRect(box.col, row, box.width, box.height)
        points[item_id] = CellPoint(box.col, row)

    def offset(edge: LayoutEdge) -> int:
        return edge.source_port_row - edge.target_port_row

    # Parallel terminal readers can trade equal-sized slots without moving
    # their neighbours, previews, or the next step in a branch.
    shared = {item.id for item in sources}
    slots: dict[tuple[int, int, int, int], list[_ReaderSlot]] = {}
    for item in items:
        if item.kind != "node" or item.id not in from_step or item.id in outgoing:
            continue
        inputs = incoming[item.id]
        if len(inputs) < 2:
            continue
        main = [edge for edge in inputs if edge.source_id not in shared]
        if len(main) != 1:
            continue
        edge = main[0]
        box = boxes[item.id]
        source = boxes[edge.source_id]
        key = (source.col, box.col, box.width, box.height)
        slots.setdefault(key, []).append(
            _ReaderSlot(item.id, box.row, source.row + offset(edge))
        )

    for group in slots.values():
        group.sort(key=lambda slot: slot.row)
        ordered = sorted(group, key=lambda slot: slot.wanted)
        for slot, destination in zip(ordered, group, strict=True):
            move(slot.id, destination.row)

    limit = max(box.bottom for box in boxes.values())
    for item in sources:
        outputs = outgoing[item.id]
        # Preserve a root that anchors a primary input. A reference card may be
        # secondary for an evaluation while remaining the main input elsewhere.
        if not all(
            edge.target_id in from_step
            or (item.service_provider and edge.target_id in from_origin)
            for edge in outputs
        ):
            continue
        box = boxes[item.id]
        rows = sorted(boxes[edge.target_id].row - offset(edge) for edge in outputs)
        middle = len(rows) // 2
        median = (rows[middle] + rows[len(rows) - 1 - middle] + 1) // 2

        def cost(row: int) -> int:
            return 2 * sum(abs(row - target) for target in rows) + max(
                row - rows[0], rows[-1] - row
            )

        proposed = CellRect(box.col, median, box.width, box.height)
        above, below = free_row(
            proposed,
            [candidate for candidate in boxes.values() if candidate is not box],
            gap=params.lane_gap_cells,
        )
        best = box.row
        # Down wins an equal-cost improvement. A tie with the incumbent stays.
        for row in (below, above):
            if row >= 0 and row + box.height <= limit and cost(row) < cost(best):
                best = row
        move(item.id, best)


@dataclass(frozen=True, slots=True)
class _ReaderSlot:
    id: str
    row: int
    wanted: int
