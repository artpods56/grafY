"""Orchestration of headless renders: resolve, guard, draw off the event loop.

The service owns the strict resource limits of issue #503: every render runs
under a process-wide semaphore of ``MAX_CONCURRENT_RENDERS`` slots (acquired
with a short wait, else a busy 503) and ``asyncio.wait_for`` with
``RENDER_TIMEOUT_SECONDS`` (else a 504), while the CPU-bound Pillow work runs
through ``asyncio.to_thread`` so the loop stays responsive.

Artifact resolution follows the Workbench: a ``card`` pane reads the viewer's
saved artifact reference; an ``output`` pane reads the latest instance result
for ``(node_id, port)`` through the run service's instance persistence. A
``live-tool`` pane only ever draws what the session already holds — rendering
never invokes a live tool.

The renders package imports no FastAPI and no ``v1.routes``; the route layer
translates :class:`RenderError` into HTTP answers.
"""

import asyncio
import json
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from typing import Protocol, TypeVar, cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPresentationView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSource,
)
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import StoredResult
from grafy_core.raster_transforms import is_virtual_raster_artifact

from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.images.service import ImageRead
from grafy_api.features.artifacts.contracts import ArtifactValueFilter
from grafy_api.features.artifacts.geo.contracts import (
    GeoJsonRenderSourceResponse,
    GeoRenderResponse,
)
from grafy_api.features.artifacts.source.contracts import (
    SourceInfoResponse,
    SourceRegionResponse,
)
from grafy_api.features.artifacts.source.service import (
    MAX_OUTPUT_EDGE,
    MAX_REGION_PIXELS,
    ArtifactSourceViewService,
    SourceView,
)
from grafy_api.features.artifacts.tables.service import (
    ArtifactTableService,
    TableQueryPage,
)
from grafy_api.features.artifacts.thumbnails.service import (
    ArtifactThumbnailService,
    THUMBNAIL_EDGES,
)
from grafy_api.features.view_sessions.contracts import (
    ViewInspection,
    ViewSessionImageViewport,
    ViewSessionMapViewport,
    ViewSessionPane,
    ViewSessionSelection,
)
from grafy_api.renders import draw, layout
from grafy_api.renders.models import (
    MAX_CONCURRENT_RENDERS,
    MAX_FOCUS_NODE_IDS,
    MAX_GEO_FEATURES_DRAWN,
    MAX_RENDER_PIXELS,
    MAX_TABLE_ROWS_DRAWN,
    RENDER_TIMEOUT_SECONDS,
    RETRY_AFTER_SECONDS,
    CanvasRenderMeta,
    HeadlessRender,
    PaneRenderMeta,
    RenderError,
    RenderRect,
    RenderedPaneSummary,
    ViewRenderMeta,
    WorldBoundsResponse,
)
from grafy_api.runs.ports import InstanceStateSnapshot

T = TypeVar("T")

#: How long a render waits for a free slot before answering busy (503).
ACQUIRE_TIMEOUT_SECONDS = 0.5

_GEO_ARTIFACT_TYPES = frozenset(
    {"geo.feature_collection", "geo.map_layer", "geo.map_document"}
)
_TABLE_ARTIFACT_TYPE = "table.data"


class _InstanceResultReader(Protocol):
    """The one Run-service call a render needs: an instance's latest result."""

    async def instance_result(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]: ...


def _first_ref(value: ArtifactOutputValue | None) -> ArtifactRef | None:
    if value is None:
        return None
    if isinstance(value, ArtifactRef):
        return value
    # ArtifactRefSequence
    return value.item_refs[0] if value.item_refs else None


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


def _coord(value: object) -> tuple[float, float] | None:
    if not isinstance(value, list):
        return None
    items = cast(list[object], value)
    if (
        len(items) >= 2
        and isinstance(items[0], (int, float))
        and not isinstance(items[0], bool)
        and isinstance(items[1], (int, float))
        and not isinstance(items[1], bool)
    ):
        return float(items[0]), float(items[1])
    return None


def _coord_list(value: object) -> list[tuple[float, float]]:
    if not isinstance(value, list):
        return []
    items = cast(list[object], value)
    return [pair for item in items if (pair := _coord(item)) is not None]


