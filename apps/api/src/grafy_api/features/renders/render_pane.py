"""Single-pane render workflow."""

from typing import Literal
from uuid import UUID

from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPresentationView,
    GraphPresentationViewPane,
)
from grafy_core.domain.identity import WorkspaceAccess

from grafy_api.features.view_sessions.contracts import ViewInspection

from grafy_api.features.renders.budget import RenderBudget, RenderSlot
from grafy_api.features.renders.draw.composition import PaneFrame, draw_pane
from grafy_api.features.renders.draw.primitives import encode_png
from grafy_api.features.renders.models import HeadlessRender, PaneRenderMeta, RenderRect
from grafy_api.features.renders.resolution.common import InstanceResultReader
from grafy_api.features.renders.resolution.service import RenderResolution


class RenderPane:
    """Resolve the document and draw a PNG under the shared render budget."""

    def __init__(
        self,
        *,
        resolution: RenderResolution,
        budget: RenderBudget,
    ) -> None:
        self._resolution = resolution
        self._budget = budget

    async def render(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        graph_id: str,
        document: GraphDocument,
        view: GraphPresentationView,
        pane: GraphPresentationViewPane,
        width: int,
        height: int,
        inspection: ViewInspection | None = None,
        instance_results: InstanceResultReader | None = None,
        label_features: Literal["none", "index", "id"] = "none",
    ) -> HeadlessRender:
        self._budget.check_pixels(width, height)

        async def work(slot: RenderSlot) -> HeadlessRender:
            rect = RenderRect(x=0, y=0, width=width, height=height)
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
                label_features=label_features,
            )
            frame = PaneFrame(
                pane_id=pane.id,
                title=resolved.title,
                content_kind=resolved.content_kind,
                active=True,
                rect=rect,
                body=resolved.body,
            )
            png = await slot.draw(_draw_pane_png, frame)
            meta = PaneRenderMeta(
                project_id=project_id,
                graph_id=graph_id,
                view_id=view.id,
                view_title=view.title,
                pane_id=pane.id,
                title=resolved.title,
                source_kind=resolved.source_kind,
                content_kind=resolved.content_kind,
                width=width,
                height=height,
                session_id=None if inspection is None else inspection.state.session_id,
                session_revision=None
                if inspection is None
                else inspection.state.revision,
                selected_count=resolved.selected_count,
                filter_count=resolved.filter_count,
                candidate_count=resolved.candidate_count,
                truncated=resolved.truncated,
                summary=resolved.summary,
            )
            return HeadlessRender(png=png, meta=meta)

        return await self._budget.guarded(work)


def _draw_pane_png(frame: PaneFrame) -> bytes:
    return encode_png(draw_pane(frame))


__all__ = ["RenderPane"]
