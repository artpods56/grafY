"""Turn recognized regions into a table of named places."""

import re
from dataclasses import dataclass

from grafy_core.contracts.ocr import TiffRecognizedRegion, TiffRecognizedText
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_core.raster.polygons import measure_polygon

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
    metrics = measure_polygon(region.polygon, centerline=region.centerline)
    if metrics is None:
        return None
    x, y = metrics.interior_point
    return _Place(
        name=name,
        confidence=reading.confidence,
        page=page,
        x=x,
        y=y,
        width=metrics.arc_length,
        height=metrics.ribbon_thickness,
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
