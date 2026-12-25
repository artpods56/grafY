"""Name, fill, take apart and remove the Graphs on the canvas."""

from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import place_new_items
from grafy_core.domain.collaboration import (
    DissolveGraphCommand,
    RemoveGraphCommand,
    RenameGraphCommand,
)
from grafy_core.domain.graph_documents import DEFAULT_ANNOTATION_COLOR, CanvasGraph
from grafy_core.kernel.project import CanvasDocument
from pydantic import Field

from grafy_api.adapters.mcp.context import grafy, graph_of, new_graph_id
from grafy_api.adapters.mcp.tools.canvas.editing import (
    commit,
    edit,
    submit,
    validated,
)


async def create_graph(
    project_id: UUID,
    name: Annotated[str, Field(min_length=1, max_length=160)],
    graph_id: Annotated[
        str | None, Field(description="Default: an id made from the name")
    ] = None,
    member_ids: Annotated[
        list[str] | None,
        Field(description="Nodes, cards and notes already on the canvas to frame"),
    ] = None,
    color: Annotated[
        str, Field(pattern=r"^#[0-9A-Fa-f]{6}$", description="Hex colour")
    ] = DEFAULT_ANNOTATION_COLOR,
) -> dict[str, Any]:
    """Draw a named frame: a Graph. Without members it is empty and lands on free
    canvas. Any Graph can run as one step (`add_call_node`), the way a function does:
    the inputs nothing feeds and the outputs nothing reads are its ports."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        chosen_id = graph_id or new_graph_id(head.document, name)

        def transform(canvas: CanvasDocument) -> CanvasDocument:
            framed = canvas.add_graph(CanvasGraph(id=chosen_id, name=name, color=color))
            return _assigned(framed, chosen_id, member_ids or [])

        after = validated(transform, head.document)
        if not member_ids:
            catalog = await client.catalog.get(workspace_id)
            after = place_new_items(after, (), catalog)
        result = await commit(client, workspace_id, project_id, head, after)
    return {**result, "graph_id": chosen_id}


async def rename_graph(project_id: UUID, graph_id: str, name: str) -> dict[str, Any]:
    """Give a Graph a new name; its id stays."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        current = graph_of(head.document, graph_id)
        command = RenameGraphCommand(
            graph_id=graph_id, name=name, expected_name=current.name
        )
        return await submit(client, workspace_id, project_id, head, [command])


async def assign_to_graph(
    project_id: UUID,
    member_ids: Annotated[
        list[str], Field(min_length=1, description="Node, card and note ids")
    ],
    graph_id: Annotated[
        str | None, Field(description="The Graph to join, or null to stand loose")
    ],
) -> dict[str, Any]:
    """Move items into a Graph, or out of every Graph. They stay where they stand and
    keep their wires; the frame stretches around them. `arrange_canvas` with this
    graph_id pulls them together."""

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        if graph_id is not None:
            _ = graph_of(canvas, graph_id)
        return _assigned(canvas, graph_id, member_ids)

    return await edit(project_id, transform)


async def dissolve_graph(project_id: UUID, graph_id: str) -> dict[str, Any]:
    """Drop a Graph's frame and name, and keep everything in it as loose items.
    Refused while a call node runs the Graph."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        _ = graph_of(head.document, graph_id)
        command = DissolveGraphCommand(
            graph_id=graph_id,
            expected_member_ids=head.document.members_of(graph_id).ids,
        )
        return await submit(client, workspace_id, project_id, head, [command])


async def remove_graph(project_id: UUID, graph_id: str) -> dict[str, Any]:
    """Remove a Graph with everything in it. Refused while a call node runs it. A
    checkpoint restore brings it back."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        _ = graph_of(head.document, graph_id)
        command = RemoveGraphCommand(
            graph_id=graph_id,
            expected_member_ids=head.document.members_of(graph_id).ids,
        )
        return await submit(client, workspace_id, project_id, head, [command])


def _assigned(
    canvas: CanvasDocument, graph_id: str | None, member_ids: list[str]
) -> CanvasDocument:
    known = {item.id for item in (*canvas.nodes, *canvas.cards, *canvas.notes)}
    unknown = sorted(set(member_ids) - known)
    if unknown:
        raise ToolError(f"No node, card or note with id {', '.join(unknown)}")
    return canvas.assign_to_graph(
        graph_id, node_ids=member_ids, card_ids=member_ids, note_ids=member_ids
    )
