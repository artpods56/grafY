"""Canvas, View and pane handlers share a resource budget and artifact access."""

import asyncio
from collections.abc import Sequence
from typing import Literal
from uuid import UUID

from grafy_core.domain.graph_documents import (
    ProjectView,
    GraphPresentationViewPane,
)
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.project import CanvasDocument

from grafy_api.features.view_sessions.contracts import ViewInspection

from grafy_api.features.renders.budget import ACQUIRE_TIMEOUT_SECONDS, RenderBudget
from grafy_api.features.renders.contracts import (
    ArtifactContentService,
    ArtifactGeoService,
    ArtifactGeoTileService,
    ArtifactRegionViewService,
    ArtifactSourceViewService,
    ArtifactTableService,
    ArtifactThumbnailService,
)
from grafy_api.features.renders.models import (
    MAX_CONCURRENT_RENDERS,
    RENDER_TIMEOUT_SECONDS,
    HeadlessRender,
)
from grafy_api.features.renders.render_canvas import RenderCanvas
from grafy_api.features.renders.render_pane import RenderPane
from grafy_api.features.renders.render_view import RenderView
from grafy_api.features.renders.resolution.common import (
    InstanceResultReader,
    ReviewPages,
)
from grafy_api.features.renders.resolution.service import RenderResolution
from grafy_api.features.renders.resolution.wms import UnderlayLimits


class HeadlessRenderService:
    """Renders canvas, View and pane pictures under one shared resource budget."""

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
        concurrent_renders: int = MAX_CONCURRENT_RENDERS,
        acquire_timeout: float = ACQUIRE_TIMEOUT_SECONDS,
        timeout: float = RENDER_TIMEOUT_SECONDS,
        slots: asyncio.Semaphore | None = None,
        underlay_limits: UnderlayLimits | None = None,
    ) -> None:
        if underlay_limits is None:
            underlay_limits = UnderlayLimits()
        self._budget = RenderBudget(
            concurrent_renders=concurrent_renders,
            acquire_timeout=acquire_timeout,
            timeout=timeout,
            slots=slots,
        )
        self._resolution = RenderResolution(
            reviews=reviews,
            content=content,
            tables=tables,
            geo=geo,
            geo_tiles=geo_tiles,
            source_views=source_views,
            thumbnails=thumbnails,
            artifact_regions=artifact_regions,
            underlay_limits=underlay_limits,
        )
        self._canvas = RenderCanvas(
            resolution=self._resolution,
            budget=self._budget,
        )
        self._view = RenderView(
            resolution=self._resolution,
            budget=self._budget,
            underlay_timeout=underlay_limits.view_timeout_seconds,
        )
        self._pane = RenderPane(
            resolution=self._resolution,
            budget=self._budget,
        )

    async def render_canvas(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        document: CanvasDocument,
        width: int,
        height: int,
        graph_id: str | None = None,
        node_ids: Sequence[str] | None = None,
    ) -> HeadlessRender:
        return await self._canvas.render(
            access=access,
            project_id=project_id,
            document=document,
            width=width,
            height=height,
            graph_id=graph_id,
            node_ids=node_ids,
        )

    async def render_view(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        document: CanvasDocument,
        view: ProjectView,
        width: int,
        height: int,
        inspection: ViewInspection | None = None,
        instance_results: InstanceResultReader | None = None,
    ) -> HeadlessRender:
        return await self._view.render(
            access=access,
            project_id=project_id,
            document=document,
            view=view,
            width=width,
            height=height,
            inspection=inspection,
            instance_results=instance_results,
        )

    async def render_pane(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        document: CanvasDocument,
        view: ProjectView,
        pane: GraphPresentationViewPane,
        width: int,
        height: int,
        inspection: ViewInspection | None = None,
        instance_results: InstanceResultReader | None = None,
        label_features: Literal["none", "index", "id"] = "none",
    ) -> HeadlessRender:
        return await self._pane.render(
            access=access,
            project_id=project_id,
            document=document,
            view=view,
            pane=pane,
            width=width,
            height=height,
            inspection=inspection,
            instance_results=instance_results,
            label_features=label_features,
        )
