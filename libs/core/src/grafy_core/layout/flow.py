"""One connected flow in columns, left to right.

The same routine lays out the cards inside a frame and the frames themselves,
so the caller chooses the spacing. It follows the web Tidy up: rank, reduce
crossings, then pull ports level without letting two boxes in a column touch.
Columns never share a cell, so the result cannot overlap.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, field

from grafy_core.layout.model import CellPoint
from grafy_core.layout.ranking import rank_flow

_COMPANION_GAP = 2
_TRACK_WEIGHT = 0.25


@dataclass(frozen=True, slots=True)
class FlowBox:
    id: str
    width: int
    height: int
    is_card: bool = False
    service_provider: bool = False


@dataclass(frozen=True, slots=True)
class FlowLink:
    source: str
    target: str
    source_row: int = 0
    target_row: int = 0
    companion: bool = False


@dataclass(frozen=True, slots=True)
class FlowSpacing:
    column_gap: int
    lane_gap: int
    stack_gap: int
    tuck_providers: bool


@dataclass(eq=False, slots=True)
class _Link:
    other: _Vertex
    own_port: int
    other_port: int
    weight: float

    @property
    def ordinate(self) -> int:
        return self.other.position + self.other_port


@dataclass(eq=False, slots=True)
class _Vertex:
    """A box, or with ``box`` unset the track of a wire passing this column."""

    box: FlowBox | None
    height: int
    width: int
    position: int = 0
    tucked: bool = False
    before: list[_Link] = field(default_factory=list["_Link"])
    after: list[_Link] = field(default_factory=list["_Link"])
    companions: list[FlowBox] = field(default_factory=list[FlowBox])

    @property
    def is_card(self) -> bool:
        return self.box is not None and self.box.is_card

    @property
    def is_provider(self) -> bool:
        return self.box is not None and self.box.service_provider


def lay_out_flow(
    boxes: Sequence[FlowBox], links: Sequence[FlowLink], spacing: FlowSpacing
) -> dict[str, CellPoint]:
    """Cells of every box, with the topmost box in row 0 and the first in col 0."""
    layers = _build_layers(boxes, links, spacing)
    _order_layers(layers)
    _align(layers, spacing)
    _align_neighbors(layers, spacing)

    top = min(v.position for layer in layers for v in layer if v.box is not None)
    points: dict[str, CellPoint] = {}
    along = 0
    for layer in layers:
        depth = max(vertex.width for vertex in layer)
        for vertex in layer:
            if vertex.box is None:
                continue
            row = vertex.position - top
            col = along + (depth - vertex.width if vertex.tucked else 0)
            for box in (vertex.box, *vertex.companions):
                points[box.id] = CellPoint(col, row)
                col += box.width + _COMPANION_GAP
        along += depth + spacing.column_gap
    return points


# --- Columns -----------------------------------------------------------------


def _connect(
    source: _Vertex, target: _Vertex, source_row: int, target_row: int, weight: float
) -> None:
    source.after.append(_Link(target, source_row, target_row, weight))
    target.before.append(_Link(source, target_row, source_row, weight))


def _build_layers(
    boxes: Sequence[FlowBox], links: Sequence[FlowLink], spacing: FlowSpacing
) -> list[list[_Vertex]]:
    vertices = {box.id: _Vertex(box, box.height, box.width) for box in boxes}
    flow = [link for link in links if not link.companion]
    wired = {box_id for link in flow for box_id in (link.source, link.target)}
    for link in links:
        # A comparison is part of its owner's footprint, unless wires need it
        # to stand in a column of its own.
        if not link.companion or link.target in wired:
            continue
        companion = vertices.pop(link.target, None)
        owner = vertices.get(link.source)
        if companion is None or companion.box is None:
            continue
        if owner is None or companion.companions:
            vertices[link.target] = companion
            continue
        owner.companions.append(companion.box)
        owner.width += companion.width + _COMPANION_GAP
        owner.height = max(owner.height, companion.height)

    ranks, forward = rank_flow(
        list(vertices), [(link.source, link.target) for link in flow]
    )
    layers: list[list[_Vertex]] = [[] for _ in range(max(ranks.values()) + 1)]
    for box_id, vertex in vertices.items():
        layers[ranks[box_id]].append(vertex)
    for index in forward:
        link = flow[index]
        source = vertices[link.source]
        target = vertices[link.target]
        first, last = ranks[link.source], ranks[link.target]
        source_row = link.source_row
        # A wire that skips columns reserves a row in each one it crosses.
        for rank in range(first + 1, last):
            track = _Vertex(box=None, height=1, width=0)
            layers[rank].append(track)
            _connect(source, track, source_row, 0, _TRACK_WEIGHT)
            source, source_row = track, 0
        weight = _TRACK_WEIGHT if last > first + 1 else 1
        _connect(source, target, source_row, link.target_row, weight)

    layers = [layer for layer in layers if layer]
    if spacing.tuck_providers:
        for vertex in vertices.values():
            vertex.tucked = _serves_one_reader(vertex)
    return layers


def _serves_one_reader(vertex: _Vertex) -> bool:
    if not vertex.is_provider or vertex.before or not vertex.after:
        return False
    reader = vertex.after[0].other
    if any(link.other is not reader for link in vertex.after):
        return False
    return any(not link.other.is_provider for link in reader.before)


# --- Crossings ---------------------------------------------------------------


def _reindex(layer: list[_Vertex]) -> None:
    """Spread the ports of a column out, so no two share an ordinate."""
    index = 0
    for vertex in layer:
        vertex.position = index
        index += (vertex.box.height if vertex.box else 1) + 1


def _median(values: Sequence[float]) -> float:
    ordered = sorted(values)
    lower = ordered[(len(ordered) - 1) // 2]
    upper = ordered[len(ordered) // 2]
    return (lower + upper) / 2


def _untucked(links: list[_Link]) -> list[_Link]:
    return [link for link in links if not link.other.tucked]


def _crossings_saved(upper: list[_Link], lower: list[_Link]) -> float:
    saved = 0.0
    for a in upper:
        for b in lower:
            difference = a.ordinate - b.ordinate
            if difference:
                saved += math.copysign(a.weight * b.weight, difference)
    return saved


def _order_layers(layers: list[list[_Vertex]]) -> None:
    for layer in layers:
        _reindex(layer)
    for sweep in range(6):
        backward = sweep % 2 == 1
        use_mean = sweep % 4 < 2
        for layer in reversed(layers) if backward else layers:
            if len(layer) < 2:
                continue
            _sort_by_links(layer, backward=backward, use_mean=use_mean)
            _swap_neighbours(layer)
            _reindex(layer)
    for layer in layers:
        _place_tracks(layer)
        _reindex(layer)


def _sort_by_links(layer: list[_Vertex], *, backward: bool, use_mean: bool) -> None:
    scores: dict[_Vertex, float] = {}
    for vertex in layer:
        links = vertex.after if backward else _untucked(vertex.before)
        if not links:
            continue
        nearest = [link for link in links if link.weight == 1]
        ports = [link.ordinate for link in nearest or links]
        scores[vertex] = sum(ports) / len(ports) if use_mean else _median(ports)
    # A box without links on this side keeps its slot until the other sweep.
    ordered = iter(sorted(scores, key=scores.__getitem__))
    layer[:] = [next(ordered) if vertex in scores else vertex for vertex in layer]


def _swap_neighbours(layer: list[_Vertex]) -> None:
    for start in range(1, len(layer)):
        for index in range(start, 0, -1):
            upper, lower = layer[index - 1], layer[index]
            saved = _crossings_saved(
                _untucked(upper.before), _untucked(lower.before)
            ) + _crossings_saved(upper.after, lower.after)
            if saved <= 0:
                break
            layer[index - 1], layer[index] = lower, upper


def _with_providers_attached(layer: list[_Vertex]) -> list[_Vertex]:
    """Boxes in order, each tucked provider after its reader's last input."""
    attached: dict[_Vertex, list[_Vertex]] = {}
    loose: list[_Vertex] = []
    for vertex in layer:
        if not vertex.tucked:
            continue
        inputs = [
            link.other
            for link in _untucked(vertex.after[0].other.before)
            if link.other.box is not None
        ]
        neighbours = [other for other in inputs if other in layer]
        if not neighbours:
            loose.append(vertex)
            continue
        last = max(neighbours, key=lambda other: other.position)
        attached.setdefault(last, []).append(vertex)
    ordered: list[_Vertex] = []
    for vertex in layer:
        if vertex.box is not None and not vertex.tucked:
            ordered += [vertex, *attached.get(vertex, [])]
    return ordered + loose