def _geometry_features(index: int, geometry: object) -> list[draw.GeoFeatureSpec]:
    """One GeoJSON geometry as draw specs; multi-geometries fan out per part."""
    if not isinstance(geometry, dict):
        return [draw.GeoFeatureSpec(index=index, kind="other", points=(), rings=())]
    typed = cast(dict[str, object], geometry)
    gtype = typed.get("type")
    coords = typed.get("coordinates")
    if gtype == "Point":
        pair = _coord(coords)
        return [draw.GeoFeatureSpec(index, "point", (pair,) if pair else (), ())]
    if gtype == "MultiPoint":
        points = _coord_list(coords)
        return [draw.GeoFeatureSpec(index, "point", (pair,), ()) for pair in points]
    if gtype == "LineString":
        return [draw.GeoFeatureSpec(index, "line", tuple(_coord_list(coords)), ())]
    if gtype == "MultiLineString" and isinstance(coords, list):
        parts = cast(list[object], coords)
        return [
            draw.GeoFeatureSpec(index, "line", tuple(_coord_list(part)), ())
            for part in parts
        ]
    if gtype == "Polygon" and isinstance(coords, list):
        rings = tuple(tuple(_coord_list(ring)) for ring in cast(list[object], coords))
        return [draw.GeoFeatureSpec(index, "polygon", (), rings)]
    if gtype == "MultiPolygon" and isinstance(coords, list):
        specs: list[draw.GeoFeatureSpec] = []
        for polygon in cast(list[object], coords):
            if isinstance(polygon, list):
                rings = tuple(
                    tuple(_coord_list(ring)) for ring in cast(list[object], polygon)
                )
                specs.append(draw.GeoFeatureSpec(index, "polygon", (), rings))
        return specs
    if gtype == "GeometryCollection" and isinstance(typed.get("geometries"), list):
        subs = cast(list[object], typed["geometries"])
        specs = []
        for sub in subs:
            specs.extend(_geometry_features(index, sub))
        return specs
    return [draw.GeoFeatureSpec(index=index, kind="other", points=(), rings=())]


