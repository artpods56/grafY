"""Headless render engine and routes (issue #503, Stage 5).

The split-tree geometry is checked against the Workbench's proportions exactly;
canvas, pane and View renders are decoded back into PNGs and checked for size and
non-uniform pixels; the resource limits (pixel budget, edge bounds, concurrency
semaphore, render deadline) and the authorization/session error mapping are
exercised through the real routes on a bare FastAPI app with overridden
dependencies. The 503/504 paths are deterministic: the semaphore starts empty
and the deadline is zero, so no test sleeps.
"""

import asyncio
import json
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import cast
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.adapters.tiler import HttpTiler
from grafy_api.adapters.wms import WmsTileClient
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.contracts import ArtifactValueFilter
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.artifacts.thumbnails.service import ArtifactThumbnailService
from grafy_api.features.renders import layout
from grafy_api.features.renders.budget import RenderBudget, RenderSlot
from grafy_api.features.renders.dependencies import (
    collaboration_service,
    project_room_hub,
    render_service,
    run_service,
)
from grafy_api.features.renders.draw import canvas as canvas_draw
from grafy_api.features.renders.draw import composition as draw_composition
from grafy_api.features.renders.draw import geo as geo_draw
from grafy_api.features.renders.draw import primitives as draw_primitives
from grafy_api.features.renders.models import (
    MAX_GEO_FEATURES_DRAWN,
    MAX_RENDER_PIXELS,
    MAX_TABLE_ROWS_DRAWN,
    RENDER_HEADER,
    CanvasRenderMeta,
    PaneRenderMeta,
    RenderError,
    RenderRect,
    ViewRenderMeta,
    WorldBoundsResponse,
)
from grafy_api.features.renders.resolution.service import RenderResolution
from grafy_api.features.renders.router import router as renders_router
from grafy_api.features.renders.service import HeadlessRenderService
from grafy_api.features.runs.contracts import InstanceStateSnapshot
from grafy_api.features.view_sessions.contracts import (
    SessionMissing,
    ViewInspection,
    ViewSessionCandidate,
    ViewSessionCreateRequest,
    ViewSessionImageViewport,
    ViewSessionItem,
    ViewSessionMapViewport,
    ViewSessionPanePatch,
    ViewSessionPatchRequest,
    ViewSessionResult,
    ViewSessionSelection,
)
from grafy_api.features.view_sessions.rules import open_inspection, update_inspection
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_client.errors import error_body
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactTypeKey,
    JsonObject,
)
from grafy_core.artifacts.collections import (
    JSON_COLLECTIONS_STORAGE_FORMAT,
    JsonCollection,
    save_json_collections,
)
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import CapabilityDeniedError, NotFoundError
from grafy_core.domain.graph_documents import (
    GraphAnnotationLayout,
    GraphDocument,
    GraphEdge,
    GraphInputPlug,
    GraphNode,
    GraphNodeLayout,
    GraphPoint,
    GraphPresentationAnnotation,
    GraphPresentationDocument,
    GraphPresentationLink,
    GraphPresentationView,
    GraphPresentationViewer,
    GraphPresentationViewerLayout,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceCard,
    GraphPresentationViewPaneSourceFlow,
    GraphPresentationViewPaneSourceLiveTool,
    GraphPresentationViewPaneSourceOutput,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_core.kernel.results import StoredResult
from grafy_core.kernel.state import InstanceState
from grafy_core.ports.storage import SaveFileCommand
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_shared.config.tiler import TilerConfig
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.sdk import TestSDK
from PIL import Image

WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000a1")
OTHER_WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000a2")
PROJECT_ID = UUID("00000000-0000-0000-0000-0000000000b1")
USER_ID = UUID(int=7)
TOKEN_ID = UUID("00000000-0000-0000-0000-0000000000c1")
OTHER_TOKEN_ID = UUID("00000000-0000-0000-0000-0000000000c2")
GRAPH_ID = "main"
TABLE_ID = UUID("00000000-0000-4000-8000-0000000000d1")
GEO_ID = UUID("00000000-0000-4000-8000-0000000000d2")
IMAGE_ID = UUID("00000000-0000-4000-8000-0000000000d3")
TEXT_ID = UUID("00000000-0000-4000-8000-0000000000d4")


# --- builders ---------------------------------------------------------------


CARD_LAYOUT = GraphPresentationViewerLayout(
    width=300.0, body_height=200.0, appendix_height=120.0
)
TABLE_REF = ArtifactRef(
    artifact_id=TABLE_ID, artifact_type="table.data", schema_version=1
)


def _main_view() -> GraphPresentationView:
    """table-pane and tool-pane stacked left, map-pane right (row 0.5 / col 0.5)."""
    panes = (
        GraphPresentationViewPane(
            id="table-pane",
            source=GraphPresentationViewPaneSourceCard(
                kind="card", card_id="artifact-viewer-card1"
            ),
        ),
        GraphPresentationViewPane(
            id="tool-pane",
            source=GraphPresentationViewPaneSourceLiveTool(
                kind="live-tool", node_id="a", target_map_pane_ids=("map-pane",)
            ),
        ),
        GraphPresentationViewPane(
            id="map-pane",
            source=GraphPresentationViewPaneSourceCard(
                kind="card", card_id="artifact-viewer-card2"
            ),
        ),
    )
    root = GraphPresentationViewSplitBranch(
        kind="split",
        id="s1",
        axis="row",
        ratio=0.5,
        first=GraphPresentationViewSplitBranch(
            kind="split",
            id="s2",
            axis="col",
            ratio=0.5,
            first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="table-pane"),
            second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="tool-pane"),
        ),
        second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="map-pane"),
    )
    return GraphPresentationView(id="view-main", title="Places", root=root, panes=panes)


def _image_view() -> GraphPresentationView:
    pane = GraphPresentationViewPane(
        id="img-pane",
        source=GraphPresentationViewPaneSourceCard(
            kind="card", card_id="artifact-viewer-card3"
        ),
    )
    return GraphPresentationView(
        id="view-img",
        title="Scan",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="img-pane"),
        panes=(pane,),
    )


def _output_view() -> GraphPresentationView:
    pane = GraphPresentationViewPane(
        id="out-pane",
        source=GraphPresentationViewPaneSourceOutput(
            kind="output", node_id="a", port="out"
        ),
    )
    return GraphPresentationView(
        id="view-out",
        title="Output",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="out-pane"),
        panes=(pane,),
    )


def _flow_view() -> GraphPresentationView:
    pane = GraphPresentationViewPane(
        id="flow-pane", source=GraphPresentationViewPaneSourceFlow(kind="flow")
    )
    return GraphPresentationView(
        id="view-flow",
        title="Flow",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="flow-pane"),
        panes=(pane,),
    )


