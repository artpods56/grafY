"""Validate canvas transforms, commit their commands, and remove selections."""

from collections.abc import Callable, Sequence
from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import (
    GrafyClient,
    ProjectHead,
    canvas_commands,
    place_new_items,
)
from grafy_core.artifacts import ArtifactRefSequence
from grafy_core.domain.collaboration import ProjectCommand
from grafy_core.domain.graph_documents import CanvasNode, CanvasOrigin
from grafy_core.kernel.project import (
    CanvasDocument,
    ProjectDocumentError,
    UnknownNodeError,
)
from pydantic import Field, ValidationError

from grafy_api.adapters.mcp.context import grafy

type Transform = Callable[[CanvasDocument], CanvasDocument]


async def commit(
    client: GrafyClient,
    workspace_id: UUID,
    project_id: UUID,
    head: ProjectHead,
    after: CanvasDocument,
) -> dict[str, Any]:
    """Send what differs between the head and ``after``."""
    commands = canvas_commands(head.document, after)
    return await submit(client, workspace_id, project_id, head, commands)


async def submit(
    client: GrafyClient,
    workspace_id: UUID,
    project_id: UUID,
    head: ProjectHead,
    commands: Sequence[ProjectCommand],
) -> dict[str, Any]:
    if not commands:
        return {
            "changed": False,
            "collaboration_sequence": head.collaboration_sequence,
        }
    submitted = await client.projects.submit_commands(
        workspace_id, project_id, head=head, commands=commands
    )
    return {
        "changed": True,
        "commands": [command.kind.value for command in commands],
        "collaboration_sequence": submitted.head.collaboration_sequence,
    }


async def edit(
    project_id: UUID,
    transform: Transform,
    *,
    place: Sequence[str] = (),
) -> dict[str, Any]:
    """Read the head, transform its canvas, and submit the difference.

    ``place`` names what ``transform`` adds without a place of its own. It is read
    after the transform, so it may be a list the transform fills.
    """
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        after = validated(transform, head.document)
        if place:
            catalog = await client.catalog.get(workspace_id)
            after = place_new_items(after, place, catalog)
        return await commit(client, workspace_id, project_id, head, after)


def validated(transform: Transform, canvas: CanvasDocument) -> CanvasDocument:
    """The transformed canvas, or the broken rules as an error the caller reads."""
    try:
        return transform(canvas)
    except ProjectDocumentError as exc:
        raise ToolError(f"That edit is not possible: {exc}") from exc
    except ValidationError as exc:
        violations = "; ".join(
            error["msg"].removeprefix("Value error, ") for error in exc.errors()
        )
        raise ToolError(f"That edit would leave the canvas invalid: {violations}")


def node_or_raise(canvas: CanvasDocument, node_id: str) -> CanvasNode:
    try:
        return canvas.get_node(node_id)
    except UnknownNodeError as exc:
        raise ToolError(f"No node {node_id!r} on this canvas; see get_canvas") from exc


def _without_cards(origin: CanvasOrigin, removed: set[str]) -> CanvasOrigin | None:
    """Delete the selected cards' contributions, keeping other copies in order."""
    owners = origin.source_card_ids
    if not owners or removed.isdisjoint(owners):
        return origin
    keep = [i for i, owner in enumerate(owners) if owner not in removed]
    if not keep or not isinstance(origin.value, ArtifactRefSequence):
        return None
    refs = origin.value.item_refs
    value = origin.value.model_copy(update={"item_refs": [refs[i] for i in keep]})
    return origin.model_copy(
        update={"value": value, "source_card_ids": tuple(owners[i] for i in keep)}
    )


async def remove_items(
    project_id: UUID,
    ids: Annotated[
        list[str],
        Field(
            min_length=1,
            description=(
                "Ids from get_canvas: nodes, connections, placed artifacts, cards, "
                "card bindings, notes. For a Graph use dissolve_graph or remove_graph"
            ),
        ),
    ],
) -> dict[str, Any]:
    """Delete a selection from the canvas, the Delete key. A removed node takes its
    wires and placed artifacts along, and a card that showed it stays, empty. A
    removed card takes its bindings and the inputs it supplies. A checkpoint restore
    brings anything back."""
    wanted = set(ids)

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        known = {
            item.id
            for items in (
                canvas.nodes,
                canvas.edges,
                canvas.origins,
                canvas.cards,
                canvas.bindings,
                canvas.notes,
            )
            for item in items
        }
        unknown = sorted(wanted - known)
        if unknown:
            raise ToolError(f"Nothing to remove with id {', '.join(unknown)}")
        cards = {card.id for card in canvas.cards if card.id in wanted}
        origins = tuple(
            kept
            for origin in canvas.origins
            if origin.id not in wanted
            and (kept := _without_cards(origin, cards)) is not None
        )
        remaining = canvas.with_changes(origins=origins).remove_items(
            node_ids=wanted, card_ids=cards, note_ids=wanted
        )
        return remaining.with_changes(
            edges=tuple(edge for edge in remaining.edges if edge.id not in wanted),
            bindings=tuple(
                binding for binding in remaining.bindings if binding.id not in wanted
            ),
        )

    return await edit(project_id, transform)
