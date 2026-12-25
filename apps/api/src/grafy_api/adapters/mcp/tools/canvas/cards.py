"""Place and bind artifact cards, and author canvas annotations."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import CardHandle, GraphBuilder, place_new_items
from grafy_core.domain.graph_documents import (
    GraphAnnotationLayout,
    GraphDocument,
    GraphPoint,
    GraphPresentationAnnotation,
)
from pydantic import Field

from grafy_api.adapters.mcp.context import grafy, graph_of
from grafy_api.adapters.mcp.tools.authoring import (
    ArtifactSpec,
    PortRef,
    artifact_value,
    needs_library_hashes,
    point,
)

from grafy_api.adapters.mcp.tools.canvas.editing import (
    commit,
    edit,
)


async def add_card(
    project_id: UUID,
    graph_id: str,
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
    x: float | None = None,
    y: float | None = None,
) -> dict[str, Any]:
    """Put an artifact card on the canvas: a preview of a node output (table,
    map, image, text...) or of stored artifacts. Give exactly one of `follows`
    or `artifacts`. Without x/y an output card takes the free canvas nearest to the
    right of its node, and nothing else moves."""
    if (follows is None) == (not artifacts):
        raise ToolError("Give exactly one of follows or artifacts")
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        before = graph_of(head, graph_id).document
        builder = GraphBuilder.from_document(catalog, before)
        position = point(x, y)
        handle: CardHandle
        if follows is not None:
            handle = builder.add_output_card(
                builder.node(follows.node).output(follows.port),
                position=position,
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
                position=position,
                card_id=card_id,
            )
        after = builder.build(require_complete=False)
        if position is None:
            after = place_new_items(
                after, [handle.card_id], catalog, project=head.document
            )
        result = await commit(
            client,
            workspace_id,
            project_id,
            graph_id,
            head,
            after,
        )
    return {**result, "card_id": handle.card_id}


async def bind_cards(
    project_id: UUID,
    graph_id: str,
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
        builder = GraphBuilder.from_document(catalog, graph_of(head, graph_id).document)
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
            graph_id,
            head,
            builder.build(require_complete=False),
        )
    return {**result, "binding_id": binding_id}


async def add_annotation(
    project_id: UUID,
    graph_id: str,
    kind: Literal["text", "section"] = "text",
    text: Annotated[str, Field(max_length=8_000)] = "",
    title: Annotated[str, Field(max_length=200)] = "",
    x: float | None = None,
    y: float | None = None,
    width: Annotated[float, Field(ge=24)] = 240.0,
    height: Annotated[float, Field(ge=24)] = 96.0,
    color: Annotated[
        str, Field(pattern=r"^#[0-9A-Fa-f]{6}$", description="Hex colour")
    ] = "#475569",
) -> dict[str, Any]:
    """Draw a note or a named section on the canvas to document the
    Graph. A `text` note carries `text`; a `section` carries a `title` and is
    drawn behind nodes to name a region, so size it to fit every node it should
    show. Drawing it around nodes does not make them its members: only a section
    with members is arranged around them."""
    created: list[str] = []
    position = point(x, y)

    def transform(document: GraphDocument) -> GraphDocument:
        presentation = document.presentation
        taken = {annotation.id for annotation in presentation.annotations}
        number = len(taken) + 1
        while f"annotation-{number:04d}" in taken:
            number += 1
        annotation = GraphPresentationAnnotation(
            id=f"annotation-{number:04d}",
            kind=kind,
            position=position or GraphPoint(x=0, y=0),
            layout=GraphAnnotationLayout(width=width, height=height),
            text=text,
            title=title,
            color=color,
        )
        created.append(annotation.id)
        return document.with_topology(
            presentation=presentation.model_copy(
                update={"annotations": (*presentation.annotations, annotation)}
            )
        )

    result = await edit(
        project_id, graph_id, transform, place=created if position is None else ()
    )
    return {**result, "annotation_id": created[0]}


async def edit_annotation(
    project_id: UUID,
    graph_id: str,
    annotation_id: str,
    text: Annotated[str | None, Field(max_length=8_000)] = None,
    title: Annotated[str | None, Field(max_length=200)] = None,
    color: Annotated[str | None, Field(pattern=r"^#[0-9A-Fa-f]{6}$")] = None,
) -> dict[str, Any]:
    """Change a note's text, a section's title, or an annotation's colour (move
    and resize have their own tools)."""

    def transform(document: GraphDocument) -> GraphDocument:
        presentation = document.presentation
        changed = False
        annotations: list[GraphPresentationAnnotation] = []
        for annotation in presentation.annotations:
            if annotation.id == annotation_id:
                changed = True
                annotation = GraphPresentationAnnotation.model_validate(
                    {
                        **annotation.model_dump(),
                        **({} if text is None else {"text": text}),
                        **({} if title is None else {"title": title}),
                        **({} if color is None else {"color": color}),
                    }
                )
            annotations.append(annotation)
        if not changed:
            raise ToolError(f"No annotation {annotation_id!r}; see get_canvas")
        return document.with_topology(
            presentation=presentation.model_copy(
                update={"annotations": tuple(annotations)}
            )
        )

    return await edit(project_id, graph_id, transform)
