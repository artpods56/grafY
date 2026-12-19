from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Path, Query
from fastapi.responses import Response, StreamingResponse

from grafy_api.artifacts.authoring import InvalidArtifactPayloadError
from grafy_api.artifacts.models import (
    CreateArtifactRequest,
    CreateArtifactResponse,
    GeoExactFeatureResponse,
    GeoFeatureQueryRequest,
    GeoFeatureQueryResponse,
    GeoRasterTileJsonResponse,
    GeoRenderRequest,
    GeoRenderResponse,
    TableCellResponse,
    TableColumnResponse,
    RelatedLineageRequest,
    RelatedLineageResponse,
    RelatedLineageArtifactResponse,
    ResolveLineageRequest,
    ResolveLineageResponse,
    ResolvedLineageTargetResponse,
    TableRowTextArtifact,
    TableTextArtifactsRequest,
    TableTextArtifactsResponse,
    TablePageResponse,
    TableQueryRequest,
    TableSchemaResponse,
    WorkbenchErrorResponse,
)
from grafy_api.shared.artifact_errors import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

from grafy_api.artifacts.errors import (
    ArtifactResponseTooLargeError,
    GeoRasterTileNotFoundError,
    GeoRasterUnavailableError,
    GeoRenderArtifactNotFoundError,
)
from grafy_api.ports.tiler import ImageProxyError
from grafy_api.artifacts.images import matches_current_etag
from .dependencies import (
    ArtifactAuthoringDependency,
    ArtifactContentDependency,
    ArtifactGeoDependency,
    ArtifactGeoTileDependency,
    ArtifactLineageDependency,
    ArtifactTableDependency,
)
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.v1.routes.auth.dependencies import (
    require_workspace_capability_dependency,
)


router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["workbench"])


ViewArtifacts = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
]

EditProject = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
]


@router.post(
    "/artifacts",
    status_code=201,
    response_model=CreateArtifactResponse,
    responses={404: {"description": "Referenced artifact not found"}},
)
async def create_artifact(
    body: CreateArtifactRequest,
    service: ArtifactAuthoringDependency,
    access: EditProject,
) -> CreateArtifactResponse:
    try:
        artifact, created_at = await service.create(
            access.workspace_id,
            artifact_type=body.artifact_type,
            schema_version=body.schema_version,
            payload=body.payload,
            derived_from_artifact_id=body.derived_from_artifact_id,
            title=body.title,
            author_id=access.actor.user_id,
            authored_by=(
                "agent" if access.actor.credential_workspace_id is not None else "user"
            ),
        )
    except InvalidArtifactPayloadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return CreateArtifactResponse(
        artifact_id=artifact.id,
        artifact_type=artifact.artifact_type,
        schema_version=artifact.schema_version,
        content_hash=artifact.sha256,
        derived_from_artifact_id=body.derived_from_artifact_id,
        created_at=created_at,
    )


def _geo_error(exc: WorkbenchOperationError | ImageProxyError) -> HTTPException:
    if isinstance(exc, ImageProxyError):
        return HTTPException(
            exc.status,
            str(exc),
            headers={"Retry-After": exc.retry_after} if exc.retry_after else None,
        )
    if isinstance(exc, GeoRasterUnavailableError):
        return HTTPException(status_code=422, detail=str(exc))
    if isinstance(exc, (GeoRenderArtifactNotFoundError, GeoRasterTileNotFoundError)):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, ArtifactContentUnavailableError):
        return HTTPException(status_code=500, detail=str(exc))
    return HTTPException(status_code=400, detail=str(exc))