def _document() -> GraphDocument:
    return GraphDocument(
        nodes=(
            GraphNode(
                kind="builtin",
                id="a",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=0.0, y=0.0),
                layout=GraphNodeLayout(
                    width=320.0, body_height=120.0, appendix_height=160.0
                ),
                input_plugs=(GraphInputPlug(id="a-plug-in", port="in"),),
            ),
            GraphNode(
                kind="builtin",
                id="b",
                operator_id="value.integer",
                operator_version=1,
                position=GraphPoint(x=500.0, y=100.0),
                layout=GraphNodeLayout(
                    width=320.0, body_height=120.0, appendix_height=160.0
                ),
                input_plugs=(GraphInputPlug(id="b-plug-in", port="in"),),
            ),
        ),
        edges=(
            GraphEdge(
                id="e1",
                from_node="a",
                from_port="out",
                to_node="b",
                to_port="in",
            ),
        ),
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-card1",
                    position=GraphPoint(x=900.0, y=0.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=TABLE_REF,
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-card2",
                    position=GraphPoint(x=900.0, y=500.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=ArtifactRef(
                        artifact_id=GEO_ID,
                        artifact_type="geo.feature_collection",
                        schema_version=1,
                    ),
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-card3",
                    position=GraphPoint(x=1400.0, y=0.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=ArtifactRef(
                        artifact_id=IMAGE_ID, artifact_type="file.png", schema_version=1
                    ),
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-plain",
                    position=GraphPoint(x=1400.0, y=500.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=None,
                ),
            ),
            links=(
                GraphPresentationLink(
                    id="artifact-viewer-edge-1",
                    source_node_id="a",
                    source_port_name="out",
                    target_viewer_id="artifact-viewer-plain",
                ),
            ),
            annotations=(
                GraphPresentationAnnotation(
                    id="annotation-zone",
                    kind="section",
                    position=GraphPoint(x=-100.0, y=-100.0),
                    layout=GraphAnnotationLayout(width=1800.0, height=1000.0),
                    title="Zone",
                ),
                GraphPresentationAnnotation(
                    id="annotation-note",
                    kind="text",
                    position=GraphPoint(x=600.0, y=800.0),
                    layout=GraphAnnotationLayout(width=200.0, height=80.0),
                    text="a note",
                ),
            ),
            views=(_main_view(), _image_view(), _output_view(), _flow_view()),
        ),
    )


OWNER_ACCESS = WorkspaceAccess(
    actor=ActorContext(user_id=USER_ID, credential_reference="test-session"),
    workspace_id=WORKSPACE_ID,
    membership=WorkspaceMembership(
        workspace_id=WORKSPACE_ID, user_id=USER_ID, role=WorkspaceRole.OWNER
    ),
)


# --- artifact seeding ---------------------------------------------------------


async def _add_artifact(uow: InMemoryUnitOfWork, artifact: ArtifactObject) -> None:
    async with uow as entered:
        await entered.artifacts.add(artifact)
        await entered.commit()


def _table_payload(rows: int) -> JsonObject:
    columns = [
        {"id": "name", "title": "Name", "value_type": "text"},
        {"id": "pop", "title": "Population", "value_type": "integer"},
    ]
    table_rows: list[dict[str, object]] = [
        {"name": f"city-{index}", "pop": 1000 + index} for index in range(rows)
    ]
    return cast(JsonObject, {"columns": columns, "rows": table_rows})


async def _seed_table(uow: InMemoryUnitOfWork, *, rows: int = 50) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="table.data",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=_table_payload(rows),
        byte_size=None,
        sha256=None,
        metadata={},
        id=TABLE_ID,
    )
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="table.data",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=artifact.inline_payload,
        byte_size=None,
        sha256=None,
        metadata={"row_count": rows},
        id=TABLE_ID,
    )
    await _add_artifact(uow, artifact)
    return artifact


def _feature(lon: float, lat: float, name: str) -> JsonObject:
    return cast(
        JsonObject,
        {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": {"name": name},
        },
    )


async def _seed_geo(
    uow: InMemoryUnitOfWork,
    storage: LocalFileObjectStore,
    *,
    count: int = 3,
) -> ArtifactObject:
    features = [
        _feature(2.0 + 0.1 * index, 48.0 + 0.1 * index, f"p{index}")
        for index in range(count)
    ]
    bounds = (2.0, 48.0, 2.0 + 0.1 * max(0, count - 1), 48.0 + 0.1 * max(0, count - 1))
    stored = await save_json_collections(
        storage,
        bucket="test",
        artifact_type=_GEO_TYPE_KEY,
        collections=[JsonCollection(id="features", items=features)],
        metadata=cast(
            JsonObject,
            {
                "kind": "geo.feature_collection",
                "crs": "EPSG:4326",
                "source_name": "points",
                "bounds": list(bounds),
            },
        ),
        node_id="features",
        workspace_id=WORKSPACE_ID,
    )
    # The stored byte size is the canonical GeoJSON's, which the loader verifies.
    logical_content = json.dumps(
        {
            "type": "FeatureCollection",
            "crs": "EPSG:4326",
            "features": features,
            "source_name": "points",
            "bounds": bounds,
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="geo.feature_collection",
        schema_version=1,
        content_type="application/geo+json",
        bucket=stored.bucket,
        object_key=stored.manifest_path,
        byte_size=len(logical_content),
        sha256=sha256(logical_content).hexdigest(),
        metadata=cast(
            JsonObject,
            {
                "storage_format": JSON_COLLECTIONS_STORAGE_FORMAT,
                "feature_count": count,
                "manifest_byte_size": stored.manifest_byte_size,
                "manifest_sha256": stored.manifest_sha256,
                "bounds": list(bounds),
                "source_name": "points",
            },
        ),
        id=GEO_ID,
    )
    await _add_artifact(uow, artifact)
    return artifact


_GEO_TYPE_KEY = ArtifactTypeKey("geo.feature_collection", 1)


def _png_bytes(width: int = 200, height: int = 100) -> bytes:
    image = Image.new("RGB", (width, height), (200, 30, 30))
    for x in range(0, width, 10):
        for y in range(0, height, 10):
            image.putpixel((x, y), (10, 120, 200))
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


async def _seed_image(
    uow: InMemoryUnitOfWork,
    storage: LocalFileObjectStore,
    *,
    width: int = 200,
    height: int = 100,
) -> ArtifactObject:
    content = _png_bytes(width, height)
    digest = sha256(content).hexdigest()
    stored = await storage.save(
        SaveFileCommand(
            bucket="test",
            path=f"files/png/{digest}",
            stream=BytesIO(content),
            content_type="image/png",
            metadata={"artifact_kind": "file.png", "sha256": digest},
            allow_overwrite=True,
        )
    )
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="file.png",
        schema_version=1,
        content_type="image/png",
        bucket=stored.bucket,
        object_key=stored.path,
        byte_size=stored.byte_size,
        sha256=stored.sha256,
        metadata={},
        id=IMAGE_ID,
    )
    await _add_artifact(uow, artifact)
    return artifact


