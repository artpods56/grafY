"""What the layout engine reads and returns, in whole grid cells.

The model knows boxes, wires and frames, never a document version. A caller
turns its canvas into these values and turns the answer back into pixels.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

CELL_SIZE = 25
FRAME_PADDING_CELLS = 2
FRAME_HEADER_CELLS = 1

type LayoutItemKind = Literal["node", "card", "note"]
type LayoutEdgeKind = Literal["data", "origin", "output_card", "binding", "companion"]


@dataclass(frozen=True, slots=True)
class CellPoint:
    col: int
    row: int


@dataclass(frozen=True, slots=True)
class CellRect:
    col: int
    row: int
    width: int
    height: int

    @property
    def right(self) -> int:
        return self.col + self.width

    @property
    def bottom(self) -> int:
        return self.row + self.height

    @property
    def corner(self) -> CellPoint:
        return CellPoint(self.col, self.row)

    def moved(self, cols: int, rows: int) -> CellRect:
        return CellRect(self.col + cols, self.row + rows, self.width, self.height)

    def separation(self, other: CellRect) -> int:
        """Clear cells between two boxes; negative while they overlap."""
        across = max(other.col - self.right, self.col - other.right)
        down = max(other.row - self.bottom, self.row - other.bottom)
        return max(across, down)

    def overlaps(self, other: CellRect) -> bool:
        return self.separation(other) < 0


def bounding_rect(rects: Iterable[CellRect]) -> CellRect:
    boxes = list(rects)
    if not boxes:
        raise ValueError("A bounding box needs at least one box")
    col = min(box.col for box in boxes)
    row = min(box.row for box in boxes)
    right = max(box.right for box in boxes)
    bottom = max(box.bottom for box in boxes)
    return CellRect(col, row, right - col, bottom - row)


@dataclass(frozen=True, slots=True)
class LayoutItem:
    """One box on the canvas. ``pinned`` keeps it at its original cell."""

    id: str
    kind: LayoutItemKind
    width_cells: int
    height_cells: int
    group_id: str | None = None
    service_provider: bool = False
    orig_col: int = 0
    orig_row: int = 0
    pinned: bool = False

    def __post_init__(self) -> None:
        if self.width_cells < 1 or self.height_cells < 1:
            raise ValueError(f"Layout item '{self.id}' must cover at least one cell")

    @property
    def orig_rect(self) -> CellRect:
        return CellRect(
            self.orig_col, self.orig_row, self.width_cells, self.height_cells
        )

    def rect_at(self, point: CellPoint) -> CellRect:
        return CellRect(point.col, point.row, self.width_cells, self.height_cells)


@dataclass(frozen=True, slots=True)
class LayoutEdge:
    """A directed wire. Port rows count from the top of each box."""

    source_id: str
    target_id: str
    source_port_row: int = 0
    target_port_row: int = 0
    kind: LayoutEdgeKind = "data"


@dataclass(frozen=True, slots=True)
class LayoutGroup:
    """A frame drawn around the items that name it in ``group_id``.

    ``empty_col`` and ``empty_row`` say where the frame stands now. Only an
    empty frame needs them, and there the minimum size is its whole size. A
    frame with members always wraps them.
    """

    id: str
    empty_col: int | None = None
    empty_row: int | None = None
    min_width_cells: int = 16
    min_height_cells: int = 8
    name: str = ""

    @property
    def stored_rect(self) -> CellRect | None:
        if self.empty_col is None or self.empty_row is None:
            return None
        return CellRect(
            self.empty_col,
            self.empty_row,
            self.min_width_cells,
            self.min_height_cells,
        )


@dataclass(frozen=True, slots=True)
class LayoutParams:
    """Every distance in cells. The first six match the web Tidy up."""

    column_gap_cells: int = 4
    lane_gap_cells: int = 2
    stack_gap_cells: int = 2
    component_gap_cells: int = 5
    parked_gap_cells: int = 3
    parked_width_cells: int = 72
    group_gap_cells: int = 6
    frame_padding_cells: int = FRAME_PADDING_CELLS
    frame_header_cells: int = FRAME_HEADER_CELLS
    note_reach_cells: int = 12
    note_gap_cells: int = 1
    tuck_providers: bool = True

    def frame_around(self, members: CellRect) -> CellRect:
        padding = self.frame_padding_cells
        header = self.frame_header_cells
        return CellRect(
            members.col - padding,
            members.row - padding - header,
            members.width + 2 * padding,
            members.height + 2 * padding + header,
        )


@dataclass(frozen=True, slots=True)
class LayoutResult:
    """New top-left cells, and the outer box of every frame they are in."""

    positions: Mapping[str, CellPoint]
    frames: Mapping[str, CellRect] = field(default_factory=dict[str, CellRect])


def check_canvas(items: Sequence[LayoutItem], groups: Sequence[LayoutGroup]) -> None:
    """Refuse a canvas whose ids are ambiguous or name a frame that is not there."""
    item_ids = {item.id for item in items}
    group_ids = {group.id for group in groups}
    if len(item_ids) != len(items) or len(group_ids) != len(groups):
        raise ValueError("Layout items and groups need unique ids")
    for item in items:
        if item.group_id is not None and item.group_id not in group_ids:
            raise ValueError(
                f"Layout item '{item.id}' is in unknown group '{item.group_id}'"
            )
