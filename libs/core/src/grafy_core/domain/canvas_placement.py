"""A free place on the canvas for something that came without a position.

The document does not say how large a step is drawn, so an unsized one counts as
large as a usual step. A caller that knows the catalog can lay out more tightly and
send the position itself.
"""

from math import ceil, floor
from typing import Final

from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.graph_documents import (
    CanvasCardDraft,
    CanvasNodeDraft,
    GraphPoint,
)
from grafy_core.kernel.project import CanvasDocument, CanvasMemberKind
from grafy_core.layout import (
    CELL_SIZE,
    CellPoint,
    LayoutEdge,
    LayoutGroup,
    LayoutItem,
    place_in_free_space,
)
from grafy_core.layout.sizes import card_size

_NODE_WIDTH: Final = 300
_NODE_HEIGHT: Final = 200
#: Where the first box of an empty canvas goes, clear of the Web's toolbars.
_CANVAS_ORIGIN: Final = CellPoint(4, 5)


def place_node(canvas: CanvasDocument, draft: CanvasNodeDraft) -> GraphPoint:
    """Where a new step fits without moving or covering anything."""
    return _place(canvas, _node_box(draft))


def place_card(canvas: CanvasDocument, draft: CanvasCardDraft) -> GraphPoint:
    """Where a new card fits: beside the step it shows, when it shows one."""
    source = draft.source
    card = _card_box(draft)
    if source is None or source.kind != "output":
        return _place(canvas, card)
    if all(node.id != source.node_id for node in canvas.nodes):
        return _place(canvas, card)
    shown = LayoutEdge(_box_id("node", source.node_id), card.id, kind="output_card")
    return _place(canvas, card, shown)


def place_empty_graph(canvas: CanvasDocument, graph_id: str) -> GraphPoint:
    """The corner of the frame of a new Graph that has no members yet."""
    groups = [*_frames(canvas), LayoutGroup(graph_id)]
    placed = place_in_free_space(_standing(canvas), groups, [], origin=_CANVAS_ORIGIN)
    return _pixels(placed.frames[graph_id].corner)


def _place(canvas: CanvasDocument, box: LayoutItem, *edges: LayoutEdge) -> GraphPoint:
    placed = place_in_free_space(
        _standing(canvas), _frames(canvas), [box], edges, origin=_CANVAS_ORIGIN
    )
    return _pixels(placed.positions[box.id])


def _standing(canvas: CanvasDocument) -> list[LayoutItem]:
    notes = [
        _box(
            "note",
            note.id,
            note.graph_id,
            note.position,
            note.layout.width,
            note.layout.height,
        )
        for note in canvas.notes
    ]
    return [*map(_node_box, canvas.nodes), *map(_card_box, canvas.cards), *notes]


def _node_box(node: CanvasNodeDraft) -> LayoutItem:
    width = height = None
    if node.layout is not None:
        width, height = node.layout.width, node.layout.body_height
    return _box(
        "node",
        node.id,
        node.graph_id,
        node.position,
        width or _NODE_WIDTH,
        height or _NODE_HEIGHT,
    )


def _card_box(card: CanvasCardDraft) -> LayoutItem:
    artifact_type: str | None = None
    if card.source is not None and card.source.kind == "artifact":
        shown = card.source.artifact_ref
        artifact_type = shown.artifact_type if isinstance(shown, ArtifactRef) else None
    cols, rows = card_size(artifact_type)
    width = height = None
    if card.layout is not None:
        width, height = card.layout.width, card.layout.body_height
    return _box(
        "card",
        card.id,
        card.graph_id,
        card.position,
        width or cols * CELL_SIZE,
        height or rows * CELL_SIZE,
    )


def _box(
    kind: CanvasMemberKind,
    item_id: str,
    graph_id: str | None,
    position: GraphPoint | None,
    width: float,
    height: float,
) -> LayoutItem:
    """The cells an item touches. One without a position only has a size."""
    x, y = (0.0, 0.0) if position is None else (position.x, position.y)
    col, row = floor(x / CELL_SIZE), floor(y / CELL_SIZE)
    return LayoutItem(
        _box_id(kind, item_id),
        kind,
        max(1, ceil((x + width) / CELL_SIZE) - col),
        max(1, ceil((y + height) / CELL_SIZE) - row),
        group_id=graph_id,
        orig_col=col,
        orig_row=row,
    )


def _box_id(kind: CanvasMemberKind, item_id: str) -> str:
    """A node, a card and a note may share an id; their boxes may not."""
    return f"{kind}:{item_id}"


def _frames(canvas: CanvasDocument) -> list[LayoutGroup]:
    frames: list[LayoutGroup] = []
    for graph in canvas.graphs:
        corner = graph.empty_position
        if corner is None or canvas.members_of(graph.id).ids:
            frames.append(LayoutGroup(graph.id))
            continue
        frames.append(
            LayoutGroup(
                graph.id,
                empty_col=floor(corner.x / CELL_SIZE),
                empty_row=floor(corner.y / CELL_SIZE),
            )
        )
    return frames


def _pixels(corner: CellPoint) -> GraphPoint:
    return GraphPoint(x=corner.col * CELL_SIZE, y=corner.row * CELL_SIZE)


__all__ = ["place_card", "place_empty_graph", "place_node"]