async def _seed_text(uow: InMemoryUnitOfWork) -> ArtifactObject:
    artifact = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="scalar.text",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload=cast(JsonObject, {"value": "hello world"}),
        byte_size=None,
        sha256=None,
        metadata={},
        id=TEXT_ID,
    )
    await _add_artifact(uow, artifact)
    return artifact


# --- service fixture ------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Harness:
    service: HeadlessRenderService
    uow: InMemoryUnitOfWork
    storage: LocalFileObjectStore
    document: GraphDocument
    head: ProjectHead


def _make_service(
    tmp_path: Path,
    *,
    concurrent_renders: int = 2,
    acquire_timeout: float = 0.5,
    timeout: float = 15.0,
    slots: asyncio.Semaphore | None = None,
) -> _Harness:
    uow = InMemoryUnitOfWork()
    storage = LocalFileObjectStore(tmp_path / "objects")
    content = ArtifactContentService(uow, storage)
    tables = ArtifactTableService(uow, storage)
    availability = ArtifactAvailability(uow)
    geo = ArtifactGeoService(uow, storage, availability=availability)
    geo_tiles = ArtifactGeoTileService(
        uow,
        storage,
        availability=availability,
        wms=WmsTileClient(),
    )
    tiler_config = TilerConfig.model_construct()
    images = ArtifactImageService(uow, tiler_config, HttpTiler(tiler_config))
    source_views = ArtifactSourceViewService(uow, storage, images)
    thumbnails = ArtifactThumbnailService(uow, storage, images)
    service = HeadlessRenderService(
        content=content,
        tables=tables,
        geo=geo,
        geo_tiles=geo_tiles,
        source_views=source_views,
        thumbnails=thumbnails,
        concurrent_renders=concurrent_renders,
        acquire_timeout=acquire_timeout,
        timeout=timeout,
        slots=slots,
    )
    document = _document()
    return _Harness(
        service=service,
        uow=uow,
        storage=storage,
        document=document,
        head=ProjectHead(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            room_epoch=uuid4(),
            collaboration_sequence=1,
            checkpoint_sequence=1,
            checkpoint_revision=1,
            name="demo",
            document=ProjectDocument(
                graphs=(
                    GraphDefinition(id=GRAPH_ID, name="Main", document=_document()),
                )
            ),
        ),
    )


class _FakeRuns:
    """Instance results keyed by node id; a port lookup happens on the result."""

    def __init__(self, results: dict[str, StoredResult]) -> None:
        self._results = results

    async def instance_result(
        self, *, workspace_id: UUID, project_id: UUID, key: InstanceKey
    ) -> tuple[InstanceStateSnapshot, StoredResult | None]:
        del workspace_id, project_id
        snapshot = InstanceStateSnapshot(
            key=key, state=InstanceState.FRESH, fingerprint="fp"
        )
        return snapshot, self._results.get(key.node_id)


def _table_result() -> StoredResult:
    outputs: dict[str, ArtifactOutputValue] = {"out": TABLE_REF}
    return StoredResult(
        fingerprint="fp",
        outputs=outputs,
        created_at=datetime.now(UTC),
    )


# --- png helpers ---------------------------------------------------------------


def _decode(png: bytes) -> Image.Image:
    with Image.open(BytesIO(png)) as opened:
        opened.load()  # pyright: ignore[reportUnknownMemberType]
        return opened.convert("RGB").copy()


def _non_uniform(image: Image.Image) -> bool:
    colors = image.getcolors(maxcolors=10_000_000)
    return colors is None or len(colors) > 1


def _view_of(document: GraphDocument, view_id: str) -> GraphPresentationView:
    view = next(v for v in document.presentation.views if v.id == view_id)
    return view


def _pane_of(view: GraphPresentationView, pane_id: str) -> GraphPresentationViewPane:
    return next(p for p in view.panes if p.id == pane_id)


def _inspection(
    view: GraphPresentationView,
    *,
    active_pane_id: str | None = None,
    patches: tuple[ViewSessionPanePatch, ...] = (),
) -> ViewInspection:
    inspection = open_inspection(
        view,
        ViewSessionCreateRequest(
            graph_id=GRAPH_ID, view_id=view.id, active_pane_id=active_pane_id
        ),
    )
    revision = inspection.state.revision
    for patch in patches:
        inspection = update_inspection(
            inspection,
            ViewSessionPatchRequest(
                expected_revision=revision,
                panes=(patch,),
            ),
        )
        revision = inspection.state.revision
    return inspection


# --- layout tests ---------------------------------------------------------------


def test_split_tree_row_and_col_exact_geometry() -> None:
    root = GraphPresentationViewSplitBranch(
        kind="split",
        id="s",
        axis="row",
        ratio=0.5,
        first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="left"),
        second=GraphPresentationViewSplitBranch(
            kind="split",
            id="inner",
            axis="col",
            ratio=0.25,
            first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="top"),
            second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="bottom"),
        ),
    )
    rects = layout.layout_split_tree(root, RenderRect(x=0, y=0, width=1000, height=600))
    assert rects["left"] == RenderRect(x=0, y=0, width=500, height=600)
    # The right child starts after the 4px divider strip.
    assert rects["top"] == RenderRect(x=504, y=0, width=496, height=150)
    assert rects["bottom"] == RenderRect(x=504, y=154, width=496, height=446)


def test_split_tree_arbitrary_ratio_and_clamping() -> None:
    root = GraphPresentationViewSplitBranch(
        kind="split",
        id="s",
        axis="row",
        ratio=0.3,
        first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="a"),
        second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="b"),
    )
    rects = layout.layout_split_tree(
        root, RenderRect(x=10, y=20, width=1000, height=400)
    )
    assert rects["a"] == RenderRect(x=10, y=20, width=300, height=400)
    assert rects["b"] == RenderRect(x=314, y=20, width=696, height=400)
    # model_construct bypasses the model's own [0.2, 0.8] validation so the
    # layout's defensive clamp is what is under test here.
    clamped = layout.layout_split_tree(
        GraphPresentationViewSplitBranch.model_construct(
            kind="split",
            id="s",
            axis="col",
            ratio=0.95,
            first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="a"),
            second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="b"),
        ),
        RenderRect(x=0, y=0, width=800, height=500),
    )
    assert clamped["a"].height == int(500 * 0.8 + 0.5)
    assert clamped["b"] == RenderRect(x=0, y=404, width=800, height=500 - 400 - 4)


def test_overview_keeps_tiny_cards_without_drawing_an_inverted_body() -> None:
    card = canvas_draw.CanvasCardSpec("tiny", "Map", None, 100, 100, 200, 150, None)
    bounds = WorldBoundsResponse(min_x=0, min_y=0, max_x=8000, max_y=5000)
    spec = canvas_draw.CanvasSpec(bounds, (), (card,), (), (), ())
    image = canvas_draw.draw_canvas(spec, 256, 256)
    assert image.size == (256, 256)
    assert image.getbbox() is not None


