"""Move, resize, and arrange items on the canvas."""

from collections import defaultdict
from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_core.domain.graph_documents import (
    GraphAgent,
    GraphAnnotationLayout,
    GraphDocument,
    GraphNode,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationDocument,
    GraphPresentationViewer,
    GraphPresentationViewerLayout,
)
from pydantic import Field

from grafy_api.adapters.mcp.context import ToolModel

from grafy_api.adapters.mcp.tools.canvas.editing import (
    CARD_OFFSET,
    COLUMN_WIDTH,
    ROW_HEIGHT,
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
                viewers=tuple(
                    viewer.model_copy(update=update(viewer.id, viewer.position))
                    for viewer in presentation.viewers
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
        for viewer in presentation.viewers:
            if viewer.id == id:
                layout = (
                    None
                    if width is None and height is None
                    else GraphPresentationViewerLayout(
                        width=width
                        if width is not None
                        else (None if viewer.layout is None else viewer.layout.width),
                        body_height=height
                        if height is not None
                        else (
                            None if viewer.layout is None else viewer.layout.body_height
                        ),
                    )
                )
                resized = viewer.model_copy(update={"layout": layout})
                return document.with_topology(
                    presentation=presentation.model_copy(
                        update={
                            "viewers": tuple(
                                resized if item.id == id else item
                                for item in presentation.viewers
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


def _layered_positions(document: GraphDocument) -> dict[str, GraphPoint]:
    """Columns by longest path from the sources, rows by current height."""
    incoming: dict[str, list[str]] = defaultdict(list)
    for edge in document.edges:
        incoming[edge.to_node].append(edge.from_node)
    depth: dict[str, int] = {}

    def depth_of(node_id: str, seen: frozenset[str]) -> int:
        if node_id in depth:
            return depth[node_id]
        parents = [parent for parent in incoming[node_id] if parent not in seen]
        value = 0
        if parents:
            value = 1 + max(depth_of(parent, seen | {node_id}) for parent in parents)
        depth[node_id] = value
        return value

    for node in document.nodes:
        _ = depth_of(node.id, frozenset())
    columns: dict[int, list[GraphNode]] = defaultdict(list)
    for node in document.nodes:
        columns[depth[node.id]].append(node)
    left = min((node.position.x for node in document.nodes), default=0.0)
    top = min((node.position.y for node in document.nodes), default=0.0)
    positions: dict[str, GraphPoint] = {}
    for column, members in columns.items():
        members.sort(key=lambda node: (node.position.y, node.position.x))
        for row, node in enumerate(members):
            positions[node.id] = GraphPoint(
                x=left + column * (COLUMN_WIDTH + CARD_OFFSET * 0.5),
                y=top + row * ROW_HEIGHT,
            )
    return positions


async def arrange_graph(project_id: UUID, graph_id: str) -> dict[str, Any]:
    """Tidy the canvas: nodes in left-to-right columns by data flow, each output
    card beside the node it follows. Annotations stay where they are."""

    def transform(document: GraphDocument) -> GraphDocument:
        positions = _layered_positions(document)
        followed = {
            link.target_viewer_id: link.source_node_id
            for link in document.presentation.links
        }
        stacked: dict[str, int] = defaultdict(int)
        viewers: list[GraphPresentationViewer] = []
        for viewer in document.presentation.viewers:
            node_id = followed.get(viewer.id)
            if node_id is None or node_id not in positions:
                viewers.append(viewer)
                continue
            anchor = positions[node_id]
            offset = stacked[node_id]
            stacked[node_id] += 1
            viewers.append(
                viewer.model_copy(
                    update={
                        "position": GraphPoint(
                            x=anchor.x + CARD_OFFSET * 0.9,
                            y=anchor.y + offset * (ROW_HEIGHT * 0.5),
                        )
                    }
                )
            )
        return document.with_topology(
            nodes=tuple(
                node.model_copy(update={"position": positions[node.id]})
                for node in document.nodes
            ),
            presentation=document.presentation.model_copy(
                update={"viewers": tuple(viewers)}
            ),
        )

    return await edit(project_id, graph_id, transform)
