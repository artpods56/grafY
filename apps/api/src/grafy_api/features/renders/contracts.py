"""Structural artifact-service contracts consumed by headless renders.

This module is a leaf: it imports public artifact contracts, never artifact
implementations, HTTP transport, realtime sessions, or Run service modules.
"""

from collections.abc import Collection
from typing import Protocol
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.identity import WorkspaceAccess

from grafy_api.features.artifacts.contracts import ArtifactValueFilter
from grafy_api.features.artifacts.geo.contracts import GeoRenderResponse
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.regions.contracts import (
    InspectTiffRegionsRequest,
    InspectTiffRegionsResponse,
)
from grafy_api.features.artifacts.source.contracts import (
    SourceInfoResponse,
    SourceRegionResponse,
    SourceView,
)
from grafy_api.features.artifacts.tables.contracts import (
    TableExactMatchGroup,
    TableQueryPage,
)
from grafy_api.ports.wms import GeoTileRead


class ArtifactContentService(Protocol):
    async def get(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None: ...

    async def get_many(
        self,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]: ...


class ArtifactTableService(Protocol):
    async def load_table_query_page(
        self,
        artifact: ArtifactObject,
        *,
        filter_groups: list[TableExactMatchGroup],
        highlight_groups: list[TableExactMatchGroup],
        value_filters: list[ArtifactValueFilter] | None = None,
        focus_row_index: int | None = None,
        filter_row_indices: list[int] | None = None,
        highlight_row_indices: list[int] | None = None,
        offset: int,
        limit: int,
    ) -> TableQueryPage: ...


class ArtifactGeoService(Protocol):
    async def load_geo_render(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
    ) -> GeoRenderResponse: ...


class ArtifactGeoTileService(Protocol):
    async def get(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None: ...

    async def load_feature_geojson(
        self,
        artifact: ArtifactObject,
        *,
        include_indices: bool = False,
    ) -> bytes: ...

    async def load_raster_tile(
        self,
        artifact: ArtifactObject,
        *,
        workspace_id: UUID,
        z: int,
        x: int,
        y: int,
    ) -> GeoTileRead | None: ...


class ArtifactSourceViewService(Protocol):
    async def info(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID | ArtifactObject,
        *,
        page: int,
    ) -> SourceInfoResponse: ...

    async def overview(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID | ArtifactObject,
        *,
        page: int,
        max_edge: int,
    ) -> SourceView: ...

    async def region(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID | ArtifactObject,
        *,
        page: int,
        region: SourceRegionResponse,
        max_edge: int,
    ) -> SourceView: ...


class ArtifactThumbnailService(Protocol):
    async def thumbnail(
        self,
        workspace_id: UUID,
        artifact_id: UUID | ArtifactObject,
        *,
        edge: int,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead: ...


class ArtifactRegionViewService(Protocol):
    async def inspect(
        self,
        access: WorkspaceAccess,
        artifact: UUID | ArtifactObject,
        request: InspectTiffRegionsRequest,
        *,
        allow_overview: bool = False,
    ) -> InspectTiffRegionsResponse: ...


__all__ = [
    "ArtifactContentService",
    "ArtifactGeoService",
    "ArtifactGeoTileService",
    "ArtifactRegionViewService",
    "ArtifactSourceViewService",
    "ArtifactTableService",
    "ArtifactThumbnailService",
]