def test_canvas_world_bounds_covers_nodes_cards_and_annotations() -> None:
    document = _document()
    bounds = layout.canvas_world_bounds(document)
    # Annotation zone spans -100..1700 x -100..900, cards reach 1700 x 800.
    assert bounds.min_x == -100.0 - layout.WORLD_BOUNDS_PADDING
    assert bounds.min_y == -100.0 - layout.WORLD_BOUNDS_PADDING
    assert bounds.max_x == 1700.0 + layout.WORLD_BOUNDS_PADDING
    assert bounds.max_y == 900.0 + layout.WORLD_BOUNDS_PADDING


def test_canvas_world_bounds_empty_graph_and_focus() -> None:
    empty = layout.canvas_world_bounds(GraphDocument())
    assert (empty.min_x, empty.min_y, empty.max_x, empty.max_y) == (
        -48.0,
        -48.0,
        848.0,
        548.0,
    )
    focused = layout.canvas_world_bounds(_document(), focus_node_ids=["a"])
    # Node a is 0,0 320x280; no cards are linked from it in the focus set... the
    # plain viewer is linked from "a", so it counts too.
    assert focused.min_x == 0.0 - layout.WORLD_BOUNDS_PADDING
    assert focused.max_x == 1700.0 + layout.WORLD_BOUNDS_PADDING
    # The plain viewer linked from "a" sits at (1400, 500) and is 300x320.
    assert focused.max_y == 820.0 + layout.WORLD_BOUNDS_PADDING


# --- canvas renders --------------------------------------------------------------


async def test_canvas_render_draws_everything(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        width=640,
        height=480,
    )
    meta = render.meta
    assert isinstance(meta, CanvasRenderMeta)
    assert meta.kind == "canvas"
    assert meta.project_id == PROJECT_ID
    assert meta.node_count == 2
    assert meta.card_count == 4
    assert meta.edge_count == 1
    assert meta.annotation_count == 2
    assert meta.visible_node_ids == ("a", "b")
    assert set(meta.visible_card_ids) == {
        "artifact-viewer-card1",
        "artifact-viewer-card2",
        "artifact-viewer-card3",
        "artifact-viewer-plain",
    }
    image = _decode(render.png)
    assert image.size == (640, 480)
    assert _non_uniform(image)


async def test_canvas_render_focus_subset_and_unknown_node(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        width=320,
        height=256,
        node_ids=["b"],
    )
    meta = cast(CanvasRenderMeta, render.meta)
    assert meta.visible_node_ids == ("b",)
    assert meta.node_count == 1
    assert meta.edge_count == 0  # the only edge leaves the focus set
    assert meta.card_count == 0  # no links from b
    assert _non_uniform(_decode(render.png))
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
            node_ids=["nope"],
        )
    assert error.value.status_code == 404


async def test_canvas_render_empty_graph(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=GraphDocument(),
        width=320,
        height=256,
    )
    meta = cast(CanvasRenderMeta, render.meta)
    assert meta.node_count == 0
    assert (meta.world_bounds.min_x, meta.world_bounds.max_x) == (-48.0, 848.0)
    assert _non_uniform(_decode(render.png))


async def test_render_pixel_budget_exceeded(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=1600,
            height=1300,
        )
    assert error.value.status_code == 413
    assert MAX_RENDER_PIXELS == 1_600 * 1_200
    assert 1600 * 1300 > MAX_RENDER_PIXELS


# --- pane renders ----------------------------------------------------------------


