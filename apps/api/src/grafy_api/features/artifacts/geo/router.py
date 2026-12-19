from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Path, Query
from fastapi.responses import Response

from grafy_api.features.artifacts.dependencies import (
    ArtifactGeoDependency,
    ArtifactGeoTileDependency,
)
from grafy_api.features.artifacts.errors import (
    ArtifactResponseTooLargeError,
    GeoRasterTileNotFoundError,
    GeoRasterUnavailableError,
    GeoRenderArtifactNotFoundError,
)
from grafy_api.features.artifacts.geo.contracts import (
    GeoExactFeatureResponse,
    GeoFeatureQueryRequest,
    GeoFeatureQueryResponse,
    GeoRasterTileJsonResponse,
    GeoRenderRequest,
    GeoRenderResponse,
)
from grafy_api.features.artifacts.http import ViewArtifacts
from grafy_api.features.artifacts.schemas import (
    WorkbenchErrorResponse,
)
from grafy_api.ports.tiler import ImageProxyError
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

router = APIRouter()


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
