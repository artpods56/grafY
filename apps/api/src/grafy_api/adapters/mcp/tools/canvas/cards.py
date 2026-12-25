"""Place and bind artifact cards, and write notes on the canvas."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import CardHandle, GraphBuilder, place_new_items
from grafy_core.domain.graph_documents import (
    DEFAULT_ANNOTATION_COLOR,
    CanvasNote,
    GraphAnnotationLayout,
    GraphPoint,
)
from grafy_core.kernel.project import CanvasDocument
from pydantic import Field

from grafy_api.adapters.mcp.context import grafy, graph_of
from grafy_api.adapters.mcp.tools.authoring import (
    ArtifactSpec,
    PortRef,
    artifact_value,
    needs_library_hashes,
)

from grafy_api.adapters.mcp.tools.canvas.editing import (
    commit,
    edit,
)


async def add_card(
    project_id: UUID,
    follows: Annotated[
        PortRef | None,
        Field(description="Show what this node output produces, across Runs"),
    ] = None,
    artifacts: Annotated[
        list[ArtifactSpec] | None,
        Field(description="Show these stored artifacts (a standalone card)"),
    ] = None,
    projection: Annotated[
        list[str] | None,
        Field(description="Output card only: the nested field path it previews"),
    ] = None,
    card_id: str | None = None,
    graph_id: Annotated[
        str | None,
        Field(
            description="Put a card of stored artifacts into this Graph's frame. An "
            "output card always joins the Graph of the node it follows"
        ),
    ] = None,
) -> dict[str, Any]:
    """Put an artifact card on the canvas: a preview of a node output (table,
    map, image, text...) or of stored artifacts. Give exactly one of `follows`
    or `artifacts`. An output card takes the free canvas nearest to the right of its
    node, and nothing else moves."""
    if (follows is None) == (not artifacts):
        raise ToolError("Give exactly one of follows or artifacts")
    if follows is not None and graph_id is not None:
        raise ToolError("An output card joins its node's Graph; leave graph_id out")
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        if graph_id is not None:
            _ = graph_of(head.document, graph_id)
        builder = GraphBuilder.from_document(catalog, head.document)
        handle: CardHandle
        if follows is not None:
            handle = builder.add_output_card(
                builder.node(follows.node).output(follows.port),
                projection=projection or [],
                card_id=card_id,
            )
        else:
            hashes: dict[UUID, str | None] = {}
            specs = artifacts or []
            if needs_library_hashes(specs):
                for item in await client.library.list(workspace_id):
                    hashes[item.artifact.artifact_id] = item.artifact.sha256
            handle = builder.add_artifact_card(
                artifact_value(specs, hashes, as_sequence=False),
                card_id=card_id,
                graph_id=graph_id,
            )
        after = place_new_items(
            builder.build(require_complete=False), [handle.card_id], catalog
        )
        result = await commit(client, workspace_id, project_id, head, after)
    return {**result, "card_id": handle.card_id}


async def bind_cards(
    project_id: UUID,
    source_card: str,
    target_card: str,
    fields: Annotated[
        dict[str, str],
        Field(min_length=1, description="source field -> target field to match"),
    ],
    effects: Annotated[
        list[Literal["filter", "highlight", "focus"]],
        Field(min_length=1),
    ] = ["highlight", "focus"],  # noqa: B006 - an immutable tool default
) -> dict[str, Any]:
    """Link two cards: selecting rows or features on the source card filters,
    highlights or focuses the matching ones on the target card."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        builder = GraphBuilder.from_document(catalog, head.document)
        binding_id = builder.bind_cards(
            builder.card(source_card),
            builder.card(target_card),
            fields,
            effects=effects,
        )
        result = await commit(
            client,
            workspace_id,
            project_id,
            head,
            builder.build(require_complete=False),
        )
    return {**result, "binding_id": binding_id}


async def add_note(
    project_id: UUID,
    text: Annotated[str, Field(max_length=8_000)],
    graph_id: Annotated[
        str | None, Field(description="Put the note into this Graph's frame")
    ] = None,
    width: Annotated[float, Field(ge=24)] = 240.0,
    height: Annotated[float, Field(ge=24)] = 96.0,
    color: Annotated[
        str, Field(pattern=r"^#[0-9A-Fa-f]{6}$", description="Hex colour")
    ] = DEFAULT_ANNOTATION_COLOR,
) -> dict[str, Any]:
    """Write a note on the canvas, on free space. To frame and name a group of nodes
    use create_graph instead."""
    created: list[str] = []

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        if graph_id is not None:
            _ = graph_of(canvas, graph_id)
        taken = {note.id for note in canvas.notes}
        number = len(taken) + 1
        while f"note-{number:04d}" in taken:
            number += 1
        note = CanvasNote(
            id=f"note-{number:04d}",
            graph_id=graph_id,
            position=GraphPoint(x=0, y=0),
            layout=GraphAnnotationLayout(width=width, height=height),
            text=text,
            color=color,
        )
        created.append(note.id)
        return canvas.with_changes(notes=(*canvas.notes, note))

    result = await edit(project_id, transform, place=created)
    return {**result, "note_id": created[0]}


async def edit_note(
    project_id: UUID,
    note_id: str,
    text: Annotated[str | None, Field(max_length=8_000)] = None,
    color: Annotated[str | None, Field(pattern=r"^#[0-9A-Fa-f]{6}$")] = None,
) -> dict[str, Any]:
    """Change a note's text or colour (move and resize have their own tools)."""

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        changes: dict[str, Any] = {}
        if text is not None:
            changes["text"] = text
        if color is not None:
            changes["color"] = color.upper()
        if all(note.id != note_id for note in canvas.notes):
            raise ToolError(f"No note {note_id!r}; see get_canvas")
        return canvas.with_changes(
            notes=tuple(
                note.model_copy(update=changes) if note.id == note_id else note
                for note in canvas.notes
            )
        )

    return await edit(project_id, transform)