async def test_table_pane_render_with_filters_and_selection(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    await _seed_table(harness.uow, rows=50)
    view = _view_of(harness.document, "view-main")
    pane = _pane_of(view, "table-pane")
    inspection = _inspection(
        view,
        active_pane_id="table-pane",
        patches=(
            ViewSessionPanePatch(
                pane_id="table-pane",
                selection=ViewSessionSelection(
                    artifact_id=TABLE_ID,
                    items=(
                        ViewSessionItem(kind="row", index=1),
                        ViewSessionItem(kind="row", index=3),
                    ),
                ),
                filters=(
                    ArtifactValueFilter(column="name", op="contains", value="city"),
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=640,
        height=480,
        inspection=inspection,
    )
    meta = render.meta
    assert isinstance(meta, PaneRenderMeta)
    assert meta.kind == "pane"
    assert meta.pane_id == "table-pane"
    assert meta.source_kind == "card"
    assert meta.content_kind == "table"
    assert meta.session_id == inspection.state.session_id
    assert meta.session_revision == inspection.state.revision
    assert meta.selected_count == 2
    assert meta.filter_count == 1
    assert meta.truncated is True  # 50 rows, only 40 drawn
    image = _decode(render.png)
    assert image.size == (640, 480)
    assert _non_uniform(image)
    # The selection really narrowed the page: the focus row anchors the window.
    assert meta.summary == "50 rows"


async def test_table_pane_feature_cap_is_max_rows_drawn(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    await _seed_table(harness.uow, rows=MAX_TABLE_ROWS_DRAWN)
    view = _view_of(harness.document, "view-main")
    pane = _pane_of(view, "table-pane")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
    )
    assert cast(PaneRenderMeta, render.meta).truncated is False


async def test_geo_pane_render_with_viewport_selection_and_candidate_pins(
    tmp_path: Path,
) -> None:
    harness = _make_service(tmp_path)
    await _seed_geo(harness.uow, harness.storage, count=4)
    view = _view_of(harness.document, "view-main")
    map_pane = _pane_of(view, "map-pane")
    inspection = _inspection(
        view,
        patches=(
            # Selection/filters first: a later patch of another pane's selection
            # would clear candidates, so candidates go last.
            ViewSessionPanePatch(
                pane_id="map-pane",
                selection=ViewSessionSelection(
                    artifact_id=GEO_ID,
                    items=(ViewSessionItem(kind="feature", index=2),),
                ),
                viewport=ViewSessionMapViewport(
                    kind="map", center=(2.15, 48.15), zoom=12.0, bearing=0.0
                ),
            ),
            ViewSessionPanePatch(
                pane_id="tool-pane",
                candidates=ViewSessionResult(
                    status="ready",
                    rows=(
                        ViewSessionCandidate(
                            id="c1", label="Paris", lon=2.35, lat=48.85, score=0.9
                        ),
                        ViewSessionCandidate(
                            id="c2", label="Lyon", lon=4.8, lat=45.7, score=0.4
                        ),
                    ),
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=map_pane,
        width=640,
        height=480,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "map"
    assert meta.selected_count == 1
    assert meta.summary == "4 features"
    assert meta.truncated is False
    image = _decode(render.png)
    assert image.size == (640, 480)
    assert _non_uniform(image)
    # The sibling live-tool pane's candidates reached the map as pins: the map
    # pane itself holds no candidates of its own.
    tool_session = next(p for p in inspection.state.panes if p.pane_id == "tool-pane")
    assert tool_session.candidates is not None
    assert len(tool_session.candidates.rows) == 2


async def test_geo_pane_feature_cap_truncates(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    await _seed_geo(harness.uow, harness.storage, count=MAX_GEO_FEATURES_DRAWN + 1)
    view = _view_of(harness.document, "view-main")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=_pane_of(view, "map-pane"),
        width=320,
        height=256,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.truncated is True
    assert meta.summary == f"{MAX_GEO_FEATURES_DRAWN + 1} features"
    assert _non_uniform(_decode(render.png))


async def test_image_pane_render_full_and_viewport_crop(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    await _seed_image(harness.uow, harness.storage, width=400, height=200)
    view = _view_of(harness.document, "view-img")
    pane = _pane_of(view, "img-pane")

    full = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
    )
    meta = cast(PaneRenderMeta, full.meta)
    assert meta.content_kind == "image"
    assert meta.summary == "overview"
    assert _non_uniform(_decode(full.png))

    inspection = _inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="img-pane",
                viewport=ViewSessionImageViewport(
                    kind="image", page=0, x=0.25, y=0.25, width=0.5, height=0.5
                ),
                selection=ViewSessionSelection(
                    artifact_id=IMAGE_ID,
                    items=(ViewSessionItem(kind="region", index=0, label="region A"),),
                ),
            ),
        ),
    )
    cropped = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, cropped.meta)
    assert meta.selected_count == 1
    assert "region" in meta.summary
    image = _decode(cropped.png)
    assert _non_uniform(image)


async def test_image_pane_oversized_region_falls_back_to_overview(
    tmp_path: Path,
) -> None:
    harness = _make_service(tmp_path)
    await _seed_image(harness.uow, harness.storage, width=2000, height=1000)
    view = _view_of(harness.document, "view-img")
    inspection = _inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="img-pane",
                viewport=ViewSessionImageViewport(
                    kind="image", page=0, x=0.0, y=0.0, width=0.9, height=0.9
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=_pane_of(view, "img-pane"),
        width=320,
        height=256,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, render.meta)
    # 1800x900 source pixels exceed the region cap: the bounded overview is shown.
    assert meta.summary == "region too large; overview shown"
    assert _non_uniform(_decode(render.png))


async def test_live_tool_pane_shows_candidates_and_never_invokes(
    tmp_path: Path,
) -> None:
    harness = _make_service(tmp_path)
    view = _view_of(harness.document, "view-main")
    pane = _pane_of(view, "tool-pane")
    inspection = _inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="tool-pane",
                candidates=ViewSessionResult(
                    status="pending",
                    rows=(
                        ViewSessionCandidate(
                            id="c1", label="Alpha", lon=None, lat=None
                        ),
                        ViewSessionCandidate(id="c2", label="Beta", lon=1.0, lat=2.0),
                    ),
                ),
            ),
        ),
    )
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
        inspection=inspection,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "live-tool"
    assert meta.source_kind == "live-tool"
    assert meta.candidate_count == 2
    assert meta.summary == "2 candidates"
    image = _decode(render.png)
    assert _non_uniform(image)

    idle = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane,
        width=320,
        height=256,
    )
    assert cast(PaneRenderMeta, idle.meta).summary == "idle"


async def test_output_pane_resolves_latest_instance_result(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    await _seed_table(harness.uow, rows=5)
    view = _view_of(harness.document, "view-out")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=_pane_of(view, "out-pane"),
        width=320,
        height=256,
        instance_results=_FakeRuns({"a": _table_result()}),
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.source_kind == "output"
    assert meta.content_kind == "table"
    assert _non_uniform(_decode(render.png))

    # Without any run result the pane falls back to a clean "No output yet" card.
    empty = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=_pane_of(view, "out-pane"),
        width=320,
        height=256,
        instance_results=_FakeRuns({}),
    )
    empty_meta = cast(PaneRenderMeta, empty.meta)
    assert empty_meta.content_kind == "missing"
    assert _non_uniform(_decode(empty.png))


async def test_fallback_panes_never_crash(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    await _seed_text(harness.uow)
    view = _view_of(harness.document, "view-flow")
    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=_pane_of(view, "flow-pane"),
        width=320,
        height=256,
    )
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.source_kind == "flow"
    assert meta.content_kind == "flow"
    assert _non_uniform(_decode(render.png))


# --- view composite ---------------------------------------------------------------


async def test_view_composite_layout_active_pane_and_metadata(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    await _seed_table(harness.uow, rows=10)
    await _seed_geo(harness.uow, harness.storage, count=3)
    view = _view_of(harness.document, "view-main")
    inspection = _inspection(view, active_pane_id="map-pane")
    width, height = 640, 480
    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        width=width,
        height=height,
        inspection=inspection,
    )
    meta = render.meta
    assert isinstance(meta, ViewRenderMeta)
    assert meta.kind == "view"
    assert meta.view_id == "view-main"
    assert meta.view_title == "Places"
    assert meta.session_id == inspection.state.session_id
    assert meta.session_revision == inspection.state.revision
    assert meta.active_pane_id == "map-pane"
    area = RenderRect(
        x=0,
        y=draw_composition.VIEW_BAR_HEIGHT,
        width=width,
        height=height - draw_composition.VIEW_BAR_HEIGHT,
    )
    expected_rects = layout.layout_split_tree(view.root, area)
    assert {p.pane_id: p.rect for p in meta.panes} == expected_rects
    active = {p.pane_id for p in meta.panes if p.active}
    assert active == {"map-pane"}
    kinds = {p.pane_id: p.content_kind for p in meta.panes}
    assert kinds == {
        "table-pane": "table",
        "tool-pane": "live-tool",
        "map-pane": "map",
    }
    image = _decode(render.png)
    assert image.size == (width, height)
    assert _non_uniform(image)


# --- resource limits ----------------------------------------------------------------


async def test_busy_semaphore_raises_503_with_retry_after(tmp_path: Path) -> None:
    slots = asyncio.Semaphore(1)
    harness = _make_service(tmp_path, acquire_timeout=0.0, slots=slots)
    await slots.acquire()
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
        )
    assert error.value.status_code == 503
    assert error.value.retry_after == "2"
    slots.release()


async def test_render_timeout_raises_504(tmp_path: Path) -> None:
    harness = _make_service(tmp_path, timeout=0.0)
    with pytest.raises(RenderError) as error:
        await harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
        )
    assert error.value.status_code == 504


# --- route tests ---------------------------------------------------------------------


class _FakeIdentity:
    def __init__(
        self, capabilities: frozenset[WorkspaceCapability] | None = None
    ) -> None:
        self._capabilities = capabilities

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        if workspace_id != WORKSPACE_ID:
            raise NotFoundError("workspace", str(workspace_id))
        if self._capabilities is not None and capability not in self._capabilities:
            raise CapabilityDeniedError(
                capability=capability.value,
                workspace_id=workspace_id,
                user_id=actor.user_id,
            )
        return WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=WorkspaceRole.OWNER,
            ),
        )


