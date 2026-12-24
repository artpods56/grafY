"""Shape and size of one labelled polygon, shared by label joining and place tables."""

from collections.abc import Sequence
from math import hypot, isfinite

from grafy_core.contracts.ocr import PixelPoint
from shapely import Polygon, make_valid  # pyright: ignore[reportUnknownVariableType]


def polygon_shape(points: Sequence[PixelPoint]) -> Polygon | None:
    drawn = Polygon(points)
    shape = drawn if drawn.is_valid else make_valid(drawn)
    if shape.is_empty or not isinstance(shape, Polygon) or shape.area <= 0:
        return None
    return shape


def rotated_corners(shape: Polygon) -> tuple[tuple[float, float], ...] | None:
    envelope = shape.minimum_rotated_rectangle
    if envelope.is_empty or not isinstance(envelope, Polygon):
        return None
    corners = tuple((float(x), float(y)) for x, y in envelope.exterior.coords[:-1])
    if len(corners) != 4:
        return None
    for x, y in corners:
        if not isfinite(x) or not isfinite(y):
            return None
    return corners


def side_lengths(corners: Sequence[tuple[float, float]]) -> tuple[float, float]:
    lengths = [
        hypot(
            corners[(index + 1) % 4][0] - corners[index][0],
            corners[(index + 1) % 4][1] - corners[index][1],
        )
        for index in range(4)
    ]
    return max(lengths), min(lengths)
