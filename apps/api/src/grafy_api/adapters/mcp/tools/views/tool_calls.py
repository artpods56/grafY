"""Call a Named view's bound live tool on temporary arguments."""

import math
from typing import Annotated, Any, Final
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import (
    CandidatePatch,
    CandidateRow,
    GrafyClientError,
    InlineToolArgument,
    PaneCandidates,
    TableCell,
    TablePage,
    ToolCallArgument,
)
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence
from grafy_core.domain.graph_documents import GraphPresentationViewPaneSourceLiveTool
from mcp.types import ToolAnnotations
from pydantic import Field

from grafy_api.adapters.mcp.context import dump, grafy, graph_of
from grafy_api.adapters.mcp.tools.authoring import (
    ArtifactSpec,
    artifact_value,
    needs_library_hashes,
)

from grafy_api.adapters.mcp.tools.views.inspection import (
    pane_or_raise,
    view_or_raise,
    resolve_target,
)
from grafy_api.adapters.mcp.tools.views.models import CallArgument

_TABLE_DATA: Final = "table.data"

CALL: Final = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    # A provider behind the tool can reach a network service.
    open_world_hint=True,
)
"""Computes on temporary arguments; the Project is not edited."""


def _ref_json(value: ArtifactRef | ArtifactRefSequence) -> dict[str, Any]:
    if isinstance(value, ArtifactRefSequence):
        return {
            "sequence_id": str(value.sequence_id),
            "artifact_type": f"{value.artifact_type}@{value.schema_version}",
            "items": [_ref_json(item) for item in value.item_refs],
        }
    return {
        "artifact_id": str(value.artifact_id),
        "artifact_type": f"{value.artifact_type}@{value.schema_version}",
        "content_hash": value.content_hash,
    }


def _specs(argument: CallArgument) -> list[ArtifactSpec]:
    if argument.artifact is not None:
        return [argument.artifact]
    return argument.sequence or []


def _call_argument(
    argument: CallArgument, hashes: dict[UUID, str | None]
) -> ToolCallArgument:
    if argument.inline is not None:
        return ToolCallArgument(
            to_port=argument.port,
            to_plug=argument.plug,
            inline=InlineToolArgument(
                artifact_type=argument.inline.artifact_type,
                schema_version=argument.inline.schema_version,
                payload=argument.inline.payload,
            ),
        )
    specs = _specs(argument)
    return ToolCallArgument(
        to_port=argument.port,
        to_plug=argument.plug,
        value=artifact_value(
            specs,
            hashes,
            as_sequence=argument.sequence is not None,
        ),
    )


def _cell_text(cell: TableCell | None) -> str:
    if cell is None or cell.display is None:
        return ""
    return str(cell.display).strip()


def _coordinate(cell: TableCell | None, bound: int) -> float | None:
    if cell is None or cell.truncated or isinstance(cell.display, bool):
        return None
    try:
        value = float(_cell_text(cell))
    except ValueError:
        return None
    return value if math.isfinite(value) and abs(value) <= bound else None


def _session_rows(
    page: TablePage, source: GraphPresentationViewPaneSourceLiveTool
) -> tuple[CandidateRow, ...]:
    """Only share bounded display fields, never arbitrary table columns or errors."""
    rows: list[CandidateRow] = []
    for index, row in enumerate(page.rows):
        name = _cell_text(row.get(source.output_label_column or "label"))
        key = _cell_text(row.get(source.output_id_column or "id"))
        if not key or len(key) > 255:
            key = f"row-{page.offset + index}"
        lon = _coordinate(row.get(source.output_lon_column or "lon"), 180)
        lat = _coordinate(row.get(source.output_lat_column or "lat"), 90)
        if lon is None or lat is None:
            lon = lat = None
        rows.append(CandidateRow(id=key, label=(name or key)[:1024], lon=lon, lat=lat))
    return tuple(rows)


