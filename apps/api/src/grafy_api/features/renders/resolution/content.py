"""Artifact identity, content kinds, and table/image/fallback content resolution."""

import json
from collections.abc import Collection, Mapping, Sequence
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSource,
)
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.instances import InstanceKey
from grafy_core.raster.transforms import VirtualRaster, is_virtual_raster_artifact

from grafy_api.features.artifacts.contracts import ArtifactValueFilter
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.source.contracts import (
    MAX_OUTPUT_EDGE,
    MAX_REGION_PIXELS,
    SourceInfoResponse,
    SourceRegionResponse,
)
from grafy_api.features.artifacts.tables.contracts import TableQueryPage
from grafy_api.features.artifacts.thumbnails.contracts import THUMBNAIL_EDGES
from grafy_api.features.view_sessions.contracts import (
    ViewSessionImageViewport,
    ViewSessionMapViewport,
    ViewSessionSelection,
)

from grafy_api.features.renders.contracts import (
    ArtifactContentService,
    ArtifactSourceViewService,
    ArtifactTableService,
    ArtifactThumbnailService,
)
from grafy_api.features.renders.draw import panes as draw
from grafy_api.features.renders.models import MAX_TABLE_ROWS_DRAWN
from grafy_api.features.renders.resolution.common import InstanceResultReader, first_ref

_GEO_ARTIFACT_TYPES = frozenset(
    {"geo.feature_collection", "geo.map_layer", "geo.map_document"}
)
_TABLE_ARTIFACT_TYPE = "table.data"


def content_kind_of(artifact: ArtifactObject | None) -> str:
    """The pane content kind a resolved artifact drives."""
    if artifact is None:
        return "missing"
    if artifact.artifact_type == _TABLE_ARTIFACT_TYPE:
        return "table"
    if artifact.artifact_type in _GEO_ARTIFACT_TYPES:
        return "map"
    if is_virtual_raster_artifact(artifact):
        return "tiff"
    media = artifact.content_type.partition(";")[0].strip().lower()
    if media == "image/tiff":
        return "tiff"
    if media.startswith("image/"):
        return "image"
    if media == "application/pdf":
        return "pdf"
    if media == "application/json":
        return "json"
    if media.startswith("text/"):
        return "text"
    return "file"


def _format_filter(item: ArtifactValueFilter) -> str:
    value = item.value
    if isinstance(value, list):
        shown = ", ".join(str(part) for part in value)
    else:
        shown = str(value)
    return f"{item.column} {item.op} {shown}"