@router.post(
    "/artifacts/lineage/resolve",
    response_model=ResolveLineageResponse,
    responses={
        404: {
            "model": WorkbenchErrorResponse,
            "description": "Source artifact not found",
        },
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def resolve_artifact_lineage(
    body: ResolveLineageRequest,
    service: ArtifactLineageDependency,
    access: ViewArtifacts,
) -> ResolveLineageResponse:
    """Propagate selected items onto target artifacts across the graph (ADR 0031)."""
    try:
        resolved = await service.resolve(
            access.workspace_id,
            source_artifact_id=body.source_artifact_id,
            items=[locator.as_item_locator() for locator in body.items],
            target_artifact_ids=body.target_artifact_ids,
            graph_artifact_ids=body.graph_artifact_ids,
            max_hops=body.max_hops,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if resolved is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    return ResolveLineageResponse(
        source_artifact_id=body.source_artifact_id,
        targets={
            str(target_id): ResolvedLineageTargetResponse.from_target(target)
            for target_id, target in resolved.items()
        },
    )


@router.post(
    "/artifacts/lineage/related",
    response_model=RelatedLineageResponse,
    responses={
        404: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact not found",
        },
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_related_artifact_lineage(
    body: RelatedLineageRequest,
    service: ArtifactLineageDependency,
    access: ViewArtifacts,
) -> RelatedLineageResponse:
    """Rank candidate artifacts by how they relate to the active artifact."""
    try:
        related = await service.related(
            access.workspace_id,
            artifact_id=body.artifact_id,
            candidate_artifact_ids=body.candidate_artifact_ids,
            max_hops=body.max_hops,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if related is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    return RelatedLineageResponse(
        artifact_id=body.artifact_id,
        related=[RelatedLineageArtifactResponse.from_entry(entry) for entry in related],
    )


@router.post(
    "/artifacts/geo/render",
    response_model=GeoRenderResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid geo request"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
        503: {"description": "Tiler unavailable or busy"},
    },
)
async def render_geo_artifacts(
    query: GeoRenderRequest,
    service: ArtifactGeoDependency,
    access: ViewArtifacts,
) -> GeoRenderResponse:
    try:
        return await service.load_combined_geo_render(
            query.artifact_ids,
            workspace_id=access.workspace_id,
            basemap=query.basemap,
        )
    except (WorkbenchOperationError, ImageProxyError) as exc:
        raise _geo_error(exc) from exc


@router.get(
    "/artifacts/{artifact_id}/geo/render",
    response_model=GeoRenderResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid geo request"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
        503: {"description": "Tiler unavailable or busy"},
    },
)
async def get_geo_render_descriptor(
    artifact_id: UUID,
    service: ArtifactGeoDependency,
    access: ViewArtifacts,
) -> GeoRenderResponse:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        return await service.load_geo_render(artifact, workspace_id=access.workspace_id)
    except (WorkbenchOperationError, ImageProxyError) as exc:
        raise _geo_error(exc) from exc


@router.post(
    "/artifacts/{artifact_id}/geo/query",
    response_model=GeoFeatureQueryResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid geo query"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def query_geo_features(
    artifact_id: UUID,
    query: GeoFeatureQueryRequest,
    service: ArtifactGeoDependency,
    access: ViewArtifacts,
) -> GeoFeatureQueryResponse:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        return await service.query_geo_features(
            artifact,
            query.rows,
            workspace_id=access.workspace_id,
        )
    except (WorkbenchOperationError, ImageProxyError) as exc:
        raise _geo_error(exc) from exc


@router.get(
    "/artifacts/{source_id}/geo/features/{feature_index}",
    response_model=GeoExactFeatureResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid vector source"},
        404: {"model": WorkbenchErrorResponse, "description": "Feature not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Feature content is unavailable",
        },
    },
)
async def get_geo_exact_feature(
    source_id: UUID,
    service: ArtifactGeoTileDependency,
    access: ViewArtifacts,
    feature_index: Annotated[int, Path(ge=0)],
) -> GeoExactFeatureResponse:
    artifact = await service.get(access.workspace_id, source_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        feature = await service.load_exact_feature(artifact, feature_index)
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if feature is None:
        raise HTTPException(status_code=404, detail="Feature not found")
    return feature


@router.get(
    "/artifacts/{source_id}/geo/features.geojson",
    response_class=Response,
    responses={
        200: {"content": {"application/geo+json": {}}},
        400: {
            "model": WorkbenchErrorResponse,
            "description": "Not a feature collection",
        },
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        413: {
            "model": WorkbenchErrorResponse,
            "description": "Too many features to draw on a map",
        },
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Feature content is unavailable",
        },
    },
)
async def get_geo_features_geojson(
    source_id: UUID,
    service: ArtifactGeoTileDependency,
    access: ViewArtifacts,
    include_indices: Annotated[bool, Query()] = False,
) -> Response:
    """Every stored feature of one collection, as the GeoJSON the map draws."""
    artifact = await service.get(access.workspace_id, source_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        content = await service.load_feature_geojson(
            artifact, include_indices=include_indices
        )
    except ArtifactResponseTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    headers = {
        "Content-Length": str(len(content)),
        "Cache-Control": "private, max-age=300",
    }
    if artifact.sha256 is not None:
        etag_suffix = "-idx" if include_indices else ""
        headers["ETag"] = f'"{artifact.sha256}{etag_suffix}"'
    return Response(
        content=content,
        media_type="application/geo+json",
        headers=headers,
    )


@router.get(
    "/artifacts/{source_id}/geo/raster/tilejson.json",
    response_model=GeoRasterTileJsonResponse,
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Invalid raster source"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Raster projection is unavailable",
        },
        503: {"description": "Tiler unavailable or busy"},
    },
)
async def get_geo_raster_tilejson(
    source_id: UUID,
    service: ArtifactGeoTileDependency,
    access: ViewArtifacts,
) -> GeoRasterTileJsonResponse:
    artifact = await service.get(access.workspace_id, source_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        tilejson = await service.load_raster_tilejson(
            artifact,
            workspace_id=access.workspace_id,
        )
        return tilejson.model_copy(
            update={
                "tiles": [
                    (
                        f"/api/v1/workspaces/{access.workspace_id}/artifacts/"
                        f"{source_id}/geo/raster/{{z}}/{{x}}/{{y}}.png"
                    )
                ]
            }
        )
    except (WorkbenchOperationError, ImageProxyError) as exc:
        raise _geo_error(exc) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Could not load raster TileJSON for artifact {source_id}",
        ) from exc


@router.get(
    "/artifacts/{source_id}/geo/raster/{z}/{x}/{y}.png",
    response_class=Response,
    responses={
        200: {"content": {"image/png": {}, "image/jpeg": {}}},
        204: {"description": "Tile is outside the georeferenced image"},
        400: {"model": WorkbenchErrorResponse, "description": "Invalid raster source"},
        404: {"model": WorkbenchErrorResponse, "description": "Raster tile not found"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Raster tile is unavailable",
        },
        503: {"description": "Tiler unavailable or busy"},
    },
)
async def get_geo_raster_tile(
    source_id: UUID,
    service: ArtifactGeoTileDependency,
    access: ViewArtifacts,
    z: Annotated[int, Path(ge=0, le=24)],
    x: Annotated[int, Path(ge=0)],
    y: Annotated[int, Path(ge=0)],
) -> Response:
    artifact = await service.get(access.workspace_id, source_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        tile = await service.load_raster_tile(
            artifact,
            workspace_id=access.workspace_id,
            z=z,
            x=x,
            y=y,
        )
    except (WorkbenchOperationError, ImageProxyError) as exc:
        raise _geo_error(exc) from exc
    if tile is None:
        return Response(
            status_code=204, headers={"Cache-Control": "private, max-age=300"}
        )
    headers = {
        "Content-Length": str(len(tile.content)),
        "Cache-Control": "private, max-age=300",
    }
    if tile.etag is not None:
        headers["ETag"] = tile.etag
    return Response(
        content=tile.content,
        media_type=tile.content_type,
        headers=headers,
    )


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
        raise HTTPException(
            status_code=400,
            detail=(
                "Requested table preview exceeds the 2,000,000-character "
                "response budget; reduce limit, column_limit, or "
                "max_cell_characters"
            ),
        )
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        page = await service.load_table_page(
            artifact,
            offset=offset,
            limit=limit,
        )
        return TablePageResponse.from_page(
            page,
            limit=limit,
            column_offset=column_offset,
            column_limit=column_limit,
            column_ids=column_ids,
            max_cell_characters=max_cell_characters,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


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
    try:
        page = await service.load_table_page(artifact, offset=0, limit=1)
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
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
        raise HTTPException(
            status_code=400,
            detail=(
                "Requested table preview exceeds the 2,000,000-character "
                "response budget; reduce limit, column_limit, or "
                "max_cell_characters"
            ),
        )
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        result = await service.load_table_query_page(
            artifact,
            value_filters=query.value_filters,
            focus_row_index=query.focus_row_index,
            filter_groups=query.filter_groups,
            highlight_groups=query.highlight_groups,
            filter_row_indices=query.filter_row_indices,
            highlight_row_indices=query.highlight_row_indices,
            offset=query.offset,
            limit=query.limit,
        )
        return TablePageResponse.from_page(
            result.page,
            limit=query.limit,
            column_offset=query.column_offset,
            column_limit=query.column_limit,
            column_ids=query.column_ids,
            max_cell_characters=query.max_cell_characters,
            row_indices=result.row_indices,
            highlighted_row_indices=result.highlighted_row_indices,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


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
    try:
        value = await service.load_table_cell(
            artifact,
            row_index=row_index,
            column_id=column_id,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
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
    try:
        rows, total_rows = await service.text_artifacts_for_column(
            artifact,
            column_id=body.column_id,
            offset=body.offset,
            limit=body.limit,
        )
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return TableTextArtifactsResponse(
        rows=[
            TableRowTextArtifact(row_index=index, artifact=ref) for index, ref in rows
        ],
        total_rows=total_rows,
    )


@router.get(
    "/artifacts/{artifact_id}/content",
    responses={
        304: {"description": "Content has not changed"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        413: {"model": WorkbenchErrorResponse, "description": "Response too large"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_artifact_content(
    artifact_id: UUID,
    service: ArtifactContentDependency,
    access: ViewArtifacts,
    if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
) -> Response:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    headers: dict[str, str] = {}
    etag = service.content_etag(artifact)
    if etag is not None:
        # An inline editor can rewrite the stored bytes under the same id, so
        # the browser revalidates every time instead of trusting a max-age.
        headers["ETag"] = etag
        headers["Cache-Control"] = "private, no-cache"
        if matches_current_etag(if_none_match, etag):
            return Response(status_code=304, headers=headers)
    try:
        content = await service.open_content(artifact)
    except ArtifactResponseTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    download_name = artifact.metadata.get("download_name")
    if isinstance(download_name, str) and download_name != "":
        headers["Content-Disposition"] = f'attachment; filename="{download_name}"'
    if content.content_length is not None:
        headers["Content-Length"] = str(content.content_length)
    return StreamingResponse(
        content=content.chunks(),
        media_type=artifact.content_type,
        headers=headers,
    )


@router.get(
    "/artifacts/{artifact_id}/download",
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Unsupported format"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        413: {"model": WorkbenchErrorResponse, "description": "Response too large"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_artifact_download(
    artifact_id: UUID,
    service: ArtifactContentDependency,
    access: ViewArtifacts,
    format: Annotated[
        str,
        Query(min_length=1, max_length=32, pattern=r"^[a-z0-9_.-]+$"),
    ] = "json",
) -> StreamingResponse:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        content, content_type = await service.load_download(artifact, format)
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ArtifactResponseTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # Deterministic, unique, safe filename: never user-supplied metadata (which
    # may contain path separators). Prefer the format's declared filename
    # suffixed with the short artifact id, falling back to an id-suffixed slug.
    declared = next(
        (
            entry.filename
            for entry in service.export_formats(artifact)
            if entry.format == format
        ),
        None,
    )
    stem = declared.rsplit(".", 1)[0] if declared else format
    filename = f"{stem}-{artifact.id.hex[:8]}"
    if declared and "." in declared:
        filename = f"{filename}.{declared.rsplit('.', 1)[1]}"
    headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
    if content.content_length is not None:
        headers["Content-Length"] = str(content.content_length)
    return StreamingResponse(
        content=content.chunks(),
        media_type=content_type,
        headers=headers,
    )


__all__ = [
    "create_artifact",
    "create_table_text_artifacts",
    "get_artifact_content",
    "get_artifact_download",
    "get_geo_exact_feature",
    "get_geo_features_geojson",
    "get_geo_raster_tile",
    "get_geo_raster_tilejson",
    "get_geo_render_descriptor",
    "get_related_artifact_lineage",
    "query_geo_features",
    "get_table_artifact_cell",
    "get_table_artifact_page",
    "get_table_artifact_schema",
    "query_table_artifact_page",
    "resolve_artifact_lineage",
    "router",
]
