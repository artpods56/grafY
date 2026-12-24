"""Saved View composite render workflow."""

import asyncio
from uuid import UUID

from grafy_core.domain.graph_documents import GraphDocument, GraphPresentationView
from grafy_core.domain.identity import WorkspaceAccess

from grafy_api.features.view_sessions.contracts import ViewInspection

from grafy_api.features.renders import layout
from grafy_api.features.renders.budget import RenderBudget, RenderSlot
from grafy_api.features.renders.draw.composition import (
    VIEW_BAR_HEIGHT,
    PaneFrame,
    ViewCompositeSpec,
    draw_view,
)
from grafy_api.features.renders.draw.geo import GeoPaneSpec
from grafy_api.features.renders.draw.panes import TablePaneSpec
from grafy_api.features.renders.draw.primitives import encode_png
from grafy_api.features.renders.models import (
    HeadlessRender,
    RenderedPaneSummary,
    RenderRect,
    ViewRenderMeta,
)
from grafy_api.features.renders.resolution.common import InstanceResultReader
from grafy_api.features.renders.resolution.service import RenderResolution


class RenderView:
    """Resolve the document and draw a PNG under the shared render budget."""

    def __init__(
        self,
        *,
        resolution: RenderResolution,
        budget: RenderBudget,
        underlay_timeout: float,
    ) -> None:
        self._resolution = resolution
        self._budget = budget
        self._underlay_timeout = underlay_timeout

    async def render(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        graph_id: str,
        document: GraphDocument,
        view: GraphPresentationView,
        width: int,
        height: int,
        inspection: ViewInspection | None = None,
        instance_results: InstanceResultReader | None = None,
    ) -> HeadlessRender:
        self._budget.check_pixels(width, height)

        async def work(slot: RenderSlot) -> HeadlessRender:
            # Panes resolve one after another, so several maps over a hanging
            # server must share one deadline to leave time for the drawing.
            underlay_deadline = (
                asyncio.get_running_loop().time() + self._underlay_timeout
            )
            area = RenderRect(
                x=0,
                y=VIEW_BAR_HEIGHT,
                width=width,
                height=height - VIEW_BAR_HEIGHT,
            )
            rects = layout.layout_split_tree(view.root, area)
            visible_panes = [pane for pane in view.panes if pane.id in rects]
            card_artifacts = await self._resolution.card_artifacts_for_panes(
                access, document, visible_panes
            )
            frames: list[PaneFrame] = []
            summaries: list[RenderedPaneSummary] = []
            for pane in visible_panes:
                rect = rects[pane.id]
                resolved = await self._resolution.resolve_pane(
                    access,
                    project_id=project_id,
                    graph_id=graph_id,
                    document=document,
                    view=view,
                    pane=pane,
                    rect=rect,
                    inspection=inspection,
                    instance_results=instance_results,
                    card_artifacts=card_artifacts,
                    underlay_deadline=underlay_deadline,
                )
                active = (
                    inspection is not None
                    and inspection.state.active_pane_id == pane.id
                )
                frames.append(
                    PaneFrame(
                        pane_id=pane.id,
                        title=resolved.title,
                        content_kind=resolved.content_kind,
                        active=active,
                        rect=rect,
                        body=resolved.body,
                    )
                )
                summaries.append(
                    RenderedPaneSummary(
                        pane_id=pane.id,
                        title=resolved.title,
                        source_kind=resolved.source_kind,
                        content_kind=resolved.content_kind,
                        rect=rect,
                        active=active,
                        selected_count=resolved.selected_count,
                        filter_count=resolved.filter_count,
                        candidate_count=resolved.candidate_count,
                        summary=resolved.summary,
                    )
                )
            spec = ViewCompositeSpec(
                view_title=view.title,
                session_revision=None
                if inspection is None
                else inspection.state.revision,
                width=width,
                height=height,
                area=area,
                root=view.root,
                frames=tuple(frames),
            )
            png = await slot.draw(_draw_view_png, spec)
            meta = ViewRenderMeta(
                project_id=project_id,
                graph_id=graph_id,
                view_id=view.id,
                view_title=view.title,
                width=width,
                height=height,
                session_id=None if inspection is None else inspection.state.session_id,
                session_revision=None
                if inspection is None
                else inspection.state.revision,
                active_pane_id=None
                if inspection is None
                else inspection.state.active_pane_id,
                panes=tuple(summaries),
                truncated=any(
                    isinstance(frame.body, (GeoPaneSpec, TablePaneSpec))
                    and frame.body.truncated
                    for frame in frames
                ),
            )
            return HeadlessRender(png=png, meta=meta)

        return await self._budget.guarded(work)


def _draw_view_png(spec: ViewCompositeSpec) -> bytes:
    return encode_png(draw_view(spec))


__all__ = ["RenderView"]
