from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query

from grafy_api.features.artifacts.dependencies import (
    ArtifactTableDependency,
    ArtifactTablePatchDependency,
)
from grafy_api.features.artifacts.errors import ArtifactBudgetExceededError
from grafy_api.features.artifacts.http import EditProject, ViewArtifacts
from grafy_api.features.artifacts.schemas import (
    WorkbenchErrorResponse,
)
from grafy_api.features.artifacts.tables.contracts import (
    TableCellResponse,
    TableColumnResponse,
    TablePageResponse,
    TableQueryRequest,
    TableRowTextArtifact,
    TableSchemaResponse,
    TableTextArtifactsRequest,
    TableTextArtifactsResponse,
)
from grafy_api.features.artifacts.tables.patch_contracts import (
    PatchTableRequest,
    TableDiffResponse,
    TablePatchReceipt,
)
from grafy_api.shared.failures import WorkbenchOperationError

router = APIRouter()


def _format_table_page(**kwargs: object) -> TablePageResponse:
    try:
        return TablePageResponse.from_page(**kwargs)  # type: ignore[arg-type]
    except ValueError as exc:
        raise WorkbenchOperationError(str(exc)) from exc


@router.get(
    "/artifacts/{artifact_id}/table/page",
    response_model=TablePageResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid table request"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_table_artifact_page(
    artifact_id: UUID,
    service: ArtifactTableDependency,
    access: ViewArtifacts,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    column_offset: Annotated[int, Query(ge=0)] = 0,
    column_limit: Annotated[int, Query(ge=1, le=100)] = 25,
    column_ids: Annotated[
        list[str] | None,
        Query(min_length=1, max_length=100),
    ] = None,
    max_cell_characters: Annotated[int, Query(ge=32, le=2_000)] = 256,
) -> TablePageResponse:
    requested_column_count = len(column_ids) if column_ids is not None else column_limit
    if limit * requested_column_count * max_cell_characters > 2_000_000:
        raise ArtifactBudgetExceededError(
            "Requested table preview exceeds the 2,000,000-character "
            "response budget; reduce limit, column_limit, or "
            "max_cell_characters"
        )
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    page = await service.load_table_page(
        artifact,
        offset=offset,
        limit=limit,
    )
    return _format_table_page(
        page=page,
        limit=limit,
        column_offset=column_offset,
        column_limit=column_limit,
        column_ids=column_ids,
        max_cell_characters=max_cell_characters,
    )


@router.get(
    "/artifacts/{artifact_id}/table/schema",
    response_model=TableSchemaResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid table request"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_table_artifact_schema(
    artifact_id: UUID,
    service: ArtifactTableDependency,
    access: ViewArtifacts,
) -> TableSchemaResponse:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    page = await service.load_table_page(artifact, offset=0, limit=1)
    return TableSchemaResponse(
        columns=[
            TableColumnResponse(
                id=col.id,
                title=col.title,
                value_type=col.value_type,
                identity_hint=col.identity_hint,
            )
            for col in page.columns
        ],
        total_rows=page.total_rows,
    )


@router.post(
    "/artifacts/{artifact_id}/table/query",
    response_model=TablePageResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid table query"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def query_table_artifact_page(
    artifact_id: UUID,
    query: TableQueryRequest,
    service: ArtifactTableDependency,
    access: ViewArtifacts,
) -> TablePageResponse:
    requested_column_count = (
        len(query.column_ids) if query.column_ids is not None else query.column_limit
    )
    if query.limit * requested_column_count * query.max_cell_characters > 2_000_000:
        raise ArtifactBudgetExceededError(
            "Requested table preview exceeds the 2,000,000-character "
            "response budget; reduce limit, column_limit, or "
            "max_cell_characters"
        )
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    result = await service.load_table_query_page(
        artifact,
        value_filters=query.value_filters + query.session_filters,
        focus_row_index=query.focus_row_index,
        filter_groups=query.filter_groups,
        highlight_groups=query.highlight_groups,
        filter_row_indices=query.filter_row_indices,
        highlight_row_indices=query.highlight_row_indices,
        offset=query.offset,
        limit=query.limit,
    )
    return _format_table_page(
        page=result.page,
        limit=query.limit,
        column_offset=query.column_offset,
        column_limit=query.column_limit,
        column_ids=query.column_ids,
        max_cell_characters=query.max_cell_characters,
        row_indices=result.row_indices,
        highlighted_row_indices=result.highlighted_row_indices,
    )


@router.get(
    "/artifacts/{artifact_id}/table/cell",
    response_model=TableCellResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid cell request"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_table_artifact_cell(
    artifact_id: UUID,
    service: ArtifactTableDependency,
    access: ViewArtifacts,
    row_index: Annotated[int, Query(ge=0)],
    column_id: Annotated[str, Query(min_length=1)],
) -> TableCellResponse:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    value = await service.load_table_cell(
        artifact,
        row_index=row_index,
        column_id=column_id,
    )
    return TableCellResponse.from_value(
        row_index=row_index,
        column_id=column_id,
        value=value,
    )


@router.post(
    "/artifacts/{artifact_id}/table/text-artifacts",
    response_model=TableTextArtifactsResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid request"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def create_table_text_artifacts(
    artifact_id: UUID,
    body: TableTextArtifactsRequest,
    service: ArtifactTableDependency,
    # It writes artifacts, and what it is for is placing one on a canvas.
    access: EditProject,
) -> TableTextArtifactsResponse:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    rows, total_rows = await service.text_artifacts_for_column(
        artifact,
        column_id=body.column_id,
        offset=body.offset,
        limit=body.limit,
    )
    return TableTextArtifactsResponse(
        rows=[
            TableRowTextArtifact(row_index=index, artifact=ref) for index, ref in rows
        ],
        total_rows=total_rows,
    )


@router.post(
    "/artifacts/{artifact_id}/table/patch",
    status_code=201,
    response_model=TablePatchReceipt,
    responses={
        403: {"description": "Edit project and view artifacts capabilities required"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        409: {"description": "The artifact's content hash is not the expected one"},
        413: {"description": "The table patch exceeds the size or row limit"},
        422: {
            "description": "Not a table.data@1 artifact, or the operations "
            "asked for do not fit it"
        },
    },
)
async def patch_table(
    artifact_id: UUID,
    body: PatchTableRequest,
    service: ArtifactTablePatchDependency,
    access: EditProject,
    artifacts_access: ViewArtifacts,
) -> TablePatchReceipt:
    del artifacts_access
    return await service.patch(
        access,
        artifact_id,
        body,
        authored_by=(
            "agent" if access.actor.credential_workspace_id is not None else "user"
        ),
    )


@router.get(
    "/artifacts/{artifact_id}/table/diff",
    response_model=TableDiffResponse,
    responses={
        403: {"description": "View artifacts capability required"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        413: {"description": "The two tables exceed the diff work limit"},
        422: {
            "description": "Not a table.data@1 artifact, no baseline found, "
            "or the diff parameters are invalid"
        },
    },
)
async def diff_table(
    artifact_id: UUID,
    service: ArtifactTablePatchDependency,
    access: ViewArtifacts,
    against: Annotated[UUID | None, Query()] = None,
    baseline: Annotated[Literal["parent", "origin"], Query()] = "parent",
    limit: Annotated[int, Query(ge=1, le=2000)] = 500,
) -> TableDiffResponse:
    return await service.diff(
        access,
        artifact_id,
        against=against,
        baseline=baseline,
        limit=limit,
    )