class _FakeCollaboration:
    def __init__(self, head: ProjectHead | None) -> None:
        self._head = head

    async def get_head(
        self, *, actor: ActorContext, workspace_id: UUID, project_id: UUID
    ) -> ProjectHead:
        del actor
        if (
            workspace_id != WORKSPACE_ID
            or project_id != PROJECT_ID
            or self._head is None
        ):
            raise NotFoundError("project", str(project_id))
        return self._head


class _FakeHub:
    def __init__(self) -> None:
        self.inspections: dict[UUID, tuple[str | None, ViewInspection]] = {}

    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection:
        del workspace_id, project_id
        entry = self.inspections.get(session_id)
        if entry is None:
            raise SessionMissing
        owner, inspection = entry
        if credential_reference is not None and owner != credential_reference:
            raise SessionMissing
        return inspection


ALL_CAPS = frozenset(
    {WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS}
)


def _route_client(
    tmp_path: Path,
    harness: _Harness,
    *,
    identity: _FakeIdentity | None = None,
    actor: object | None = None,
    hub: _FakeHub | None = None,
    head: ProjectHead | None = None,
    runs: _FakeRuns | None = None,
) -> TestClient:
    app = FastAPI()
    register_http_error_handlers(app)
    app.include_router(renders_router, prefix="/v1")
    app.dependency_overrides[identity_service] = lambda: identity or _FakeIdentity()
    app.dependency_overrides[workspace_actor] = (
        (lambda: actor)
        if actor is not None
        else (
            lambda: ActorContext(user_id=USER_ID, credential_reference="test-session")
        )
    )
    app.dependency_overrides[collaboration_service] = lambda: _FakeCollaboration(
        head if head is not None else harness.head
    )
    app.dependency_overrides[project_room_hub] = lambda: hub or _FakeHub()
    app.dependency_overrides[render_service] = lambda: harness.service
    app.dependency_overrides[run_service] = lambda: runs or _FakeRuns({})
    return TestClient(app)


def _canvas_url(
    workspace_id: UUID = WORKSPACE_ID, project_id: UUID = PROJECT_ID
) -> str:
    return (
        f"/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{GRAPH_ID}/render"
    )


def _view_url(view_id: str = "view-main") -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/graphs/{GRAPH_ID}"
        f"/views/{view_id}/render"
    )


def _pane_url(view_id: str, pane_id: str) -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/graphs/{GRAPH_ID}"
        f"/views/{view_id}/panes/{pane_id}/render"
    )