def _place_tracks(layer: list[_Vertex]) -> None:
    """Keep a passing wire on its own side of the boxes it crosses."""
    tracks = sorted(
        (vertex for vertex in layer if vertex.box is None),
        key=lambda track: track.before[0].ordinate,
    )
    ordered: list[_Vertex] = []
    cursor = 0
    for vertex in _with_providers_attached(layer):
        if vertex.before:
            centre = _median([link.ordinate for link in vertex.before])
            while cursor < len(tracks) and tracks[cursor].before[0].ordinate <= centre:
                ordered.append(tracks[cursor])
                cursor += 1
        ordered.append(vertex)
    layer[:] = ordered + tracks[cursor:]


# --- Rows --------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Preference:
    at: float
    weight: float


def _clearance(upper: _Vertex, lower: _Vertex, spacing: FlowSpacing) -> int:
    if upper.box is None and lower.box is None:
        return 0
    if upper.box is None or lower.box is None:
        # Two boxes around one wire stay at least a full lane apart.
        return math.ceil(spacing.lane_gap / 2)
    if not lower.tucked:
        return spacing.lane_gap
    if upper.tucked and upper.after[0].other is not lower.after[0].other:
        link = lower.after[0]
        return spacing.lane_gap + max(0, link.other_port - link.own_port)
    return spacing.stack_gap


