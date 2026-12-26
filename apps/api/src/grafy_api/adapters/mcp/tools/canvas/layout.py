"""Move, resize, and arrange items on the canvas."""

from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import arrange_document
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasNode,
    CanvasNote,
    GraphAnnotationLayout,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationCardLayout,
)
from grafy_core.kernel.project import CanvasDocument
from pydantic import Field

from grafy_api.adapters.mcp.context import ToolModel, grafy, graph_of

from grafy_api.adapters.mcp.tools.canvas.editing import commit, edit


class Move(ToolModel):
    """Where one canvas item goes: an absolute point, or a nudge from where it is."""

    id: str = Field(description="A node, card, note or Graph id")
    x: float | None = Field(default=None, description="New left edge")
    y: float | None = Field(default=None, description="New top edge")
    dx: float = Field(default=0, description="Shift right (negative: left)")
    dy: float = Field(default=0, description="Shift down (negative: up)")


def _moved(position: GraphPoint, move: Move) -> GraphPoint:
    return GraphPoint(
        x=(position.x if move.x is None else move.x) + move.dx,
        y=(position.y if move.y is None else move.y) + move.dy,
    )


async def move_items(
    project_id: UUID,
    moves: Annotated[
        list[Move],
        Field(
            min_length=1,
            description=(
                "Each entry moves one node, card, note or whole Graph: give x/y "
                "for a point, dx/dy to nudge, or both"
            ),
        ),
    ],
) -> dict[str, Any]:
    """Drag nodes, cards, notes and whole Graphs to new canvas positions.

    Coordinates are canvas units with y growing downward; a node is about 300
    wide and 200 tall. A Graph moves with everything in it, and its x/y is the
    corner of its frame. Several entries move together, like a multi-selection.
    """
    by_id = {move.id: move for move in moves}

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        items = (*canvas.nodes, *canvas.cards, *canvas.notes)
        known = {item.id for item in (*items, *canvas.graphs)}
        missing = sorted(set(by_id) - known)
        if missing:
            raise ToolError(f"Nothing to move with id {', '.join(missing)}")

        # How far each moved Graph goes; its members follow.
        shifts: dict[str, GraphPoint] = {}
        for graph in canvas.graphs:
            corner = canvas.members_of(graph.id).frame_corner() or graph.empty_position
            if graph.id in by_id and corner is not None:
                target = _moved(corner, by_id[graph.id])
                shifts[graph.id] = GraphPoint(
                    x=target.x - corner.x, y=target.y - corner.y
                )

        def position(item: CanvasNode | CanvasCard | CanvasNote) -> GraphPoint:
            move = by_id.get(item.id)
            if move is not None:
                return _moved(item.position, move)
            shift = shifts.get(item.graph_id or "")
            if shift is None:
                return item.position
            return GraphPoint(x=item.position.x + shift.x, y=item.position.y + shift.y)

        return canvas.with_changes(
            graphs=tuple(
                graph.model_copy(
                    update={
                        "empty_position": _moved(graph.empty_position, by_id[graph.id])
                    }
                )
                if graph.id in by_id and graph.empty_position is not None
                else graph
                for graph in canvas.graphs
            ),
            nodes=tuple(
                node.model_copy(update={"position": position(node)})
                for node in canvas.nodes
            ),
            cards=tuple(
                card.model_copy(update={"position": position(card)})
                for card in canvas.cards
            ),
            notes=tuple(
                note.model_copy(update={"position": position(note)})
                for note in canvas.notes
            ),
        )

    return await edit(project_id, transform)


async def resize_item(
    project_id: UUID,
    id: Annotated[str, Field(description="A node, card or note id")],
    width: Annotated[float | None, Field(gt=0)] = None,
    height: Annotated[
        float | None,
        Field(gt=0, description="Body height for a node or card"),
    ] = None,
) -> dict[str, Any]:
    """Resize one canvas item. A node is at least 260 wide, a card 150, a note 24 by
    24. Leave both unset on a node or card to return it to its natural size. A
    Graph's frame has no size of its own: it wraps its members."""
    given: dict[str, float] = {}
    if width is not None:
        given["width"] = width
    if height is not None:
        given["body_height"] = height

    def node_layout(node: CanvasNode) -> GraphNodeLayout | None:
        if not given:
            return None
        kept = {} if node.layout is None else node.layout.model_dump()
        return GraphNodeLayout.model_validate({**kept, **given})

    def card_layout(card: CanvasCard) -> GraphPresentationCardLayout | None:
        if not given:
            return None
        kept = {} if card.layout is None else card.layout.model_dump()
        return GraphPresentationCardLayout.model_validate({**kept, **given})

    def note_layout(note: CanvasNote) -> GraphAnnotationLayout:
        return GraphAnnotationLayout(
            width=width or note.layout.width, height=height or note.layout.height
        )

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        if all(item.id != id for item in (*canvas.nodes, *canvas.cards, *canvas.notes)):
            raise ToolError(f"Nothing to resize with id {id!r}")
        return canvas.with_changes(
            nodes=tuple(
                node.model_copy(update={"layout": node_layout(node)})
                if node.id == id
                else node
                for node in canvas.nodes
            ),
            cards=tuple(
                card.model_copy(update={"layout": card_layout(card)})
                if card.id == id
                else card
                for card in canvas.cards
            ),
            notes=tuple(
                note.model_copy(update={"layout": note_layout(note)})
                if note.id == id
                else note
                for note in canvas.notes
            ),
        )

    return await edit(project_id, transform)


async def arrange_canvas(
    project_id: UUID,
    graph_id: Annotated[
        str | None,
        Field(description="Tidy only this Graph; default the whole canvas"),
    ] = None,
) -> dict[str, Any]:
    """Tidy the canvas: nodes in left-to-right columns by data flow, with source
    cards before the node they feed and output cards after the node they follow.

    Each Graph is laid out inside its frame and moves as one block. With `graph_id`
    that Graph stays where it is, and a neighbour moves only when the frame grew
    into it. Nothing overlaps, and a loose note goes along with the box it stands
    next to. Every card that has no size yet gets one."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        if graph_id is not None:
            _ = graph_of(head.document, graph_id)
        after = arrange_document(head.document, catalog, graph_id=graph_id)
        return await commit(client, workspace_id, project_id, head, after)