def test_canvas_route_returns_png_with_render_header(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    client = _route_client(tmp_path, harness)
    api = TestSDK(client)
    response = api.renders.render_canvas(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        width=320,
        height=256,
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "private, no-store"
    meta = CanvasRenderMeta.model_validate_json(response.headers[RENDER_HEADER])
    assert meta.kind == "canvas"
    assert meta.width == 320 and meta.height == 256
    assert meta.node_count == 2
    assert _non_uniform(_decode(response.content))

    focused = api.renders.render_canvas(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        width=320,
        height=256,
        node_ids=["a"],
    )
    assert focused.status_code == 200
    meta = CanvasRenderMeta.model_validate_json(focused.headers[RENDER_HEADER])
    assert meta.visible_node_ids == ("a",)


def test_route_pixel_budget_413_and_invalid_edges_422(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    client = _route_client(tmp_path, harness)
    api = TestSDK(client)
    too_big = api.raw.get(_canvas_url(), params={"width": 1600, "height": 1300})
    assert too_big.status_code == 413
    detail = error_body(too_big).detail
    assert isinstance(detail, str)
    assert "pixel budget" in detail.lower()
    for params in ({"width": 100}, {"width": 1700}, {"height": 255}):
        response = api.raw.get(_canvas_url(), params=params)
        assert response.status_code == 422, params
    too_many = api.raw.get(
        _canvas_url(),
        params={"node_ids": [f"n{i}" for i in range(65)]},
    )
    assert too_many.status_code == 422


def test_route_authorization_and_tenancy_errors(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    # Missing VIEW_ARTIFACTS on the membership -> 403.
    client = _route_client(
        tmp_path,
        harness,
        identity=_FakeIdentity(frozenset({WorkspaceCapability.VIEW_PROJECT})),
    )
    api = TestSDK(client)
    response = api.raw.get(_canvas_url())
    assert response.status_code == 403
    # A PAT scoped without view_artifacts -> 403 at the scope intersection.
    pat_client = _route_client(
        tmp_path,
        harness,
        actor=WorkspacePatPrincipal(
            actor=ActorContext(user_id=USER_ID, credential_reference=f"pat:{TOKEN_ID}"),
            workspace_id=WORKSPACE_ID,
            capabilities=frozenset({WorkspaceCapability.VIEW_PROJECT}),
            token_id=TOKEN_ID,
        ),
    )

    forbidden = TestSDK(pat_client).raw.get(_canvas_url())

    assert forbidden.status_code == 403
    # Cross-workspace and unknown ids -> 404, never a hint.
    client = _route_client(tmp_path, harness)
    api = TestSDK(client)

    foreign_workspace = api.raw.get(_canvas_url(workspace_id=OTHER_WORKSPACE_ID))
    missing_project = api.raw.get(_canvas_url(project_id=uuid4()))

    assert foreign_workspace.status_code == 404
    assert missing_project.status_code == 404
    unknown_graph = (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/graphs/nope/render"
    )

    missing_graph = api.raw.get(unknown_graph)
    missing_view = api.raw.get(_view_url("view-nope"))
    missing_pane = api.raw.get(_pane_url("view-main", "nope"))

    assert missing_graph.status_code == 404
    assert missing_view.status_code == 404
    assert missing_pane.status_code == 404


def test_route_view_and_pane_with_session(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)

    async def seed() -> None:
        await _seed_table(harness.uow, rows=5)

    asyncio.run(seed())
    hub = _FakeHub()
    view = _view_of(harness.document, "view-main")
    inspection = _inspection(view, active_pane_id="table-pane")
    hub.inspections[inspection.state.session_id] = (None, inspection)
    client = _route_client(tmp_path, harness, hub=hub)
    api = TestSDK(client)
    response = api.renders.render_view(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        view_id=view.id,
        width=320,
        height=256,
        session_id=inspection.state.session_id,
    )
    assert response.status_code == 200, response.text
    meta = ViewRenderMeta.model_validate_json(response.headers[RENDER_HEADER])
    assert meta.kind == "view"
    assert meta.session_id == inspection.state.session_id
    assert meta.active_pane_id == "table-pane"
    assert len(meta.panes) == 3

    pane_response = api.renders.render_pane(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        view_id=view.id,
        pane_id="table-pane",
        width=320,
        height=256,
        session_id=inspection.state.session_id,
    )
    assert pane_response.status_code == 200
    pane_meta = PaneRenderMeta.model_validate_json(pane_response.headers[RENDER_HEADER])
    assert pane_meta.kind == "pane"
    assert pane_meta.pane_id == "table-pane"
    assert pane_meta.content_kind == "table"


def test_route_session_missing_foreign_pat_and_changed_view(tmp_path: Path) -> None:
    harness = _make_service(tmp_path)
    hub = _FakeHub()
    view = _view_of(harness.document, "view-main")
    inspection = _inspection(view)
    hub.inspections[inspection.state.session_id] = (f"pat:{TOKEN_ID}", inspection)
    # A different view object under the same id: the saved View changed.
    changed_view = view.model_copy(update={"title": "Renamed"})
    changed = open_inspection(
        changed_view, ViewSessionCreateRequest(graph_id=GRAPH_ID, view_id=view.id)
    )
    hub.inspections[changed.state.session_id] = (None, changed)

    client = _route_client(tmp_path, harness, hub=hub)
    api = TestSDK(client)
    session_id = inspection.state.session_id
    # Unknown session -> 404.
    missing_session = api.raw.get(_view_url(), params={"session_id": str(uuid4())})

    assert missing_session.status_code == 404
    # Browser (no credential) may follow its own workspace session here.
    browser = api.renders.render_view(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        view_id=view.id,
        session_id=session_id,
    )
    assert browser.status_code == 200
    # A foreign PAT sees nothing of the session -> 404.
    foreign = WorkspacePatPrincipal(
        actor=ActorContext(
            user_id=USER_ID, credential_reference=f"pat:{OTHER_TOKEN_ID}"
        ),
        workspace_id=WORKSPACE_ID,
        capabilities=ALL_CAPS,
        token_id=OTHER_TOKEN_ID,
    )
    foreign_client = _route_client(tmp_path, harness, hub=hub, actor=foreign)

    foreign_session = TestSDK(foreign_client).raw.get(
        _view_url(), params={"session_id": str(session_id)}
    )

    assert foreign_session.status_code == 404
    # The owning PAT reads it.
    owner_client = _route_client(
        tmp_path,
        harness,
        hub=hub,
        actor=WorkspacePatPrincipal(
            actor=ActorContext(user_id=USER_ID, credential_reference=f"pat:{TOKEN_ID}"),
            workspace_id=WORKSPACE_ID,
            capabilities=ALL_CAPS,
            token_id=TOKEN_ID,
        ),
    )
    owner = TestSDK(owner_client).renders.render_view(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        view_id=view.id,
        session_id=session_id,
    )
    assert owner.status_code == 200
    # A session whose saved View changed -> 409.
    stale_session = api.raw.get(
        _view_url(), params={"session_id": str(changed.state.session_id)}
    )

    assert stale_session.status_code == 409


def test_route_busy_503_with_retry_after_and_timeout_504(tmp_path: Path) -> None:
    harness = _make_service(tmp_path, acquire_timeout=0.0, slots=asyncio.Semaphore(0))
    client = _route_client(tmp_path, harness)
    response = TestSDK(client).raw.get(
        _canvas_url(), params={"width": 320, "height": 256}
    )
    assert response.status_code == 503
    assert response.headers["retry-after"] == "2"

    fast = _make_service(tmp_path / "fast", timeout=0.0)
    timeout_client = _route_client(tmp_path / "fast", fast)
    response = TestSDK(timeout_client).raw.get(
        _canvas_url(), params={"width": 320, "height": 256}
    )
    assert response.status_code == 504


# --- draw-level checks ----------------------------------------------------------------


def test_geo_draw_with_raster_underlay_and_truncation_footer() -> None:
    spec = geo_draw.GeoPaneSpec(
        layers=(
            geo_draw.GeoLayerSpec(
                title="points",
                features=(
                    geo_draw.GeoFeatureSpec(
                        index=0, kind="point", points=((2.0, 48.0),), rings=()
                    ),
                    geo_draw.GeoFeatureSpec(
                        index=1,
                        kind="polygon",
                        points=(),
                        rings=(((2.1, 48.1), (2.2, 48.1), (2.2, 48.2), (2.1, 48.1)),),
                    ),
                ),
                bounds=(2.0, 48.0, 2.2, 48.2),
            ),
        ),
        raster=(
            geo_draw.RasterSpec(png=_png_bytes(60, 40), bounds=(2.0, 48.0, 2.2, 48.2)),
        ),
        viewport=None,
        selected_indices=frozenset({0}),
        candidates=(
            draw_primitives.CandidateSpec(label="c", lon=2.15, lat=48.15, score=None),
        ),
        feature_count=2,
        truncated=True,
        bounds_text="lon 2.00000..2.20000 lat 48.00000..48.20000",
    )
    image = geo_draw.draw_geo_pane(spec, 320, 256, draw_primitives.load_fonts())
    assert image.size == (320, 256)
    assert _non_uniform(image.convert("RGB"))


def _track_content_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[list[tuple[UUID, ...]], list[tuple[UUID, UUID]]]:
    many_calls: list[tuple[UUID, ...]] = []
    get_calls: list[tuple[UUID, UUID]] = []
    original_many = ArtifactContentService.get_many
    original_get = ArtifactContentService.get

    async def tracked_many(
        self: ArtifactContentService,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]:
        ids = tuple(artifact_ids)
        many_calls.append(ids)
        return await original_many(self, workspace_id, ids)

    async def tracked_get(
        self: ArtifactContentService,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        get_calls.append((workspace_id, artifact_id))
        return await original_get(self, workspace_id, artifact_id)

    monkeypatch.setattr(ArtifactContentService, "get_many", tracked_many)
    monkeypatch.setattr(ArtifactContentService, "get", tracked_get)
    return many_calls, get_calls


async def test_canvas_batches_and_deduplicates_card_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = _make_service(tmp_path)
    document = _document()
    presentation = document.presentation.model_copy(
        update={
            "viewers": (
                *document.presentation.viewers,
                GraphPresentationViewer(
                    id="artifact-viewer-duplicate-table",
                    position=GraphPoint(x=1800.0, y=500.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=TABLE_REF,
                ),
            )
        }
    )
    document = document.model_copy(update={"presentation": presentation})

    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID, GEO_ID, IMAGE_ID)]
    assert get_calls == []
    assert isinstance(render.meta, CanvasRenderMeta)
    assert render.meta.card_count == 5


async def test_view_batches_cards_once_and_preserves_missing_panes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = _make_service(tmp_path)
    view = _view_of(harness.document, "view-main")

    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID, GEO_ID)]
    assert get_calls == []
    assert isinstance(render.meta, ViewRenderMeta)
    assert len(render.meta.panes) == 3
    assert {pane.pane_id: pane.content_kind for pane in render.meta.panes} == {
        "table-pane": "missing",
        "tool-pane": "live-tool",
        "map-pane": "missing",
    }


async def test_view_does_not_fetch_or_render_orphaned_panes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = _make_service(tmp_path)
    view = _view_of(harness.document, "view-main")
    orphan = GraphPresentationViewPane(
        id="orphan-pane",
        source=GraphPresentationViewPaneSourceCard(
            kind="card",
            card_id="artifact-viewer-card3",
        ),
    )
    view = view.model_copy(update={"panes": (*view.panes, orphan)})

    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID, GEO_ID)]
    assert get_calls == []
    assert isinstance(render.meta, ViewRenderMeta)
    assert "orphan-pane" not in {pane.pane_id for pane in render.meta.panes}