def _preference(vertex: _Vertex, link: _Link, *, incoming: bool) -> _Preference:
    source, target = (link.other, vertex) if incoming else (vertex, link.other)
    # Keep the preview level with its reader even at a secondary input.
    drop = 0 if source.is_card else link.other_port - link.own_port
    weight = link.weight
    if source.before and source.box is not None and target.box is not None:
        weight = 8
    if source.tucked:
        weight = 0.125
    if incoming and vertex.box is None:
        weight = 128
    return _Preference(link.other.position + drop, weight)


def _beside_shared_card(vertex: _Vertex, spacing: FlowSpacing) -> _Preference | None:
    """Where a reader stands when one card feeds several.

    The first reader is level with the card. Each further one goes below the
    readers before it, or below their providers.
    """
    inputs = _untucked(vertex.before)
    if len(inputs) != 1 or not inputs[0].other.is_card:
        return None
    card = inputs[0].other
    at = card.position
    # A passing wire keeps its track after earlier readers, but never opens
    # a new lane. Counting it as a reader pushes the card down on every sweep.
    for link in card.after:
        reader = link.other
        if reader.box is None and reader is not vertex:
            continue
        provider = next((other for other in reader.before if other.other.tucked), None)
        if reader is vertex:
            if provider is not None and at > card.position:
                level = _preference(vertex, provider, incoming=True).at
                return _Preference(max(at, level), 1)
            return _Preference(at, link.weight)
        at = max(at, card.position + card.height, reader.position + reader.height)
        if provider is not None:
            at = max(at, provider.other.position + provider.other.height)
        at += spacing.lane_gap
    return None


def _preferred_row(
    vertex: _Vertex, spacing: FlowSpacing, *, incoming: bool
) -> _Preference:
    if incoming:
        shared = _beside_shared_card(vertex, spacing)
        if shared is not None:
            return shared
    links = vertex.before if incoming else vertex.after
    if not links:
        return _Preference(vertex.position, 0.01)
    choices = sorted(
        (_preference(vertex, link, incoming=incoming) for link in links),
        key=lambda choice: choice.at,
    )
    weight = sum(choice.weight for choice in choices)
    remaining = weight / 2
    for index, choice in enumerate(choices):
        remaining -= choice.weight
        if remaining == 0:
            return _Preference((choice.at + choices[index + 1].at) / 2, weight)
        if remaining < 0:
            return _Preference(choice.at, weight)
    return _Preference(choices[-1].at, weight)