async def call_view_tool(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    pane_id: str,
    arguments: Annotated[
        list[CallArgument] | None,
        Field(description="Inputs; describe_view lists the bound tool's input names"),
    ] = None,
    config_overrides: Annotated[
        dict[str, Any] | None,
        Field(
            description="Node targets only: scalar config the node publishes as input"
        ),
    ] = None,
    preview_rows: Annotated[
        int, Field(ge=0, le=100, description="Candidate rows to include; 0 for none")
    ] = 25,
    session_id: UUID | None = None,
    expected_revision: Annotated[int | None, Field(ge=1)] = None,
) -> dict[str, Any]:
    """Compute a view's live-tool pane on temporary arguments: the pane's local node,
    sibling Graph's node, or sibling Graph's public interface. Records no Run, edits
    nothing and moves no node's result, so it needs `view_project` and `start_run`
    but not `edit_project`. Unchanged computations can reuse cached results.

    A table output (a lookup's candidates) comes back as `candidates` rows, shaped by
    the pane's id, label and coordinate columns; read more rows of any output with
    read_table_page on its artifact id. A pane that names an `output_port` gets
    only that output, and for a Graph only the steps it needs run. A Graph,
    provider or operator may contact a network service. Calling it here is an
    explicit request.

    Pass session_id and expected_revision together to show temporary candidates in
    that session. The response includes the updated session. A stale
    expected_revision is rejected with HTTP 409, exactly as update_view_session
    rejects one, and a late result cannot overwrite a newer selection."""
    if (session_id is None) != (expected_revision is None):
        raise ToolError("Pass session_id and expected_revision together")
    async with grafy() as (client, workspace_id):
        if session_id is not None:
            session = await client.view_sessions.get(
                workspace_id, project_id, session_id
            )
            if (session.graph_id, session.view_id) != (graph_id, view_id):
                raise ToolError("The session is inspecting a different Graph or View")
            # The revision is not checked here: the PATCH below is the same gate
            # update_view_session uses, so a stale expected_revision — passed stale
            # or made stale by a concurrent update while this call ran — comes
            # back as the route's own HTTP 409, never as attached candidates.
        head = await client.projects.head(workspace_id, project_id)
        graph = graph_of(head, graph_id)
        view = view_or_raise(graph, view_id)
        pane = pane_or_raise(view, pane_id)
        source = pane.source
        if source.kind != "live-tool":
            raise ToolError(
                f"Pane {pane_id!r} is a {source.kind} pane; only a live-tool pane "
                "can be called"
            )
        target = resolve_target(graph_id, source)
        if target.node_id is None and config_overrides:
            raise ToolError("config_overrides apply to a node, not a Graph interface")
        hashes: dict[UUID, str | None] = {}
        specs = [spec for argument in arguments or [] for spec in _specs(argument)]
        if needs_library_hashes(specs):
            for item in await client.library.list(workspace_id):
                hashes[item.artifact.artifact_id] = item.artifact.sha256
        call_arguments = [
            _call_argument(argument, hashes) for argument in arguments or []
        ]
        outputs = () if source.output_port is None else (source.output_port,)
        if target.node_id is None:
            result = await client.runs.call_graph(
                workspace_id,
                project_id,
                graph_id=target.graph_id,
                arguments=call_arguments,
                outputs=outputs,
            )
        else:
            result = await client.runs.call_node(
                workspace_id,
                project_id,
                graph_id=target.graph_id,
                node_id=target.node_id,
                arguments=call_arguments,
                config_overrides=config_overrides,
                outputs=outputs,
            )
        selected = source.output_port
        if selected is None and len(result.outputs) == 1:
            selected = next(iter(result.outputs))
        response: dict[str, Any] = {
            "target": {
                "scope": "sibling" if target.sibling else "local",
                "graph_id": target.graph_id,
                "node_id": target.node_id,
            },
            "fingerprint": result.fingerprint,
            "output_fingerprints": result.output_fingerprints,
            "outputs": {
                port: _ref_json(value) for port, value in result.outputs.items()
            },
            "selected_output": selected,
        }
        session_rows: tuple[CandidateRow, ...] = ()
        chosen = None if selected is None else result.outputs.get(selected)
        if selected is not None and chosen is None:
            response["note"] = f"The tool produced nothing on output {selected!r}"
        if (
            isinstance(chosen, ArtifactRef)
            and chosen.artifact_type == _TABLE_DATA
            and preview_rows > 0
        ):
            roles = {
                role: getattr(source, f"output_{role}_column")
                for role in ("id", "label", "lon", "lat")
                if getattr(source, f"output_{role}_column") is not None
            }
            try:
                page = await client.artifacts.table_page(
                    workspace_id, chosen.artifact_id, offset=0, limit=preview_rows
                )
            except GrafyClientError as exc:
                response["candidates_error"] = str(exc)
            else:
                if session_id is not None:
                    session_rows = _session_rows(page, source)
                response["candidates"] = {
                    "output": selected,
                    "artifact_id": str(chosen.artifact_id),
                    "columns": [
                        {
                            "id": column.id,
                            "title": column.title,
                            "value_type": column.value_type,
                            "identity_hint": column.identity_hint,
                        }
                        for column in page.columns
                    ],
                    "roles": roles,
                    "total_rows": page.total_rows,
                    "rows": [
                        {name: cell.display for name, cell in row.items()}
                        for row in page.rows
                    ],
                }
        if session_id is not None and expected_revision is not None:
            # Compare again on the server after the potentially slow call. Never
            # retry this PATCH at a newer revision: its rows belong to the old one.
            selected_hash = (result.output_fingerprints or {}).get(selected or "")
            temporary = PaneCandidates(
                status="ready",
                rows=session_rows,
                artifact_id=chosen.artifact_id
                if isinstance(chosen, ArtifactRef)
                else None,
                output_port=selected,
                fingerprint=selected_hash or result.fingerprint,
            )
            updated = await client.view_sessions.update(
                workspace_id,
                project_id,
                session_id,
                expected_revision=expected_revision,
                active_pane_id=pane_id,
                panes=[CandidatePatch(pane_id=pane_id, candidates=temporary)],
            )
            response["session"] = dump(updated)
    return response
