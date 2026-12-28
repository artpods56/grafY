"""Author Python nodes through the same signature and rewrite routes as the editor."""

from typing import Any, Literal
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import wire
from grafy_client.errors import RequestValidationError

from grafy_api.adapters.mcp.context import dump, grafy, type_key


async def preview_python_node(
    project_id: UUID,
    node_id: str,
    code: str,
    renames: wire.PythonPortRenames | None = None,
) -> dict[str, Any]:
    """Check a python.execute node's proposed source without running or saving it.

    Define a typed run function. A single return value produces 'result', and a
    NamedTuple produces one output per field. Supply renames as inputs and outputs
    maps from old names to new ones. Inspect diagnostics and the diff for broken
    or rewritten connections, placed artifacts, cards and views before updating.
    Inside run(), tables support lineage.by_key(output="result", source="rows",
    on=["district", "id"]) for shared keys. For different names use
    output_on="out_id", source_on="in_id" or two equally long lists instead
    of on. Strings must identify one column by ID or title. Resolve ambiguity
    with lineage.column_id("Code__2"). Text keys preserve leading zeros by
    default. Set strict_text=False for numeric comparison of strings.
    Use lineage.identity for unchanged row order or
    lineage.explicit with zero-based (output row, input row) pairs. The runtime
    validates these declarations against the actual data during execution.
    Pass sequence and room_epoch as observed_sequence and observed_room_epoch
    on the edit to reject intervening changes.
    """
    async with grafy() as (client, workspace_id):
        result = await client.endpoints.catalog.preview_python_code(
            workspace_id=workspace_id,
            project_id=project_id,
            node_id=node_id,
            body=wire.PythonPreviewRequest(code=code, renames=renames),
        )
    return dump(result.data)


def _epoch(value: UUID | str | None) -> UUID | None:
    if not isinstance(value, str):
        return value
    try:
        return UUID(value)
    except ValueError as exc:
        raise ToolError("observed_room_epoch must be a UUID.") from exc


def _diagnostics(exc: RequestValidationError) -> dict[str, Any]:
    problem = exc.problem
    if problem is None or problem.code != "python.invalid_python_code":
        raise exc
    return {
        "valid": False,
        "error": problem.code,
        "detail": exc.detail,
        "diagnostics": [dump(item) for item in problem.diagnostics],
    }


async def update_python_node(
    project_id: UUID,
    node_id: str,
    code: str,
    renames: wire.PythonPortRenames | None = None,
    observed_sequence: int | None = None,
    observed_room_epoch: UUID | str | None = None,
) -> dict[str, Any]:
    """Apply source and derived ports to a python.execute node in one edit.

    Use preview_python_node first. To preserve references, pass the same explicit
    renames, e.g. {"inputs": {"text": "query"}, "outputs": {"result": "answer"}}.
    Invalid code returns valid=false with diagnostics and leaves the canvas unchanged.
    """
    async with grafy() as (client, workspace_id):
        try:
            result = await client.endpoints.catalog.apply_python_code(
                workspace_id=workspace_id,
                project_id=project_id,
                node_id=node_id,
                body=wire.PythonApplyRequest(
                    observed_sequence=observed_sequence,
                    observed_room_epoch=_epoch(observed_room_epoch),
                    code=code,
                    renames=renames,
                ),
            )
        except RequestValidationError as exc:
            return _diagnostics(exc)
    return dump(result.data)


async def add_python_input(
    project_id: UUID,
    node_id: str,
    name_hint: str,
    artifact_type: str | wire.ArtifactTypeKeyResponse,
    shape: wire.PortShape = "one",
    required: bool = True,
    observed_sequence: int | None = None,
    observed_room_epoch: UUID | str | None = None,
) -> dict[str, Any]:
    """Insert a typed run parameter on a python.execute node.

    Give an artifact type like 'table.data@1' or {"id": "table.data", "schema_version": 1}.
    Use shape='many' for a list. Wire the returned input_name with connect or
    place_artifacts.
    """
    if isinstance(artifact_type, str):
        key = type_key(artifact_type)
        if key.schema_version < 1:
            raise ToolError("Artifact type version must be positive")
        artifact_type = wire.ArtifactTypeKeyResponse(
            id=key.id, schema_version=key.schema_version
        )
    async with grafy() as (client, workspace_id):
        try:
            result = await client.endpoints.catalog.add_python_input(
                workspace_id=workspace_id,
                project_id=project_id,
                node_id=node_id,
                body=wire.PythonAddInputRequest(
                    observed_sequence=observed_sequence,
                    observed_room_epoch=_epoch(observed_room_epoch),
                    name_hint=name_hint,
                    artifact_type=artifact_type,
                    shape=shape,
                    required=required,
                ),
            )
        except RequestValidationError as exc:
            return _diagnostics(exc)
    return result.data.model_dump(mode="json", exclude={"edge_id", "origin_id"})


async def rename_python_port(
    project_id: UUID,
    node_id: str,
    direction: Literal["input", "output"],
    old_name: str,
    new_name: str,
    observed_sequence: int | None = None,
    observed_room_epoch: UUID | str | None = None,
) -> dict[str, Any]:
    """Rename a run parameter or NamedTuple field and its canvas references in one edit.

    Returns the updated Python source, ports and ids of rewritten edges, placed
    artifacts, cards and views.
    """
    async with grafy() as (client, workspace_id):
        try:
            result = await client.endpoints.catalog.rename_python_port(
                workspace_id=workspace_id,
                project_id=project_id,
                node_id=node_id,
                body=wire.PythonRenamePortRequest(
                    observed_sequence=observed_sequence,
                    observed_room_epoch=_epoch(observed_room_epoch),
                    direction=direction,
                    old_name=old_name,
                    new_name=new_name,
                ),
            )
        except RequestValidationError as exc:
            return _diagnostics(exc)
    return result.data.model_dump(mode="json", exclude={"diff"})