@dataclass(slots=True)
class _Pool:
    start: int
    total: float
    weight: float

    @property
    def mean(self) -> float:
        return self.total / self.weight


def _compact(layer: list[_Vertex], spacing: FlowSpacing, *, incoming: bool) -> None:
    """Move a column as near to its preferred rows as its gaps allow.

    Taking the packed offset away turns every gap into "not above the box
    before". Pooling the boxes that break that solves the column at once.
    """
    pools: list[_Pool] = []
    packed: list[int] = []
    cursor = 0
    for index, vertex in enumerate(layer):
        if index:
            cursor += _clearance(layer[index - 1], vertex, spacing)
        packed.append(cursor)
        wanted = _preferred_row(vertex, spacing, incoming=incoming)
        pool = _Pool(index, (wanted.at - cursor) * wanted.weight, wanted.weight)
        while pools and pools[-1].mean > pool.mean:
            previous = pools.pop()
            pool = _Pool(
                previous.start,
                previous.total + pool.total,
                previous.weight + pool.weight,
            )
        pools.append(pool)
        cursor += vertex.height
    for index, pool in enumerate(pools):
        end = pools[index + 1].start if index + 1 < len(pools) else len(layer)
        # The web rounds halves up, and Python rounds them to even.
        at = math.floor(pool.mean + 0.5)
        for position in range(pool.start, end):
            layer[position].position = at + packed[position]


def _align(layers: list[list[_Vertex]], spacing: FlowSpacing) -> None:
    for layer in layers:
        for vertices in (vertex.before for vertex in layer):
            vertices.sort(key=lambda link: link.ordinate)
        for vertices in (vertex.after for vertex in layer):
            vertices.sort(key=lambda link: link.ordinate)
    for layer in layers:
        cursor = 0
        for index, vertex in enumerate(layer):
            if index:
                cursor += _clearance(layer[index - 1], vertex, spacing)
            vertex.position = cursor
            cursor += vertex.height
        for vertex in layer:
            vertex.position -= cursor // 2
    for _ in range(6):
        for layer in layers:
            _compact(layer, spacing, incoming=True)
        for layer in reversed(layers):
            _compact(layer, spacing, incoming=False)
    for layer in layers:
        _compact(layer, spacing, incoming=True)


def _align_neighbors(layers: list[list[_Vertex]], spacing: FlowSpacing) -> None:
    """Use slack in a column to straighten a nearby wire, starting at results."""
    boxes = [v for layer in layers for v in layer if v.box is not None]
    top = min(v.position for v in boxes)
    bottom = max(v.position + v.height for v in boxes)
    for layer in reversed(layers):
        for index, vertex in enumerate(layer):
            if vertex.box is None or vertex.is_provider:
                continue
            first = top
            last = bottom - vertex.height
            if index:
                above = layer[index - 1]
                gap = _clearance(above, vertex, spacing)
                first = max(first, above.position + above.height + gap)
            if index + 1 < len(layer):
                below = layer[index + 1]
                gap = _clearance(vertex, below, spacing)
                last = min(last, below.position - gap - vertex.height)
            vertex.position = _neighbor_row(vertex, first, last, spacing.lane_gap)


def _neighbor_row(vertex: _Vertex, first: int, last: int, lane_gap: int) -> int:
    row = vertex.position
    best: int | None = None
    targets: list[int] = []
    for link in (*vertex.before, *vertex.after):
        other = link.other
        if other.box is None:
            continue
        target = link.ordinate - link.own_port
        if row == other.position or row == target:
            return row
        targets.append(target)
        if other.is_provider or link.own_port != link.other_port:
            continue
        at = other.position
        if not first <= at <= last:
            continue
        # Only bridge a normal lane gap. Distant branches keep their rows.
        if at + other.height + lane_gap < row or row + vertex.height + lane_gap < at:
            continue
        if best is None or abs(at - row) < abs(best - row):
            best = at

    def travel(at: int) -> int:
        return sum(abs(at - target) for target in targets)

    if best is not None and travel(best) <= travel(row):
        return best
    return row
