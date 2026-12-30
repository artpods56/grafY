"""Public render resolution facade composed from focused resolvers."""

from collections.abc import Mapping, Sequence
from typing import Literal
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.graph_documents import (
    ProjectView,
    GraphPresentationViewPane,
)
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.project import CanvasDocument

from grafy_api.features.view_sessions.contracts import ViewInspection

from grafy_api.features.renders.contracts import (
    ArtifactContentService,
    ArtifactGeoService,
    ArtifactGeoTileService,
    ArtifactRegionViewService,
    ArtifactSourceViewService,
    ArtifactTableService,
    ArtifactThumbnailService,
)
from grafy_api.features.renders.draw.canvas import CanvasSpec
from grafy_api.features.renders.layout import CanvasPart
from grafy_api.features.renders.models import RenderRect, WorldBoundsResponse
from grafy_api.features.renders.resolution.canvas import CanvasResolution
from grafy_api.features.renders.resolution.common import (
    InstanceResultReader,
    ReviewPages,
    ResolvedPane,
)
from grafy_api.features.renders.resolution.content import ContentResolution
from grafy_api.features.renders.resolution.geo import GeoResolution
from grafy_api.features.renders.resolution.pane import PaneResolution
from grafy_api.features.renders.resolution.wms import UnderlayLimits


class RenderResolution:
    """Resolve canvas cards and View panes without owning HTTP or render slots."""

    def __init__(
        self,
        *,
        reviews: ReviewPages | None = None,
        content: ArtifactContentService,
        tables: ArtifactTableService,
        geo: ArtifactGeoService,
        geo_tiles: ArtifactGeoTileService,
        source_views: ArtifactSourceViewService,
        thumbnails: ArtifactThumbnailService,
        artifact_regions: ArtifactRegionViewService,
        underlay_limits: UnderlayLimits,
    ) -> None:
        self._content_resolution = ContentResolution(
            content=content,
            tables=tables,
            source_views=source_views,
            thumbnails=thumbnails,
            artifact_regions=artifact_regions,
        )
        self._canvas_resolution = CanvasResolution(content=self._content_resolution)
        self._geo_resolution = GeoResolution(
            geo=geo,
            geo_tiles=geo_tiles,
            source_views=source_views,
            underlay_limits=underlay_limits,
        )
        self._pane_resolution = PaneResolution(
            reviews=reviews,
            content=self._content_resolution,
            geo=self._geo_resolution,
        )

    async def canvas_spec(
        self,
        access: WorkspaceAccess,
        document: CanvasDocument,
        *,
        part: CanvasPart,
        world_bounds: WorldBoundsResponse,
    ) -> CanvasSpec:
        return await self._canvas_resolution.canvas_spec(
            access,
            document,
            part=part,
            world_bounds=world_bounds,
        )

    async def card_artifacts_for_panes(
        self,
        access: WorkspaceAccess,
        document: CanvasDocument,
        panes: Sequence[GraphPresentationViewPane],
    ) -> dict[UUID, ArtifactObject]:
        """Fetch every referenced card artifact once, preserving missing ids."""
        return await self._content_resolution.card_artifacts_for_panes(
            access, document, panes
        )

    async def resolve_pane(
        self,
        access: WorkspaceAccess,
        *,
        project_id: UUID,
        document: CanvasDocument,
        view: ProjectView,
        pane: GraphPresentationViewPane,
        rect: RenderRect,
        inspection: ViewInspection | None,
        instance_results: InstanceResultReader | None,
        card_artifacts: Mapping[UUID, ArtifactObject] | None = None,
        underlay_deadline: float | None = None,
        label_features: Literal["none", "index", "id"] = "none",
    ) -> "ResolvedPane":
        return await self._pane_resolution.resolve_pane(
            access,
            project_id=project_id,
            document=document,
            view=view,
            pane=pane,
            rect=rect,
            inspection=inspection,
            instance_results=instance_results,
            card_artifacts=card_artifacts,
            underlay_deadline=underlay_deadline,
            label_features=label_features,
        )


__all__ = ["RenderResolution"]
