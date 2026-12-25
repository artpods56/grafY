"""How many cells a card takes before anyone has resized it."""

import math

from grafy_core.layout.model import CELL_SIZE

type CellSize = tuple[int, int]

DEFAULT_CARD_SIZE: CellSize = (10, 6)
# The canvas fits an image to its aspect ratio, up to 14 rows. The ratio is not
# in the document, so the tallest card is reserved.
IMAGE_CARD_SIZE: CellSize = (10, 14)

#: The first prefix that matches decides.
_TYPE_SIZES: tuple[tuple[str, CellSize], ...] = (
    ("table.data", (20, 12)),
    ("geo.map", (18, 14)),
    ("file.tiff", (16, 14)),
    ("image.virtual_raster", (16, 14)),
    ("scalar.", (10, 5)),
    ("text.", (16, 12)),
    ("markdown", (16, 12)),
    ("file.", (8, 4)),
)
_PREVIEW_SIZES: dict[str, CellSize] = {
    "table": (20, 12),
    "map": (18, 14),
    "tiff": (16, 14),
    "tiff-text": (16, 14),
    "markdown": (16, 12),
    "text": (16, 12),
    "html-page": (16, 12),
}


def pixels_to_cells(pixels: float) -> int:
    """The cells that cover a length, so a box never sticks out of its own."""
    return max(1, math.ceil(pixels / CELL_SIZE))


def card_size(artifact_type: str | None, preview_kind: str | None = None) -> CellSize:
    """The size of a card for an artifact type, or else for the viewer it opens in."""
    if preview_kind == "image":
        return IMAGE_CARD_SIZE
    if artifact_type is not None:
        for prefix, size in _TYPE_SIZES:
            if artifact_type.startswith(prefix):
                return size
    return _PREVIEW_SIZES.get(preview_kind or "", DEFAULT_CARD_SIZE)
