"""Turn recognized regions into a table of named places."""

import re
from dataclasses import dataclass
from math import isfinite

from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from shapely import Polygon

from grafy_plugin_map_toponyms.contracts import TiffRecognizedRegion, TiffRecognizedText
from grafy_plugin_map_toponyms.span_geometry import (
    polygon_shape,
    rotated_corners,
    side_lengths,
)

_SETTLEMENT_PREFIX = re.compile(
    r"^(?:(?:сел|с|дер|д)[.:]\s*|(?:село|деревня)\s+)", re.IGNORECASE
)
_WATER_PREFIX = re.compile(
    r"^(?:(?:реч|р|руч|оз)[.:]\s*|(?:река|ручей|озеро)\s+)", re.IGNORECASE
)

_PLACES_COLUMNS: tuple[TableColumn, ...] = (
    TableColumn(id="name", title="Name", value_type=TableValueType.TEXT),
    TableColumn(id="confidence", title="Confidence", value_type=TableValueType.NUMBER),
    TableColumn(id="page", title="Page", value_type=TableValueType.INTEGER),
    TableColumn(id="x", title="X", value_type=TableValueType.NUMBER),
    TableColumn(id="y", title="Y", value_type=TableValueType.NUMBER),
    TableColumn(id="width", title="Width", value_type=TableValueType.NUMBER),
    TableColumn(id="height", title="Height", value_type=TableValueType.NUMBER),
)


@dataclass(frozen=True, slots=True)
class _Place:
    name: str
    confidence: float | None
    page: int
    x: float
    y: float
    width: float
    height: float

    def as_row(self) -> dict[str, TableValue]:
        return {
            "name": self.name,
            "confidence": self.confidence,
            "page": self.page,
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height,
        }


def _centroid(shape: Polygon) -> tuple[float, float]:
    point = shape.centroid
    x, y = float(point.x), float(point.y)
    if isfinite(x) and isfinite(y):
        return x, y
    left, bottom, right, top = shape.bounds
    return (left + right) / 2, (bottom + top) / 2


def _bounds_sides(shape: Polygon) -> tuple[float, float]:
    left, bottom, right, top = shape.bounds
    x, y = right - left, top - bottom
    return max(x, y), min(x, y)


def _place(region: TiffRecognizedRegion, page: int) -> _Place | None:
    reading = region.reading
    if reading is None:
        return None
    name = reading.text.strip()
    if _WATER_PREFIX.match(name):
        return None
    name = _SETTLEMENT_PREFIX.sub("", name, count=1).strip()
    if not name:
        return None
    shape = polygon_shape(region.polygon)
    if shape is None:
        return None
    x, y = _centroid(shape)
    corners = rotated_corners(shape)
    if corners is None:
        width, height = _bounds_sides(shape)
    else:
        width, height = side_lengths(corners)
    return _Place(
        name=name,
        confidence=reading.confidence,
        page=page,
        x=x,
        y=y,
        width=width,
        height=height,
    )


def places_table_with_indices(
    recognized: TiffRecognizedText,
) -> tuple[Table, list[tuple[int, int]]]:
    """One row per reading, with where it sits on the page.

    Also returns ``(output_row_index, source_region_index)`` pairs, preserved
    across the output sort, so callers can record record-level lineage.
    """
    places: list[tuple[int, _Place]] = []
    for src_idx, region in enumerate(recognized.regions):
        place = _place(region, int(recognized.window.page))
        if place is not None:
            places.append((src_idx, place))
    places.sort(key=lambda item: (item[1].y, item[1].x, item[1].name))
    pairs = [(out_idx, src_idx) for out_idx, (src_idx, _place) in enumerate(places)]
    table = Table(
        columns=list(_PLACES_COLUMNS),
        rows=[place.as_row() for _src_idx, place in places],
    )
    return table, pairs


def places_table(recognized: TiffRecognizedText) -> Table:
    """One row per reading, with where it sits on the page."""
    table, _pairs = places_table_with_indices(recognized)
    return table
