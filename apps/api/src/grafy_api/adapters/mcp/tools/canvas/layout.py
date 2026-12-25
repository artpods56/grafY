"""Move, resize, and arrange items on the canvas."""

from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import arrange_document
from grafy_core.domain.graph_documents import (
    GraphAgent,
    GraphAnnotationLayout,
    GraphDocument,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationDocument,
    GraphPresentationCardLayout,
)
from pydantic import Field

from grafy_api.adapters.mcp.context import ToolModel, grafy, graph_of

from grafy_api.adapters.mcp.tools.canvas.editing import (
    commit,
    edit,
    replace_node,
)


class Move(ToolModel):
    """Where one canvas item goes: an absolute point, or a nudge from where it is."""

    id: str = Field(description="A node, card, annotation or Agent id")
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
    graph_id: str,
    moves: Annotated[
        list[Move],
        Field(
            min_length=1,
            description=(
                "Each entry moves one node, card, annotation or Agent: give x/y "
                "for a point, dx/dy to nudge, or both"
            ),
        ),
    ],
) -> dict[str, Any]:
    """Drag nodes, cards, annotations and Agents to new canvas positions.

    Coordinates are canvas units with y growing downward; a node is about 300
    wide and 200 tall. Several entries move together, like a multi-selection.
    """
    by_id = {move.id: move for move in moves}

    def transform(document: GraphDocument) -> GraphDocument:
        found: set[str] = set()

        def update(item_id: str, position: GraphPoint) -> dict[str, Any]:
            move = by_id.get(item_id)
            if move is None:
                return {}
            found.add(item_id)
            return {"position": _moved(position, move)}

        presentation = document.presentation
        moved = document.with_topology(
            nodes=tuple(
                node.model_copy(update=update(node.id, node.position))
                for node in document.nodes
            ),
            agents=tuple(
                agent.model_copy(update=update(agent.id, agent.position))
                for agent in document.agents
            ),
            presentation=GraphPresentationDocument(
                cards=tuple(
                    card.model_copy(update=update(card.id, card.position))
                    for card in presentation.cards
                ),
                links=presentation.links,
                bindings=presentation.bindings,
                annotations=tuple(
                    annotation.model_copy(
                        update=update(annotation.id, annotation.position)
                    )
                    for annotation in presentation.annotations
                ),
                views=presentation.views,
            ),
        )
        missing = sorted(set(by_id) - found)
        if missing:
            raise ToolError(f"Nothing to move with id {', '.join(missing)}")
        return moved

    return await edit(project_id, graph_id, transform)


async def resize_item(
    project_id: UUID,
    graph_id: str,
    id: Annotated[str, Field(description="A node, card, annotation or Agent id")],
    width: Annotated[float | None, Field(gt=0)] = None,
    height: Annotated[
        float | None,
        Field(gt=0, description="Body height for a node or card"),
    ] = None,
) -> dict[str, Any]:
    """Resize one canvas item. A node is at least 260 wide, a card 150, an Agent
    260 by 96, an annotation 24 by 24. Leave both unset on a node or card to
    return it to its natural size."""

    def transform(document: GraphDocument) -> GraphDocument:
        presentation = document.presentation
        for node in document.nodes:
            if node.id == id:
                layout = (
                    None
                    if width is None and height is None
                    else GraphNodeLayout(
                        width=width
                        if width is not None
                        else (None if node.layout is None else node.layout.width),
                        body_height=height
                        if height is not None
                        else (None if node.layout is None else node.layout.body_height),
                        appendix_height=(
                            None if node.layout is None else node.layout.appendix_height
                        ),
                    )
                )
                return replace_node(
                    document, node.model_copy(update={"layout": layout})
                )
        for card in presentation.cards:
            if card.id == id:
                layout = (
                    None
                    if width is None and height is None
                    else GraphPresentationCardLayout(
                        width=width
                        if width is not None
                        else (None if card.layout is None else card.layout.width),
                        body_height=height
                        if height is not None
                        else (None if card.layout is None else card.layout.body_height),
                    )
                )
                resized = card.model_copy(update={"layout": layout})
                return document.with_topology(
                    presentation=presentation.model_copy(
                        update={
                            "cards": tuple(
                                resized if item.id == id else item
                                for item in presentation.cards
                            )
                        }
                    )
                )
        for annotation in presentation.annotations:
            if annotation.id == id:
                resized_annotation = annotation.model_copy(
                    update={
                        "layout": GraphAnnotationLayout(
                            width=width or annotation.layout.width,
                            height=height or annotation.layout.height,
                        )
                    }
                )
                return document.with_topology(
                    presentation=presentation.model_copy(
                        update={
                            "annotations": tuple(
                                resized_annotation if item.id == id else item
                                for item in presentation.annotations
                            )
                        }
                    )
                )
        for agent in document.agents:
            if agent.id == id:
                resized_agent = GraphAgent.model_validate(
                    {
                        **agent.model_dump(),
                        "width": width or agent.width,
                        "height": height or agent.height,
                    }
                )
                return document.with_topology(
                    agents=tuple(
                        resized_agent if item.id == id else item
                        for item in document.agents
                    )
                )
        raise ToolError(f"Nothing to resize with id {id!r}")

    return await edit(project_id, graph_id, transform)


async def arrange_graph(project_id: UUID, graph_id: str) -> dict[str, Any]:
    """Tidy the canvas: nodes in left-to-right columns by data flow, with source
    cards before the node they feed and output cards after the node they follow.

    Each section wraps its members and moves as one block. Nothing overlaps, and a
    note goes along with the box it stands next to. Every card that has no size
    yet gets one."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        after = arrange_document(
            graph_of(head, graph_id).document, catalog, project=head.document
        )
        return await commit(client, workspace_id, project_id, graph_id, head, after)