class HeadlessRenderService:
    """Renders canvas, View and pane pictures under strict resource limits."""

    def __init__(
        self,
        *,
        content: ArtifactContentService,
        tables: ArtifactTableService,
        geo: ArtifactGeoService,
        geo_tiles: ArtifactGeoTileService,
        source_views: ArtifactSourceViewService,
        thumbnails: ArtifactThumbnailService,
        concurrent_renders: int = MAX_CONCURRENT_RENDERS,
        acquire_timeout: float = ACQUIRE_TIMEOUT_SECONDS,
        timeout: float = RENDER_TIMEOUT_SECONDS,
        slots: asyncio.Semaphore | None = None,
    ) -> None:
        self._content = content
        self._tables = tables
        self._geo = geo
        self._geo_tiles = geo_tiles
        self._source_views = source_views
        self._thumbnails = thumbnails
        self._slots = (
            slots if slots is not None else asyncio.Semaphore(concurrent_renders)
        )
        self._acquire_timeout = acquire_timeout
        self._timeout = timeout

    async def _guarded(self, work: Callable[[], Awaitable[T]]) -> T:
        """One render slot plus the render deadline around ``work``."""
        try:
            await asyncio.wait_for(self._slots.acquire(), timeout=self._acquire_timeout)
        except TimeoutError as exc:
            raise RenderError(
                503, "Render busy; retry later", retry_after=RETRY_AFTER_SECONDS
            ) from exc
        try:
            return await asyncio.wait_for(work(), timeout=self._timeout)
        except TimeoutError as exc:
            raise RenderError(504, "Render timed out") from exc
        finally:
            self._slots.release()

    @staticmethod
    def _check_pixels(width: int, height: int) -> None:
        if width * height > MAX_RENDER_PIXELS:
            raise RenderError(413, "Render pixel budget exceeded")

    # --- canvas ---------------------------------------------------------------

    async def render_canvas(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        graph_id: str,
        document: GraphDocument,
        width: int,
        height: int,
        node_ids: Sequence[str] | None = None,
    ) -> HeadlessRender:
        self._check_pixels(width, height)
        if node_ids is not None and len(node_ids) > MAX_FOCUS_NODE_IDS:
            raise RenderError(
                422, f"At most {MAX_FOCUS_NODE_IDS} node ids may be focused"
            )

        async def work() -> HeadlessRender:
            focus = None if node_ids is None else list(dict.fromkeys(node_ids))
            if focus is not None:
                known = {node.id for node in document.nodes}
                unknown = [node_id for node_id in focus if node_id not in known]
                if unknown:
                    raise RenderError(
                        404, f"No node {unknown[0]!r} in graph {graph_id!r}"
                    )
            world_bounds = layout.canvas_world_bounds(document, focus)
            spec = await self._canvas_spec(
                access, document, focus=focus, world_bounds=world_bounds
            )
            png = await asyncio.to_thread(_draw_canvas_png, spec, width, height)
            meta = CanvasRenderMeta(
                project_id=project_id,
                graph_id=graph_id,
                width=width,
                height=height,
                world_bounds=world_bounds,
                node_count=len(spec.nodes),
                card_count=len(spec.cards),
                edge_count=len(spec.edges),
                annotation_count=len(spec.annotations),
                visible_node_ids=tuple(node.id for node in spec.nodes),
                visible_card_ids=tuple(card.id for card in spec.cards),
            )
            return HeadlessRender(png=png, meta=meta)

        return await self._guarded(work)

    async def _canvas_spec(
        self,
        access: WorkspaceAccess,
        document: GraphDocument,
        *,
        focus: Sequence[str] | None,
        world_bounds: WorldBoundsResponse,
    ) -> draw.CanvasSpec:
        focus_set = None if focus is None else set(focus)
        nodes: list[draw.CanvasNodeSpec] = []
        for node in document.nodes:
            if focus_set is not None and node.id not in focus_set:
                continue
            rect = layout.node_world_rect(node)
            output_ports = tuple(
                dict.fromkeys(
                    edge.from_port
                    for edge in document.edges
                    if edge.from_node == node.id
                )
            )
            nodes.append(
                draw.CanvasNodeSpec(
                    id=node.id,
                    operator_id=node.operator_id,
                    operator_version=node.operator_version,
                    x=rect[0],
                    y=rect[1],
                    width=rect[2] - rect[0],
                    height=rect[3] - rect[1],
                    input_ports=tuple(
                        dict.fromkeys(plug.port for plug in node.input_plugs)
                    ),
                    output_ports=output_ports,
                    focused=focus_set is not None,
                )
            )
        visible_cards = {
            viewer.id
            for viewer in document.presentation.viewers
            if focus_set is None
            or any(
                link.source_node_id in focus_set and link.target_viewer_id == viewer.id
                for link in document.presentation.links
            )
        }
        cards: list[draw.CanvasCardSpec] = []
        for viewer in document.presentation.viewers:
            if viewer.id not in visible_cards:
                continue
            rect = layout.card_world_rect(viewer)
            artifact_type: str | None = None
            thumbnail: bytes | None = None
            ref = _first_ref(viewer.artifact_ref)
            if ref is not None:
                artifact = await self._content.get(access.workspace_id, ref.artifact_id)
                if artifact is not None:
                    artifact_type = artifact.artifact_type
                    thumbnail = await self._thumbnail(access.workspace_id, artifact)
            cards.append(
                draw.CanvasCardSpec(
                    id=viewer.id,
                    title=viewer.title or viewer.id,
                    artifact_type=artifact_type,
                    x=rect[0],
                    y=rect[1],
                    width=rect[2] - rect[0],
                    height=rect[3] - rect[1],
                    thumbnail=thumbnail,
                )
            )
        edges = [
            draw.CanvasEdgeSpec(
                from_node=edge.from_node,
                from_port=edge.from_port,
                to_node=edge.to_node,
                to_port=edge.to_port,
                enabled=edge.enabled,
            )
            for edge in document.edges
            if focus_set is None
            or (edge.from_node in focus_set and edge.to_node in focus_set)
        ]
        links = [
            draw.CanvasLinkSpec(
                source_node_id=link.source_node_id,
                target_viewer_id=link.target_viewer_id,
            )
            for link in document.presentation.links
            if focus_set is None
            or (
                link.source_node_id in focus_set
                and link.target_viewer_id in visible_cards
            )
        ]
        annotations = (
            []
            if focus_set is not None
            else [
                draw.CanvasAnnotationSpec(
                    id=annotation.id,
                    kind=annotation.kind,
                    title=annotation.title,
                    text=annotation.text,
                    color=annotation.color,
                    x=annotation.position.x,
                    y=annotation.position.y,
                    width=annotation.layout.width,
                    height=annotation.layout.height,
                )
                for annotation in document.presentation.annotations
            ]
        )
        return draw.CanvasSpec(
            world_bounds=world_bounds,
            nodes=tuple(nodes),
            cards=tuple(cards),
            edges=tuple(edges),
            links=tuple(links),
            annotations=tuple(annotations),
        )

    async def _thumbnail(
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
                workspace_id, artifact.id, edge=edge, page=0, if_none_match=None
            )
            return read.body
        except Exception:
            return None

    # --- views and panes --------------------------------------------------------

    async def render_view(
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
        instance_results: _InstanceResultReader | None = None,
    ) -> HeadlessRender:
        self._check_pixels(width, height)

        async def work() -> HeadlessRender:
            area = RenderRect(
                x=0,
                y=draw.VIEW_BAR_HEIGHT,
                width=width,
                height=height - draw.VIEW_BAR_HEIGHT,
            )
            rects = layout.layout_split_tree(view.root, area)
            frames: list[draw.PaneFrame] = []
            summaries: list[RenderedPaneSummary] = []
            for pane in view.panes:
                rect = rects.get(pane.id)
                if rect is None:
                    continue
                resolved = await self._resolve_pane(
                    access,
                    project_id=project_id,
                    graph_id=graph_id,
                    document=document,
                    view=view,
                    pane=pane,
                    inspection=inspection,
                    instance_results=instance_results,
                )
                active = (
                    inspection is not None
                    and inspection.state.active_pane_id == pane.id
                )
                frames.append(
                    draw.PaneFrame(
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
            spec = draw.ViewCompositeSpec(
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
            png = await asyncio.to_thread(_draw_view_png, spec)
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
                    isinstance(frame.body, (draw.GeoPaneSpec, draw.TablePaneSpec))
                    and frame.body.truncated
                    for frame in frames
                ),
            )
            return HeadlessRender(png=png, meta=meta)

        return await self._guarded(work)

    async def render_pane(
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
        instance_results: _InstanceResultReader | None = None,
    ) -> HeadlessRender:
        self._check_pixels(width, height)

        async def work() -> HeadlessRender:
            resolved = await self._resolve_pane(
                access,
                project_id=project_id,
                graph_id=graph_id,
                document=document,
                view=view,
                pane=pane,
                inspection=inspection,
                instance_results=instance_results,
            )
            frame = draw.PaneFrame(
                pane_id=pane.id,
                title=resolved.title,
                content_kind=resolved.content_kind,
                active=True,
                rect=RenderRect(x=0, y=0, width=width, height=height),
                body=resolved.body,
            )
            png = await asyncio.to_thread(_draw_pane_png, frame)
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

        return await self._guarded(work)

    # --- pane resolution ---------------------------------------------------------

    async def _resolve_pane(
        self,
        access: WorkspaceAccess,
        *,
        project_id: UUID,
        graph_id: str,
        document: GraphDocument,
        view: GraphPresentationView,
        pane: GraphPresentationViewPane,
        inspection: ViewInspection | None,
        instance_results: _InstanceResultReader | None,
    ) -> "_ResolvedPane":
        source = pane.source
        session_pane = _session_pane(inspection, pane.id)
        selection = session_pane.selection if session_pane is not None else None
        filters = session_pane.filters if session_pane is not None else ()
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
            return _ResolvedPane(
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

        artifact, title = await self._pane_artifact_and_title(
            access,
            project_id=project_id,
            graph_id=graph_id,
            document=document,
            pane=pane,
            instance_results=instance_results,
        )
        content_kind = content_kind_of(artifact)
        if artifact is None and source.kind in {
            "node",
            "flow",
            "decision-queue",
            "review-slot",
        }:
            content_kind = source.kind

        if content_kind == "table" and artifact is not None:
            body, truncated, summary = await self._table_body(
                artifact, selection=selection, filters=filters
            )
        elif content_kind == "map" and artifact is not None:
            body, truncated, summary = await self._geo_body(
                access,
                artifact,
                view=view,
                pane=pane,
                inspection=inspection,
                session_pane=session_pane,
            )
        elif content_kind in {"image", "tiff", "pdf"} and artifact is not None:
            body, truncated, summary = await self._image_body(
                access, artifact, viewport=viewport, selection=selection
            )
        else:
            body, truncated, summary = self._fallback_body(
                source, document, artifact, content_kind
            )
        return _ResolvedPane(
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

    async def _pane_artifact_and_title(
        self,
        access: WorkspaceAccess,
        *,
        project_id: UUID,
        graph_id: str,
        document: GraphDocument,
        pane: GraphPresentationViewPane,
        instance_results: _InstanceResultReader | None,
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
            ref = _first_ref(viewer.artifact_ref) if viewer is not None else None
            artifact = (
                await self._content.get(access.workspace_id, ref.artifact_id)
                if ref is not None
                else None
            )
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
                _first_ref(result.outputs.get(source.port))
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

    async def _table_body(
        self,
        artifact: ArtifactObject,
        *,
        selection: ViewSessionSelection | None,
        filters: Sequence[ArtifactValueFilter],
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
        visible = list(columns)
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

    async def _geo_body(
        self,
        access: WorkspaceAccess,
        artifact: ArtifactObject,
        *,
        view: GraphPresentationView,
        pane: GraphPresentationViewPane,
        inspection: ViewInspection | None,
        session_pane: ViewSessionPane | None,
    ) -> tuple[draw.PaneBody, bool, str]:
        try:
            descriptor: GeoRenderResponse = await self._geo.load_geo_render(
                artifact, workspace_id=access.workspace_id
            )
        except Exception as exc:
            return (
                draw.FallbackPaneSpec(
                    title="map",
                    lines=(f"artifact {artifact.id}", str(exc)[:160]),
                    notice="Map could not be read",
                ),
                False,
                "unavailable",
            )
        layers: list[draw.GeoLayerSpec] = []
        raster: list[draw.RasterSpec] = []
        total_features = 0
        truncated = False
        for layer in descriptor.layers:
            if not layer.visible:
                continue
            source = layer.source
            if isinstance(source, GeoJsonRenderSourceResponse):
                source_artifact = await self._geo_tiles.get(
                    access.workspace_id, source.artifact_id
                )
                if source_artifact is None:
                    continue
                try:
                    payload = await self._geo_tiles.load_feature_geojson(
                        source_artifact, include_indices=True
                    )
                except Exception:
                    continue
                features = _parse_geojson_features(payload)
                total_features += len(features)
                if len(features) > MAX_GEO_FEATURES_DRAWN:
                    features = features[:MAX_GEO_FEATURES_DRAWN]
                    truncated = True
                layers.append(
                    draw.GeoLayerSpec(
                        title=layer.title,
                        features=tuple(features),
                        bounds=source.bounds,
                    )
                )
            elif source.artifact_id is not None:
                try:
                    overview: SourceView = await self._source_views.overview(
                        access, source.artifact_id, page=0, max_edge=512
                    )
                except Exception:
                    continue
                raster.append(draw.RasterSpec(png=overview.png, bounds=source.bounds))
        selected = frozenset(
            {
                item.index
                for item in (
                    session_pane.selection.items
                    if session_pane is not None and session_pane.selection is not None
                    else ()
                )
                if item.kind == "feature" and item.index is not None
            }
        )
        candidate_rows: list[draw.CandidateSpec] = []
        if session_pane is not None and session_pane.candidates is not None:
            candidate_rows.extend(
                draw.CandidateSpec(
                    label=row.label, lon=row.lon, lat=row.lat, score=row.score
                )
                for row in session_pane.candidates.rows
            )
        # Sibling live-tool panes that target this map pane contribute their pins.
        if inspection is not None:
            for other in view.panes:
                other_source = other.source
                if other_source.kind != "live-tool" or other.id == pane.id:
                    continue
                targets = other_source.target_map_pane_ids or ()
                if pane.id not in targets:
                    continue
                other_session = _session_pane(inspection, other.id)
                if other_session is None or other_session.candidates is None:
                    continue
                candidate_rows.extend(
                    draw.CandidateSpec(
                        label=row.label, lon=row.lon, lat=row.lat, score=row.score
                    )
                    for row in other_session.candidates.rows
                )
        viewport: draw.MapViewportSpec | None = None
        if session_pane is not None and isinstance(
            session_pane.viewport, ViewSessionMapViewport
        ):
            viewport = draw.MapViewportSpec(
                center_lon=session_pane.viewport.center[0],
                center_lat=session_pane.viewport.center[1],
                zoom=session_pane.viewport.zoom,
                bearing=session_pane.viewport.bearing,
            )
        bounds = descriptor.initial_bounds
        if bounds is None:
            layer_bounds = [
                layer.bounds for layer in layers if layer.bounds is not None
            ]
            layer_bounds.extend(raster.bounds for raster in raster)
            if layer_bounds:
                bounds = (
                    min(b[0] for b in layer_bounds),
                    min(b[1] for b in layer_bounds),
                    max(b[2] for b in layer_bounds),
                    max(b[3] for b in layer_bounds),
                )
        bounds_text = (
            f"lon {bounds[0]:.5f}..{bounds[2]:.5f} lat {bounds[1]:.5f}..{bounds[3]:.5f}"
            if bounds is not None
            else "no bounds"
        )
        spec = draw.GeoPaneSpec(
            layers=tuple(layers),
            raster=tuple(raster),
            viewport=viewport,
            selected_indices=selected,
            candidates=tuple(candidate_rows),
            feature_count=total_features,
            truncated=truncated,
            bounds_text=bounds_text,
        )
        return spec, truncated, f"{total_features} features"

    async def _image_body(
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
            info: SourceInfoResponse = await self._source_views.info(
                access, artifact.id, page=page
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
                        artifact.id,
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
                        access, artifact.id, page=page, max_edge=MAX_OUTPUT_EDGE
                    )
                    png = overview.png
                    summary = "region too large; overview shown"
                except Exception:
                    png = None
        if png is None:
            try:
                overview = await self._source_views.overview(
                    access, artifact.id, page=page, max_edge=MAX_OUTPUT_EDGE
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

    def _fallback_body(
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


@dataclass(frozen=True, slots=True)
class _ResolvedPane:
    title: str
    source_kind: str
    content_kind: str
    body: draw.PaneBody
    selected_count: int
    filter_count: int
    candidate_count: int
    truncated: bool
    summary: str


def _session_pane(
    inspection: ViewInspection | None, pane_id: str
) -> ViewSessionPane | None:
    if inspection is None:
        return None
    return next(
        (pane for pane in inspection.state.panes if pane.pane_id == pane_id), None
    )


def _parse_geojson_features(payload: bytes) -> list[draw.GeoFeatureSpec]:
    """Stored GeoJSON into draw specs; ``__grafy_feature_index`` names a feature."""
    try:
        document = cast(object, json.loads(payload.decode("utf-8")))
    except Exception:
        return []
    features = (
        cast(dict[str, object], document).get("features")
        if isinstance(document, dict)
        else None
    )
    if not isinstance(features, list):
        return []
    raw_features = cast(list[object], features)
    specs: list[draw.GeoFeatureSpec] = []
    for fallback_index, feature in enumerate(raw_features):
        if not isinstance(feature, dict):
            continue
        typed_feature = cast(dict[str, object], feature)
        properties = typed_feature.get("properties")
        raw_index = (
            cast(dict[str, object], properties).get("__grafy_feature_index")
            if isinstance(properties, dict)
            else None
        )
        index = (
            raw_index
            if isinstance(raw_index, int) and not isinstance(raw_index, bool)
            else fallback_index
        )
        specs.extend(_geometry_features(index, typed_feature.get("geometry")))
    return specs


def _draw_canvas_png(spec: draw.CanvasSpec, width: int, height: int) -> bytes:
    return draw.encode_png(draw.draw_canvas(spec, width, height))


def _draw_view_png(spec: draw.ViewCompositeSpec) -> bytes:
    return draw.encode_png(draw.draw_view(spec))


def _draw_pane_png(frame: draw.PaneFrame) -> bytes:
    return draw.encode_png(draw.draw_pane(frame))


__all__ = [
    "ACQUIRE_TIMEOUT_SECONDS",
    "HeadlessRenderService",
    "content_kind_of",
]
