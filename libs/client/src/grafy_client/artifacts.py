import base64
import binascii
from collections.abc import Mapping, Sequence
from typing import Literal
from uuid import UUID

from pydantic import ValidationError

from grafy_client import wire
from grafy_client.errors import GrafyClientError
from grafy_client.models import (
    CreatedArtifact,
    GeoFeatureMatch,
    GeoRender,
    ImageInfo,
    SourceImage,
    SourceInfo,
    SourceViewMeta,
    TableCellValue,
    TablePage,
    TableSchema,
    TiffRegionInspectionResult,
    TiffRegionPatchResult,
)
from grafy_client.transport import HttpTransport


def _decode_region_png(operation: str, png_base64: str) -> bytes:
    try:
        return base64.b64decode(png_base64, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise GrafyClientError(
            operation=operation,
            detail="Server returned a picture whose base64 payload is invalid",
        ) from exc


class ArtifactClient:
    """Create and inspect Workspace artifacts."""

    def __init__(self, transport: HttpTransport) -> None:
        self._transport = transport

    def _path(self, workspace_id: UUID, artifact_id: UUID, suffix: str) -> str:
        return f"/v1/workspaces/{workspace_id}/artifacts/{artifact_id}{suffix}"

    async def create_artifact(
        self,
        workspace_id: UUID,
        *,
        artifact_type: str,
        payload: Mapping[str, object],
        schema_version: int = 1,
        derived_from_artifact_id: UUID | None = None,
        title: str | None = None,
    ) -> CreatedArtifact:
        result = await self._transport.request_json(
            operation="create artifact",
            method="POST",
            path=f"/v1/workspaces/{workspace_id}/artifacts",
            json_payload={
                "artifact_type": artifact_type,
                "schema_version": schema_version,
                "payload": dict(payload),
                "derived_from_artifact_id": (
                    str(derived_from_artifact_id)
                    if derived_from_artifact_id is not None
                    else None
                ),
                "title": title,
            },
        )
        return CreatedArtifact.model_validate(result)

    async def content(self, workspace_id: UUID, artifact_id: UUID) -> bytes:
        response = await self._transport.send(
            operation="read artifact content",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/content"),
        )
        return response.content

    async def table_schema(self, workspace_id: UUID, artifact_id: UUID) -> TableSchema:
        payload = await self._transport.request_json(
            operation="read table schema",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/table/schema"),
        )
        return TableSchema.model_validate(payload)

    async def table_page(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        offset: int = 0,
        limit: int = 50,
        column_offset: int = 0,
        column_limit: int = 25,
        column_ids: Sequence[str] | None = None,
        max_cell_characters: int = 256,
    ) -> TablePage:
        params: dict[str, str | int | list[str]] = {
            "offset": offset,
            "limit": limit,
            "column_offset": column_offset,
            "column_limit": column_limit,
            "max_cell_characters": max_cell_characters,
        }
        if column_ids is not None:
            params["column_ids"] = list(column_ids)
        payload = await self._transport.request_json(
            operation="read table page",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/table/page"),
            params=params,
        )
        return TablePage.model_validate(payload)

    async def table_query(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        filter_rows: Sequence[Mapping[str, str | int | float | bool]] = (),
        highlight_rows: Sequence[Mapping[str, str | int | float | bool]] = (),
        row_indices: Sequence[int] | None = None,
        offset: int = 0,
        limit: int = 50,
        column_offset: int = 0,
        column_limit: int = 25,
        column_ids: Sequence[str] | None = None,
        max_cell_characters: int = 256,
    ) -> TablePage:
        """Rows whose fields equal any one of ``filter_rows`` (exact match).

        Each mapping is one row of ``{column_id: value}``; a row matches when every
        field in it matches. ``highlight_rows`` marks rows without filtering.
        """

        def group(rows: Sequence[Mapping[str, object]]) -> list[dict[str, object]]:
            if not rows:
                return []
            return [{"rows": [{"values": dict(row)} for row in rows]}]

        payload = await self._transport.request_json(
            operation="query table",
            method="POST",
            path=self._path(workspace_id, artifact_id, "/table/query"),
            json_payload={
                "filter_groups": group(filter_rows),
                "highlight_groups": group(highlight_rows),
                "filter_row_indices": (
                    None if row_indices is None else list(row_indices)
                ),
                "offset": offset,
                "limit": limit,
                "column_offset": column_offset,
                "column_limit": column_limit,
                "column_ids": None if column_ids is None else list(column_ids),
                "max_cell_characters": max_cell_characters,
            },
        )
        return TablePage.model_validate(payload)

    async def patch_table(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        request: wire.PatchTableRequest,
    ) -> wire.TablePatchReceipt:
        """A patched copy of the artifact's table, as a new immutable artifact.

        The request serializes with ``exclude_unset``: an omitted optional field
        takes the server default, while an explicit null (such as a cleared cell)
        is sent as null.
        """
        payload = await self._transport.request_json(
            operation="patch table",
            method="POST",
            path=self._path(workspace_id, artifact_id, "/table/patch"),
            json_payload=request.model_dump(mode="json", exclude_unset=True),
        )
        return wire.TablePatchReceipt.model_validate(payload)

    async def diff_table(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        against: UUID | None = None,
        baseline: Literal["parent", "origin"] = "parent",
        limit: int = 500,
    ) -> wire.TableDiffResponse:
        """How the artifact's table differs from a lineage baseline or another table."""
        params: dict[str, str | int] = {"baseline": baseline, "limit": limit}
        if against is not None:
            params["against"] = str(against)
        payload = await self._transport.request_json(
            operation="diff table",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/table/diff"),
            params=params,
        )
        return wire.TableDiffResponse.model_validate(payload)

    async def table_cell(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        row_index: int,
        column_id: str,
    ) -> TableCellValue:
        payload = await self._transport.request_json(
            operation="read table cell",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/table/cell"),
            params={"row_index": row_index, "column_id": column_id},
        )
        return TableCellValue.model_validate(payload)

    async def image_info(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int = 0,
    ) -> ImageInfo:
        payload = await self._transport.request_json(
            operation="read image info",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/image/info"),
            params={"page": page},
        )
        return ImageInfo.model_validate(payload)

    async def source_info(
        self, workspace_id: UUID, artifact_id: UUID, *, page: int = 0
    ) -> SourceInfo:
        """Size, page count and limits of an image or PDF artifact's page."""
        payload = await self._transport.request_json(
            operation="read source info",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/source/info"),
            params={"page": page},
        )
        return SourceInfo.model_validate(payload)

    async def source_view(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int = 0,
        max_edge: int = 1024,
    ) -> SourceImage:
        """The whole page as a PNG no longer than ``max_edge`` on its long side."""
        return await self._source_image(
            "read source view",
            workspace_id,
            artifact_id,
            "/source/view",
            {"page": page, "max_edge": max_edge},
        )

    async def source_region(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        x: int,
        y: int,
        width: int,
        height: int,
        page: int = 0,
        max_edge: int = 1024,
    ) -> SourceImage:
        """A pixel rectangle of the page as a PNG, native size up to ``max_edge``."""
        return await self._source_image(
            "read source region",
            workspace_id,
            artifact_id,
            "/source/region",
            {
                "x": x,
                "y": y,
                "width": width,
                "height": height,
                "page": page,
                "max_edge": max_edge,
            },
        )

    async def _source_image(
        self,
        operation: str,
        workspace_id: UUID,
        artifact_id: UUID,
        suffix: str,
        params: Mapping[str, int],
    ) -> SourceImage:
        response = await self._transport.send(
            operation=operation,
            method="GET",
            path=self._path(workspace_id, artifact_id, suffix),
            params=params,
        )
        try:
            view = SourceViewMeta.model_validate_json(
                response.headers.get("X-Grafy-Source-View", "")
            )
        except ValidationError as exc:
            raise GrafyClientError(
                operation=operation,
                detail="Server returned a picture without a valid description",
                status_code=response.status_code,
                request_id=response.headers.get("X-Request-ID"),
            ) from exc
        return SourceImage(png=response.content, view=view)

    async def geo_render(self, workspace_id: UUID, artifact_id: UUID) -> GeoRender:
        payload = await self._transport.request_json(
            operation="read geo render descriptor",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/geo/render"),
        )
        return GeoRender.model_validate(payload)

    async def geo_query(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        rows: Sequence[Mapping[str, str | int | float | bool]],
    ) -> GeoFeatureMatch:
        """Features whose properties equal any one of ``rows`` (exact match)."""
        payload = await self._transport.request_json(
            operation="query geo features",
            method="POST",
            path=self._path(workspace_id, artifact_id, "/geo/query"),
            json_payload={"rows": [{"values": dict(row)} for row in rows]},
        )
        return GeoFeatureMatch.model_validate(payload)

    async def inspect_tiff_regions(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        request: wire.InspectTiffRegionsRequest,
    ) -> TiffRegionInspectionResult:
        """A PNG of the artifact's text regions, with what the picture shows.

        The request serializes with ``exclude_unset``: a field left unset takes
        the server default, while an explicit null (such as a cleared region
        text) is sent as null.
        """
        payload = await self._transport.request_json(
            operation="inspect tiff regions",
            method="POST",
            path=self._path(workspace_id, artifact_id, "/regions/inspect"),
            json_payload=request.model_dump(mode="json", exclude_unset=True),
        )
        response = wire.InspectTiffRegionsResponse.model_validate(payload)
        return TiffRegionInspectionResult(
            png=_decode_region_png("inspect tiff regions", response.png_base64),
            inspection=response.inspection,
        )

    async def patch_tiff_regions(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        request: wire.PatchTiffRegionsRequest,
    ) -> TiffRegionPatchResult:
        """A patched copy of the artifact's regions, with an optional preview."""
        payload = await self._transport.request_json(
            operation="patch tiff regions",
            method="POST",
            path=self._path(workspace_id, artifact_id, "/regions/patch"),
            json_payload=request.model_dump(mode="json", exclude_unset=True),
        )
        response = wire.PatchTiffRegionsResponse.model_validate(payload)
        preview = None
        if response.preview is not None:
            preview = TiffRegionInspectionResult(
                png=_decode_region_png(
                    "patch tiff regions", response.preview.png_base64
                ),
                inspection=response.preview.inspection,
            )
        return TiffRegionPatchResult(
            receipt=response.receipt,
            preview=preview,
            preview_error=response.preview_error,
        )

    async def patch_geo_features(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        request: wire.PatchGeoFeaturesRequest,
    ) -> wire.GeoPatchReceipt:
        """A patched copy of the artifact's features, as a new immutable artifact.

        The request serializes with ``exclude_unset``: a field left unset takes
        the server default, while an explicit null (such as ``geometry: None``
        clearing a feature's geometry, or a JSON null property value) is sent
        as null.
        """
        payload = await self._transport.request_json(
            operation="patch geo features",
            method="POST",
            path=self._path(workspace_id, artifact_id, "/geo/patch"),
            json_payload=request.model_dump(mode="json", exclude_unset=True),
        )
        return wire.GeoPatchReceipt.model_validate(payload)

    async def diff_tiff_regions(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        against: UUID | None = None,
        baseline: Literal["parent", "origin"] = "parent",
    ) -> wire.TiffRegionDiffResponse:
        """How the artifact's regions differ from a baseline.

        ``baseline`` picks the comparison target: ``"parent"`` is the artifact
        this one was patched from, ``"origin"`` the root of its lineage. An
        explicit ``against`` artifact overrides ``"parent"``; together with
        ``"origin"`` it is refused (422). It is omitted from the query when
        ``None``.
        """
        params: dict[str, str] = {"baseline": baseline}
        if against is not None:
            params["against"] = str(against)
        payload = await self._transport.request_json(
            operation="diff tiff regions",
            method="GET",
            path=self._path(workspace_id, artifact_id, "/regions/diff"),
            params=params,
        )
        return wire.TiffRegionDiffResponse.model_validate(payload)
