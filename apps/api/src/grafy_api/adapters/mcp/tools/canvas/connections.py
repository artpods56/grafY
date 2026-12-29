"""Connect nodes and place artifact values on input ports."""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import GraphBuilder
from grafy_core.domain.graph_documents import CanvasEdge
from grafy_core.kernel.project import CanvasDocument
from pydantic import Field

from grafy_api.adapters.mcp.context import grafy
from grafy_api.adapters.mcp.tools.authoring import (
    ArtifactSpec,
    ConversionSpec,
    PortRef,
    artifact_value,
    conversions,
    needs_library_hashes,
)

from grafy_api.adapters.mcp.tools.canvas.editing import commit, edit


async def connect(
    project_id: UUID,
    source: PortRef,
    target: PortRef,
    collection_mode: Annotated[
        Literal["direct", "map"],
        Field(description="'map' runs the target once per item of a list output"),
    ] = "direct",
    conversion_path: list[ConversionSpec] | None = None,
) -> dict[str, Any]:
    """Wire an output port to an input port, in one Graph or between two. Checked against the catalog: port
    names, list/single shapes, artifact types (binding a generic node's type
    variable when needed), conversions, one wire per input, and no cycles."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        before = head.document
        builder = GraphBuilder.from_document(catalog, before)
        builder.connect(
            builder.node(source.node).output(source.port),
            builder.node(target.node).input(target.port),
            conversion_path=conversions(conversion_path or []),
            collection_mode=collection_mode,
        )
        after = builder.build(require_complete=False)
        result = await commit(client, workspace_id, project_id, head, after)
    new_edges = [edge.id for edge in after.edges if edge not in before.edges]
    return {**result, "connection_id": new_edges[0] if new_edges else None}


async def update_connection(
    project_id: UUID,
    connection_id: str,
    enabled: Annotated[
        bool | None,
        Field(description="False keeps the wire but stops it carrying values"),
    ] = None,
    collection_mode: Literal["direct", "map"] | None = None,
) -> dict[str, Any]:
    """Turn a wire off or on, or switch it between direct and mapped."""

    def transform(canvas: CanvasDocument) -> CanvasDocument:
        edges: list[CanvasEdge] = []
        found = False
        for edge in canvas.edges:
            if edge.id != connection_id:
                edges.append(edge)
                continue
            found = True
            update: dict[str, Any] = {}
            if enabled is not None:
                update["enabled"] = enabled
            if collection_mode is not None:
                update["collection_mode"] = collection_mode
            edges.append(CanvasEdge.model_validate({**edge.model_dump(), **update}))
        if not found:
            raise ToolError(f"No connection {connection_id!r}; see get_canvas")
        return canvas.with_changes(edges=tuple(edges))

    return await edit(project_id, transform)


async def place_artifacts(
    project_id: UUID,
    target: PortRef,
    artifacts: Annotated[
        list[ArtifactSpec] | None,
        Field(description="Stored artifacts to feed in; one, or several in order"),
    ] = None,
    card: Annotated[
        str | None,
        Field(description="Feed the artifact a standalone card on the canvas shows"),
    ] = None,
    as_sequence: bool = False,
    collection_mode: Literal["direct", "map"] = "direct",
    conversion_path: list[ConversionSpec] | None = None,
) -> dict[str, Any]:
    """Feed stored artifacts (uploads, Library items, earlier results) straight
    into a node input, the Workbench's drop of a file or card onto a port. Give
    `card` to select an existing card. With `artifacts`, the target Graph gets
    a source card for the value or list, reusing a unique matching card."""
    if (card is None) == (not artifacts):
        raise ToolError("Give exactly one of artifacts or card")
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
        before = head.document
        builder = GraphBuilder.from_document(catalog, before)
        source: Any
        if card is not None:
            source = builder.card(card)
        else:
            hashes: dict[UUID, str | None] = {}
            if needs_library_hashes(artifacts or []):
                for item in await client.library.list(workspace_id):
                    hashes[item.artifact.artifact_id] = item.artifact.sha256
            source = artifact_value(artifacts or [], hashes, as_sequence=as_sequence)
        builder.place(
            builder.node(target.node).input(target.port),
            source,
            conversion_path=conversions(conversion_path or []),
            collection_mode=collection_mode,
        )
        after = builder.build(require_complete=False)
        result = await commit(client, workspace_id, project_id, head, after)
    new_origins = [
        origin.id for origin in after.origins if origin not in before.origins
    ]
    return {**result, "placed_id": new_origins[0] if new_origins else None}
