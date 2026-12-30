"""Pane source and session-state orchestration."""

from collections.abc import Mapping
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

from grafy_api.features.renders.draw import panes as draw
from grafy_api.features.renders.draw.composition import pane_body_size
from grafy_api.features.renders.models import RenderRect, MAX_TABLE_ROWS_DRAWN
from grafy_api.features.renders.resolution.common import (
    InstanceResultReader,
    ReviewPages,
    ResolvedPane,
    get_session_pane,
)
from grafy_api.features.renders.resolution.content import (
    ContentResolution,
    content_kind_of,
    selected_rows,
)
from grafy_api.features.renders.resolution.geo import GeoResolution


class PaneResolution:
    """Resolve one pane through composed content and geo resolvers."""

    def __init__(
        self,
        *,
        content: ContentResolution,
        geo: GeoResolution,
        reviews: ReviewPages | None = None,
    ) -> None:
        self._content = content
        self._geo = geo
        self._reviews = reviews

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
        source = pane.source
        session_pane = get_session_pane(inspection, pane.id)
        selection = session_pane.selection if session_pane is not None else None
        filters = (pane.filters or ()) + (
            session_pane.filters if session_pane is not None else ()
        )
        viewport = session_pane.viewport if session_pane is not None else None
        candidates = session_pane.candidates if session_pane is not None else None
        selected_count = len(selection.items) if selection is not None else 0
        filter_count = len(filters)
        candidate_count = len(candidates.rows) if candidates is not None else 0

        if source.kind == "live-tool":
            tool_name = (
                source.node_id
                if source.node_id is not None
                else (source.graph_id or "tool")
            )
            body = draw.LiveToolPaneSpec(
                tool_title=f"Live tool · {tool_name}",
                status=None if candidates is None else candidates.status,
                candidates=tuple(
                    draw.CandidateSpec(
                        label=row.label, lon=row.lon, lat=row.lat, score=row.score
                    )
                    for row in (candidates.rows if candidates is not None else ())
                ),
                error=None if candidates is None else candidates.error,
            )
            return ResolvedPane(
                title=f"Live tool · {tool_name}",
                source_kind=source.kind,
                content_kind="live-tool",
                body=body,
                selected_count=selected_count,
                filter_count=filter_count,
                candidate_count=candidate_count,
                truncated=False,
                summary=f"{candidate_count} candidates"
                if candidates is not None
                else "idle",
            )

        if card_artifacts is None:
            card_artifacts = await self._content.card_artifacts_for_panes(
                access, document, (pane,)
            )
        artifact, title = await self._content.pane_artifact_and_title(
            access,
            project_id=project_id,
            document=document,
            pane=pane,
            instance_results=instance_results,
            card_artifacts=card_artifacts,
        )
        content_kind = content_kind_of(artifact)
        if artifact is None and source.kind in {
            "node",
            "flow",
            "decision-queue",
            "review-slot",
        }:
            content_kind = source.kind

        queue = None
        if (
            source.kind == "decision-queue"
            and pane.mode != "candidates"
            and self._reviews
        ):
            try:
                queue = await self._reviews.page(
                    workspace_id=access.workspace_id,
                    project_id=project_id,
                    canvas=document,
                    node_id=source.node_id,
                    runs=instance_results,
                    filters=filters,
                    focus=min(selected_rows(selection), default=None),
                    limit=MAX_TABLE_ROWS_DRAWN,
                )
            except Exception:
                # A missing input or invalid review must not break sibling panes.
                queue = None
        if queue is not None:
            content_kind = "table"
            body, truncated, summary = self._content.table_spec(
                queue,
                selection=selection,
                filters=filters,
                visible_columns=pane.visible_columns,
            )
        elif content_kind == "table" and artifact is not None:
            body, truncated, summary = await self._content.table_body(
                artifact,
                selection=selection,
                filters=filters,
                visible_columns=pane.visible_columns,
            )
        elif content_kind == "map" and artifact is not None:
            body, truncated, summary = await self._geo.resolve_body(
                access,
                artifact,
                view=view,
                pane=pane,
                inspection=inspection,
                session_pane=session_pane,
                body_size=pane_body_size(rect),
                underlay_deadline=underlay_deadline,
                label_features=label_features,
            )
        elif content_kind in {"image", "tiff", "pdf"} and artifact is not None:
            body, truncated, summary = await self._content.image_body(
                access, artifact, viewport=viewport, selection=selection
            )
        elif content_kind == "tiff_text" and artifact is not None:
            body, truncated, summary = await self._content.tiff_text_body(
                access,
                artifact,
                viewport=viewport,
                selection=selection,
                body_size=pane_body_size(rect),
            )
        else:
            body, truncated, summary = self._content.fallback_body(
                source, document, artifact, content_kind
            )
        return ResolvedPane(
            title=title,
            source_kind=source.kind,
            content_kind=content_kind,
            body=body,
            selected_count=selected_count,
            filter_count=filter_count,
            candidate_count=candidate_count,
            truncated=truncated,
            summary=summary,
        )


__all__ = ["PaneResolution"]