async def test_single_missing_card_uses_batch_and_keeps_title(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = _make_service(tmp_path)
    view = _view_of(harness.document, "view-main")

    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=_pane_of(view, "table-pane"),
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID,)]
    assert get_calls == []
    assert isinstance(render.meta, PaneRenderMeta)
    assert render.meta.title == "Card"
    assert render.meta.content_kind == "missing"
    assert render.meta.summary == "missing"


async def test_output_pane_keeps_instance_then_single_get_behavior(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = _make_service(tmp_path)
    await _seed_table(harness.uow, rows=5)
    view = _view_of(harness.document, "view-out")

    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=_pane_of(view, "out-pane"),
        width=320,
        height=256,
        instance_results=_FakeRuns({"a": _table_result()}),
    )

    assert many_calls == []
    assert get_calls == [(WORKSPACE_ID, TABLE_ID)]
    assert isinstance(render.meta, PaneRenderMeta)
    assert render.meta.title == "a · out"
    assert render.meta.content_kind == "table"


async def test_cancellation_propagates_and_releases_shared_slot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    slots = asyncio.Semaphore(1)
    harness = _make_service(tmp_path, slots=slots)
    started = asyncio.Event()
    blocked = asyncio.Event()

    async def blocking_canvas_spec(*args: object, **kwargs: object) -> None:
        started.set()
        await blocked.wait()

    monkeypatch.setattr(
        RenderResolution,
        "canvas_spec",
        blocking_canvas_spec,
    )
    task = asyncio.create_task(
        harness.service.render_canvas(
            access=OWNER_ACCESS,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            document=harness.document,
            width=320,
            height=256,
        )
    )
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not slots.locked()


async def test_budget_cancellation_never_becomes_render_error() -> None:
    slots = asyncio.Semaphore(1)
    budget = RenderBudget(slots=slots)
    started = asyncio.Event()
    blocked = asyncio.Event()

    async def work(slot: RenderSlot) -> None:
        started.set()
        await blocked.wait()

    task = asyncio.create_task(budget.guarded(work))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert not slots.locked()


def test_openapi_operation_ids_are_unchanged() -> None:
    app = FastAPI()
    app.include_router(renders_router, prefix="/v1")
    schema = app.openapi()
    graph = "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}"
    expected = {
        graph
        + "/render": "render_canvas_v1_workspaces__workspace_id__projects__project_id__graphs__graph_id__render_get",
        graph
        + "/views/{view_id}/render": "render_view_v1_workspaces__workspace_id__projects__project_id__graphs__graph_id__views__view_id__render_get",
        graph
        + "/views/{view_id}/panes/{pane_id}/render": "render_pane_v1_workspaces__workspace_id__projects__project_id__graphs__graph_id__views__view_id__panes__pane_id__render_get",
    }
    for path, operation_id in expected.items():
        assert schema["paths"][path]["get"]["operationId"] == operation_id


async def test_cancelled_draw_holds_its_slot_until_the_worker_finishes() -> None:
    from threading import Event

    started = asyncio.Event()
    finish = Event()
    loop = asyncio.get_running_loop()
    slots = asyncio.Semaphore(1)
    budget = RenderBudget(slots=slots)

    def draw_png() -> bytes:
        _ = loop.call_soon_threadsafe(started.set)
        _ = finish.wait()
        return b"render"

    async def work(slot: RenderSlot) -> bytes:
        return await slot.draw(draw_png)

    task = asyncio.create_task(budget.guarded(work))
    try:
        await started.wait()
        _ = task.cancel()
        with pytest.raises(asyncio.CancelledError):
            _ = await task
        assert slots.locked()
    finally:
        finish.set()
    async with slots:
        assert slots.locked()


@pytest.mark.parametrize("kind", ["image", "pdf"])
async def test_seeded_cards_share_one_metadata_query_per_render(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    from grafy_core.runtime.in_memory.artifacts import InMemoryArtifactRepository

    harness = _make_service(tmp_path)
    if kind == "image":
        artifact = await _seed_image(harness.uow, harness.storage)
    else:
        stream = BytesIO()
        Image.new("RGB", (72, 96), "blue").save(stream, format="PDF")
        stream.seek(0)
        stored = await harness.storage.save(
            SaveFileCommand(
                bucket="test",
                path="files/scan.pdf",
                stream=stream,
                content_type="application/pdf",
                metadata={},
            )
        )
        artifact = ArtifactObject(
            workspace_id=WORKSPACE_ID,
            artifact_type="file.pdf",
            schema_version=1,
            content_type="application/pdf",
            bucket=stored.bucket,
            object_key=stored.path,
            byte_size=stored.byte_size,
            sha256=stored.sha256,
        )
        await _add_artifact(harness.uow, artifact)

    view = _image_view()
    document = GraphDocument(
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-card3",
                    position=GraphPoint(x=0, y=0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=artifact.ref(),
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-copy",
                    position=GraphPoint(x=500, y=0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=artifact.ref(),
                ),
            ),
            views=(view,),
        )
    )
    get = InMemoryArtifactRepository.get
    get_many = InMemoryArtifactRepository.get_many
    single: list[UUID] = []
    batches: list[tuple[UUID, tuple[UUID, ...]]] = []

    async def tracked_get(
        self: InMemoryArtifactRepository,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        single.append(artifact_id)
        return await get(self, workspace_id, artifact_id)

    async def tracked_many(
        self: InMemoryArtifactRepository,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]:
        batches.append((workspace_id, tuple(artifact_ids)))
        return await get_many(self, workspace_id, artifact_ids)

    monkeypatch.setattr(InMemoryArtifactRepository, "get", tracked_get)
    monkeypatch.setattr(InMemoryArtifactRepository, "get_many", tracked_many)
    canvas = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        width=640,
        height=480,
    )
    assert isinstance(canvas.meta, CanvasRenderMeta)
    assert canvas.meta.card_count == 2
    assert batches == [(WORKSPACE_ID, (artifact.id,))]
    assert single == []

    rendered = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        width=640,
        height=480,
    )
    assert isinstance(rendered.meta, ViewRenderMeta)
    (pane,) = rendered.meta.panes
    assert pane.content_kind == kind
    assert pane.summary == "overview"
    assert batches == [(WORKSPACE_ID, (artifact.id,))] * 2
    assert single == []
