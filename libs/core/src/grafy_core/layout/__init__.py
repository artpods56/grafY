"""Smart Layout: one deterministic canvas layout for the web app and MCP.

``arrange_compound_canvas`` lays out a canvas or a part of it.
``place_in_free_space`` finds cells for something new and moves nothing else.
Everything is in cells of ``CELL_SIZE`` pixels.
"""

from grafy_core.layout.compound import arrange_compound_canvas
from grafy_core.layout.free_space import place_in_free_space
from grafy_core.layout.model import (
    CELL_SIZE,
    FRAME_HEADER_CELLS,
    FRAME_PADDING_CELLS,
    CellPoint,
    CellRect,
    LayoutEdge,
    LayoutEdgeKind,
    LayoutGroup,
    LayoutItem,
    LayoutItemKind,
    LayoutParams,
    LayoutResult,
)

__all__ = [
    "CELL_SIZE",
    "FRAME_HEADER_CELLS",
    "FRAME_PADDING_CELLS",
    "CellPoint",
    "CellRect",
    "LayoutEdge",
    "LayoutEdgeKind",
    "LayoutGroup",
    "LayoutItem",
    "LayoutItemKind",
    "LayoutParams",
    "LayoutResult",
    "arrange_compound_canvas",
    "place_in_free_space",
]