class ContentResolution:
    """Resolve artifact content shared by canvas and pane resolution."""

    def __init__(
        self,
        *,
        content: ArtifactContentService,
        tables: ArtifactTableService,
        source_views: ArtifactSourceViewService,
        thumbnails: ArtifactThumbnailService,
    ) -> None:
        self._content = content
        self._tables = tables
        self._source_views = source_views
        self._thumbnails = thumbnails

    async def get_many(
        self,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]:
        unique_ids = tuple(dict.fromkeys(artifact_ids))
        if not unique_ids:
            return {}
        return await self._content.get_many(workspace_id, unique_ids)

    async def card_artifacts_for_panes(
        self,
        access: WorkspaceAccess,
        document: GraphDocument,
        panes: Sequence[GraphPresentationViewPane],
    ) -> dict[UUID, ArtifactObject]:
        """Fetch every referenced card artifact once, preserving missing ids."""
        artifact_ids: list[UUID] = []
        for pane in panes:
            source = pane.source
            if source.kind != "card":
                continue
            viewer = next(
                (
                    item
                    for item in document.presentation.viewers
                    if item.id == source.card_id
                ),
                None,
            )
            ref = first_ref(viewer.artifact_ref) if viewer is not None else None
            if ref is not None:
                artifact_ids.append(ref.artifact_id)
        return await self.get_many(access.workspace_id, artifact_ids)

    async def thumbnail(
        self, workspace_id: UUID, artifact: ArtifactObject
    ) -> bytes | None:
        media = artifact.content_type.partition(";")[0].strip().lower()
        if not (
            is_virtual_raster_artifact(artifact)
            or media.startswith("image/")
            or media == "application/pdf"
        ):
            return None
        edge = next(
            (value for value in THUMBNAIL_EDGES if value >= 256), THUMBNAIL_EDGES[-1]
        )
        try:
            read: ImageRead = await self._thumbnails.thumbnail(
                workspace_id, artifact, edge=edge, page=0, if_none_match=None
            )
            return read.body
        except Exception:
            return None

    async def pane_artifact_and_title(
        self,
        access: WorkspaceAccess,
        *,
        project_id: UUID,
        graph_id: str,
        document: GraphDocument,
        pane: GraphPresentationViewPane,
        instance_results: InstanceResultReader | None,
        card_artifacts: Mapping[UUID, ArtifactObject],
    ) -> tuple[ArtifactObject | None, str]:
        source = pane.source
        if source.kind == "card":
            viewer = next(
                (
                    item
                    for item in document.presentation.viewers
                    if item.id == source.card_id
                ),
                None,
            )
            ref = first_ref(viewer.artifact_ref) if viewer is not None else None
            artifact = card_artifacts.get(ref.artifact_id) if ref is not None else None
            title = (
                viewer.title
                if viewer is not None and viewer.title
                else (
                    artifact.artifact_type if artifact is not None else source.card_id
                )
            )
            return artifact, title
        if source.kind == "output":
            title = f"{source.node_id} · {source.port}"
            if instance_results is None:
                return None, title
            key = InstanceKey(
                project_id=str(project_id),
                graph_id=graph_id,
                call_path=(),
                node_id=source.node_id,
            )
            try:
                _, result = await instance_results.instance_result(
                    workspace_id=access.workspace_id,
                    project_id=project_id,
                    key=key,
                )
            except Exception:
                return None, title
            ref = (
                first_ref(result.outputs.get(source.port))
                if result is not None
                else None
            )
            if ref is None:
                return None, title
            return await self._content.get(access.workspace_id, ref.artifact_id), title
        if source.kind == "node":
            return None, source.node_id
        if source.kind == "decision-queue":
            return None, f"decisions · {source.node_id}"
        if source.kind == "review-slot":
            return None, f"review {source.role}"
        return None, "data flow"

    async def table_body(
        self,
        artifact: ArtifactObject,
        *,
        selection: ViewSessionSelection | None,
        filters: Sequence[ArtifactValueFilter],
        visible_columns: Sequence[str] | None,
    ) -> tuple[draw.PaneBody, bool, str]:
        row_indices = sorted(
            {
                item.index
                for item in (selection.items if selection is not None else ())
                if item.kind == "row" and item.index is not None
            }
        )
        focus_index = row_indices[0] if row_indices else None
        try:
            page: TableQueryPage = await self._tables.load_table_query_page(
                artifact,
                filter_groups=[],
                highlight_groups=[],
                value_filters=list(filters) or None,
                focus_row_index=focus_index,
                filter_row_indices=None,
                highlight_row_indices=row_indices or None,
                offset=0,
                limit=MAX_TABLE_ROWS_DRAWN,
            )
        except Exception as exc:
            return (
                draw.FallbackPaneSpec(
                    title="table",
                    lines=(f"artifact {artifact.id}", str(exc)[:160]),
                    notice="Table could not be read",
                ),
                False,
                "unavailable",
            )
        columns = page.page.columns
        visible = columns
        if visible_columns:
            by_id = {column.id: column for column in columns}
            seen: set[str] = set()
            filtered = [
                by_id[key]
                for key in visible_columns
                if key in by_id and key not in seen and not seen.add(key)
            ]
            # Every saved id stale: fall back to all columns, matching the
            # frontend column-placement default.
            visible = filtered or list(columns)
        spec = draw.TablePaneSpec(
            column_titles=tuple(column.title or column.id for column in visible),
            cells=tuple(
                draw.TableCellSpec(
                    row_index=row_index,
                    values=tuple(
                        draw.format_table_value(row.get(column.id))
                        for column in visible
                    ),
                )
                for row_index, row in zip(page.row_indices, page.page.rows, strict=True)
            ),
            total_rows=page.page.total_rows,
            selected_indices=frozenset(row_indices),
            focus_index=focus_index,
            filter_badges=tuple(_format_filter(item) for item in filters),
            truncated=page.page.total_rows > len(page.page.rows),
        )
        summary = f"{page.page.total_rows} rows"
        return spec, spec.truncated, summary

    async def image_body(
        self,
        access: WorkspaceAccess,
        artifact: ArtifactObject,
        *,
        viewport: ViewSessionImageViewport | ViewSessionMapViewport | None,
        selection: ViewSessionSelection | None,
    ) -> tuple[draw.PaneBody, bool, str]:
        image_viewport = (
            viewport if isinstance(viewport, ViewSessionImageViewport) else None
        )
        page = image_viewport.page if image_viewport is not None else 0
        try:
            if (
                is_virtual_raster_artifact(artifact)
                and (artifact.inline_payload or {}).get("window") is not None
            ):
                value = VirtualRaster.model_validate(artifact.inline_payload)
                assert value.window is not None
                image = await self._thumbnails.thumbnail(
                    access.workspace_id,
                    artifact,
                    edge=THUMBNAIL_EDGES[-1],
                    page=0,
                    if_none_match=None,
                )
                source = await self._source_views.info(
                    access, value.source.artifact_id, page=value.window.page
                )
                area = value.window
                summary = f"window {area.col},{area.row} {area.width}×{area.height}"
                return (
                    draw.ImagePaneSpec(
                        png=image.body,
                        source_width=source.width,
                        source_height=source.height,
                        page=source.page,
                        page_count=source.page_count,
                        region_labels=(),
                        summary=summary,
                    ),
                    False,
                    summary,
                )
            info: SourceInfoResponse = await self._source_views.info(
                access, artifact, page=page
            )
        except Exception as exc:
            return (
                draw.FallbackPaneSpec(
                    title="image",
                    lines=(f"artifact {artifact.id}", str(exc)[:160]),
                    notice="Source could not be read",
                ),
                False,
                "unavailable",
            )
        region_labels = tuple(
            item.label
            or (
                f"region {item.index}"
                if item.index is not None
                else (item.id or "region")
            )
            for item in (selection.items if selection is not None else ())
            if item.kind == "region"
        )
        png: bytes | None = None
        summary = "overview"
        if image_viewport is not None:
            rx = round(image_viewport.x * info.width)
            ry = round(image_viewport.y * info.height)
            rw = max(1, round(image_viewport.width * info.width))
            rh = max(1, round(image_viewport.height * info.height))
            rw = min(rw, info.width - rx)
            rh = min(rh, info.height - ry)
            if rw > 0 and rh > 0 and rw * rh <= MAX_REGION_PIXELS:
                try:
                    view = await self._source_views.region(
                        access,
                        artifact,
                        page=page,
                        region=SourceRegionResponse(x=rx, y=ry, width=rw, height=rh),
                        max_edge=MAX_OUTPUT_EDGE,
                    )
                    png = view.png
                    summary = f"region {rx},{ry} {rw}×{rh}"
                except Exception:
                    png = None
            if png is None:
                # The region exceeds the decode cap: show the bounded overview
                # instead. A whole TIFF is never decoded here.
                try:
                    overview = await self._source_views.overview(
                        access, artifact, page=page, max_edge=MAX_OUTPUT_EDGE
                    )
                    png = overview.png
                    summary = "region too large; overview shown"
                except Exception:
                    png = None
        if png is None:
            try:
                overview = await self._source_views.overview(
                    access, artifact, page=page, max_edge=MAX_OUTPUT_EDGE
                )
                png = overview.png
                summary = "overview"
            except Exception:
                png = None
        spec = draw.ImagePaneSpec(
            png=png,
            source_width=info.width,
            source_height=info.height,
            page=info.page,
            page_count=info.page_count,
            region_labels=region_labels,
            summary=summary,
        )
        return spec, False, summary

    def fallback_body(
        self,
        source: GraphPresentationViewPaneSource,
        document: GraphDocument,
        artifact: ArtifactObject | None,
        content_kind: str,
    ) -> tuple[draw.PaneBody, bool, str]:
        lines: list[str] = []
        notice = ""
        if source.kind == "node":
            node = next((n for n in document.nodes if n.id == source.node_id), None)
            lines.append(f"node {source.node_id}")
            if node is not None:
                lines.append(f"{node.operator_id}@{node.operator_version}")
                config = node.config_dict()
                if config:
                    lines.append(
                        json.dumps(config, ensure_ascii=False, default=str)[:200]
                    )
            notice = "Node detail; run it to produce output"
        elif source.kind == "flow":
            lines.append("The data flow of this graph")
            notice = "Flow overview"
        elif source.kind == "decision-queue":
            lines.append(f"decision queue of {source.node_id}")
            notice = "No pending decisions"
        elif source.kind == "review-slot":
            lines.append(f"review slot ({source.role})")
            notice = "Nothing to review"
        elif artifact is not None:
            lines.append(artifact.artifact_type)
            lines.append(artifact.content_type)
            if artifact.inline_payload is not None:
                lines.append(
                    json.dumps(
                        artifact.inline_payload, ensure_ascii=False, default=str
                    )[:300]
                )
            notice = "No dedicated renderer for this content"
        else:
            lines.append(f"source: {source.kind}")
            notice = "No output yet"
        title = content_kind
        return (
            draw.FallbackPaneSpec(title=title, lines=tuple(lines), notice=notice),
            False,
            content_kind,
        )


__all__ = ["ContentResolution", "content_kind_of"]
