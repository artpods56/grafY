# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from typing import Literal
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class ArtifactsEndpoints(BaseEndpoints):
    async def artifact_thumbnail(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        page: int | None = None,
        edge: Literal[128, 256, 512, 1024] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "artifact_thumbnail",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/thumbnail",
            bytes,
            params={"page": page, "edge": edge},
            headers=headers,
        )

    async def create_artifact(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.CreateArtifactRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.CreateArtifactResponse]:
        return await self._request(
            "create_artifact",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts",
            wire.CreateArtifactResponse,
            body=body,
            headers=headers,
        )

    async def create_table_text_artifacts(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.TableTextArtifactsRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TableTextArtifactsResponse]:
        return await self._request(
            "create_table_text_artifacts",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/table/text-artifacts",
            wire.TableTextArtifactsResponse,
            body=body,
            headers=headers,
        )

    async def diff_table(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        against: UUID | str | None = None,
        baseline: Literal["parent", "origin"] | None = None,
        limit: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TableDiffResponse]:
        return await self._request(
            "diff_table",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/table/diff",
            wire.TableDiffResponse,
            params={"against": against, "baseline": baseline, "limit": limit},
            headers=headers,
        )

    async def diff_tiff_regions(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        against: UUID | str | None = None,
        baseline: Literal["parent", "origin"] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TiffRegionDiffResponse]:
        return await self._request(
            "diff_tiff_regions",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/regions/diff",
            wire.TiffRegionDiffResponse,
            params={"against": against, "baseline": baseline},
            headers=headers,
        )

    async def get_artifact_content(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "get_artifact_content",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/content",
            bytes,
            headers=headers,
        )

    async def get_artifact_download(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        format: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "get_artifact_download",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/download",
            bytes,
            params={"format": format},
            headers=headers,
        )

    async def get_artifact_source_names(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.ArtifactSourceNamesRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ArtifactSourceNamesResponse]:
        return await self._request(
            "get_artifact_source_names",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/source-names",
            wire.ArtifactSourceNamesResponse,
            body=body,
            headers=headers,
        )

    async def get_geo_exact_feature(
        self,
        *,
        source_id: UUID | str,
        feature_index: int,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.GeoExactFeatureResponse]:
        return await self._request(
            "get_geo_exact_feature",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(source_id)}/geo/features/{segment(feature_index)}",
            wire.GeoExactFeatureResponse,
            headers=headers,
        )

    async def get_geo_features_geojson(
        self,
        *,
        source_id: UUID | str,
        workspace_id: UUID | str,
        include_indices: bool | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "get_geo_features_geojson",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(source_id)}/geo/features.geojson",
            bytes,
            params={"include_indices": include_indices},
            headers=headers,
        )

    async def get_geo_raster_tile(
        self,
        *,
        source_id: UUID | str,
        z: int,
        x: int,
        y: int,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "get_geo_raster_tile",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(source_id)}/geo/raster/{segment(z)}/{segment(x)}/{segment(y)}.png",
            bytes,
            headers=headers,
        )

    async def get_geo_raster_tilejson(
        self,
        *,
        source_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.GeoRasterTileJsonResponse]:
        return await self._request(
            "get_geo_raster_tilejson",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(source_id)}/geo/raster/tilejson.json",
            wire.GeoRasterTileJsonResponse,
            headers=headers,
        )

    async def get_geo_render_descriptor(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.GeoRenderResponse]:
        return await self._request(
            "get_geo_render_descriptor",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/geo/render",
            wire.GeoRenderResponse,
            headers=headers,
        )

    async def get_gpkg_layers(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.GpkgLayersResponse]:
        return await self._request(
            "get_gpkg_layers",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/gpkg/layers",
            wire.GpkgLayersResponse,
            headers=headers,
        )

    async def get_related_artifact_lineage(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.RelatedLineageRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.RelatedLineageResponse]:
        return await self._request(
            "get_related_artifact_lineage",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/lineage/related",
            wire.RelatedLineageResponse,
            body=body,
            headers=headers,
        )

    async def get_table_artifact_cell(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        row_index: int,
        column_id: str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TableCellResponse]:
        return await self._request(
            "get_table_artifact_cell",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/table/cell",
            wire.TableCellResponse,
            params={"row_index": row_index, "column_id": column_id},
            headers=headers,
        )

    async def get_table_artifact_page(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        offset: int | None = None,
        limit: int | None = None,
        column_offset: int | None = None,
        column_limit: int | None = None,
        column_ids: list[str] | None = None,
        max_cell_characters: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TablePageResponse]:
        return await self._request(
            "get_table_artifact_page",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/table/page",
            wire.TablePageResponse,
            params={
                "offset": offset,
                "limit": limit,
                "column_offset": column_offset,
                "column_limit": column_limit,
                "column_ids": column_ids,
                "max_cell_characters": max_cell_characters,
            },
            headers=headers,
        )

    async def get_table_artifact_schema(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TableSchemaResponse]:
        return await self._request(
            "get_table_artifact_schema",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/table/schema",
            wire.TableSchemaResponse,
            headers=headers,
        )

    async def image_info(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        page: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ImageInfoResponse]:
        return await self._request(
            "image_info",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/image/info",
            wire.ImageInfoResponse,
            params={"page": page},
            headers=headers,
        )

    async def image_thumbnail(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        page: int | None = None,
        edge: Literal[128, 256, 512, 1024] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "image_thumbnail",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/image/thumbnail",
            bytes,
            params={"page": page, "edge": edge},
            headers=headers,
        )

    async def image_tile(
        self,
        *,
        artifact_id: UUID | str,
        z: int,
        x: int,
        y: int,
        extension: Literal["png", "jpg"],
        workspace_id: UUID | str,
        page: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "image_tile",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/image/tiles/{segment(z)}/{segment(x)}/{segment(y)}.{segment(extension)}",
            bytes,
            params={"page": page},
            headers=headers,
        )

    async def inspect_tiff_regions(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.InspectTiffRegionsRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.InspectTiffRegionsResponse]:
        return await self._request(
            "inspect_tiff_regions",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/regions/inspect",
            wire.InspectTiffRegionsResponse,
            body=body,
            headers=headers,
        )

    async def patch_geo_features(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.PatchGeoFeaturesRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.GeoPatchReceipt]:
        return await self._request(
            "patch_geo_features",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/geo/patch",
            wire.GeoPatchReceipt,
            body=body,
            headers=headers,
        )

    async def patch_table(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.PatchTableRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TablePatchReceipt]:
        return await self._request(
            "patch_table",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/table/patch",
            wire.TablePatchReceipt,
            body=body,
            headers=headers,
        )

    async def patch_tiff_regions(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.PatchTiffRegionsRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.PatchTiffRegionsResponse]:
        return await self._request(
            "patch_tiff_regions",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/regions/patch",
            wire.PatchTiffRegionsResponse,
            body=body,
            headers=headers,
        )

    async def pdf_info(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.PdfInfoResponse]:
        return await self._request(
            "pdf_info",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/pdf/info",
            wire.PdfInfoResponse,
            headers=headers,
        )

    async def pdf_page(
        self,
        *,
        artifact_id: UUID | str,
        page: int,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "pdf_page",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/pdf/pages/{segment(page)}",
            bytes,
            headers=headers,
        )

    async def query_geo_features(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.GeoFeatureQueryRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.GeoFeatureQueryResponse]:
        return await self._request(
            "query_geo_features",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/geo/query",
            wire.GeoFeatureQueryResponse,
            body=body,
            headers=headers,
        )

    async def query_table_artifact_page(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        body: wire.TableQueryRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.TablePageResponse]:
        return await self._request(
            "query_table_artifact_page",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/table/query",
            wire.TablePageResponse,
            body=body,
            headers=headers,
        )

    async def render_geo_artifacts(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.GeoRenderRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.GeoRenderResponse]:
        return await self._request(
            "render_geo_artifacts",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/geo/render",
            wire.GeoRenderResponse,
            body=body,
            headers=headers,
        )

    async def resolve_artifact_lineage(
        self,
        *,
        workspace_id: UUID | str,
        body: wire.ResolveLineageRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ResolveLineageResponse]:
        return await self._request(
            "resolve_artifact_lineage",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/lineage/resolve",
            wire.ResolveLineageResponse,
            body=body,
            headers=headers,
        )

    async def source_info(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        page: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.SourceInfoResponse]:
        return await self._request(
            "source_info",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/source/info",
            wire.SourceInfoResponse,
            params={"page": page},
            headers=headers,
        )

    async def source_region(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        x: int,
        y: int,
        width: int,
        height: int,
        page: int | None = None,
        max_edge: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "source_region",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/source/region",
            bytes,
            params={
                "x": x,
                "y": y,
                "width": width,
                "height": height,
                "page": page,
                "max_edge": max_edge,
            },
            headers=headers,
        )

    async def source_view(
        self,
        *,
        artifact_id: UUID | str,
        workspace_id: UUID | str,
        page: int | None = None,
        max_edge: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "source_view",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/artifacts/{segment(artifact_id)}/source/view",
            bytes,
            params={"page": page, "max_edge": max_edge},
            headers=headers,
        )
