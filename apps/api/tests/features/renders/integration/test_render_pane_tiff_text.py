"""Headless pane rendering for TIFF text region artifacts."""

from pathlib import Path
from typing import cast
from uuid import UUID

import pytest
from grafy_api.adapters.wms import WmsTileClient
from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.availability import ArtifactAvailability
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.geo.service import ArtifactGeoService
from grafy_api.features.artifacts.geo.tiles import ArtifactGeoTileService
from grafy_api.features.artifacts.regions.service import ArtifactRegionService
from grafy_api.features.artifacts.regions.contracts import (
    InspectTiffRegionsRequest,
    InspectTiffRegionsResponse,
)
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.renders.models import PaneRenderMeta
from grafy_api.features.renders.service import HeadlessRenderService
from grafy_api.features.view_sessions.contracts import (
    ViewSessionImageViewport,
    ViewSessionItem,
    ViewSessionPanePatch,
    ViewSessionSelection,
)
from grafy_core.artifacts import ArtifactObject, ArtifactRef, JsonObject
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import (
    TIFF_RECOGNIZED_TEXT,
    TIFF_TEXT_REGIONS,
    TextReading,
    TextRegion,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPoint,
    GraphPresentationCard,
    GraphPresentationDocument,
    GraphPresentationView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceCard,
    GraphPresentationViewSplitLeaf,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.runtime.artifact_values import ArtifactValues, encode_inline_payload
from grafy_shared.config.tiler import TilerConfig
from grafy_storage import LocalFileObjectStore
from PIL import Image
from pydantic import HttpUrl, SecretStr

from apps.api.tests.features.artifacts.raster_support import USER, WS, Harness, make
from apps.api.tests.features.renders.integration.render_support import (
    decode,
    make_inspection,
    non_uniform,
    pane_of,
    view_of,
)
from apps.api.tests.features.renders.render_documents import (
    CARD_LAYOUT,
    GRAPH_ID,
    PROJECT_ID,
)

PAPER = (230, 220, 200)

TIFF_TEXT_ID = UUID("00000000-0000-4000-8000-0000000000f1")


def access(role: WorkspaceRole = WorkspaceRole.EDITOR) -> WorkspaceAccess:
    return WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(workspace_id=WS, user_id=USER, role=role),
    )


def polygon(x1: float, y1: float, x2: float, y2: float) -> list[tuple[float, float]]:
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]


def window(col: int, row: int, width: int, height: int) -> TiffPixelWindow:
    return TiffPixelWindow(page=0, col=col, row=row, width=width, height=height)


def tiff_ref(harness: Harness) -> Ref[TiffFile]:
    return Ref[TiffFile].model_validate(harness.tiff.ref().model_dump())


def raster_ref(artifact: ArtifactObject) -> Ref[VirtualRaster]:
    return Ref[VirtualRaster].model_validate(artifact.ref().model_dump())


async def store_regions(
    harness: Harness,
    payload: TiffTextRegions | TiffRecognizedText,
    *,
    artifact_id: UUID = TIFF_TEXT_ID,
) -> ArtifactObject:
    spec = (
        TIFF_RECOGNIZED_TEXT.spec
        if isinstance(payload, TiffRecognizedText)
        else TIFF_TEXT_REGIONS.spec
    )
    encoded = encode_inline_payload(cast(JsonObject, payload.model_dump(mode="json")))
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type=spec.key.id,
        schema_version=spec.key.schema_version,
        storage_backend="inline",
        content_type="application/json",
        inline_payload=encoded.inline_payload,
        byte_size=encoded.byte_size,
        sha256=encoded.sha256,
        id=artifact_id,
    )
    async with harness.uow:
        await harness.uow.artifacts.add(artifact)
        await harness.uow.commit()
    return artifact


def make_tiff_text_document(artifact_id: UUID, artifact_type: str) -> GraphDocument:
    pane = GraphPresentationViewPane(
        id="tiff-text-pane",
        source=GraphPresentationViewPaneSourceCard(
            kind="card", card_id="card-tiff-text"
        ),
    )
    view = GraphPresentationView(
        id="view-tiff-text",
        title="TIFF text",
        root=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="tiff-text-pane"),
        panes=(pane,),
    )
    return GraphDocument(
        nodes=(),
        edges=(),
        presentation=GraphPresentationDocument(
            cards=(
                GraphPresentationCard(
                    id="card-tiff-text",
                    position=GraphPoint(x=0.0, y=0.0),
                    layout=CARD_LAYOUT,
                    title="TIFF text",
                    artifact_ref=ArtifactRef(
                        artifact_id=artifact_id,
                        artifact_type=artifact_type,
                        schema_version=1,
                    ),
                ),
            ),
            links=(),
            annotations=(),
            views=(view,),
        ),
    )


def make_tiff_text_service(harness: Harness, workspace: Path) -> HeadlessRenderService:
    storage = LocalFileObjectStore(workspace)
    tiler_config = TilerConfig.model_construct(
        tiler_url=HttpUrl("http://tiler"),
        tiler_shared_key=SecretStr("k" * 64),
    )
    content = ArtifactContentService(harness.uow, storage)
    tables = ArtifactTableService(harness.uow, storage)
    availability = ArtifactAvailability(harness.uow)
    geo = ArtifactGeoService(
        harness.uow,
        storage,
        availability=availability,
        tiler=harness.tiler,
        tiler_config=tiler_config,
    )
    geo_tiles = ArtifactGeoTileService(
        harness.uow,
        storage,
        availability=availability,
        wms=WmsTileClient(),
        tiler=harness.tiler,
        tiler_config=tiler_config,
    )
    artifacts = (TIFF_TEXT_REGIONS, TIFF_RECOGNIZED_TEXT)
    authoring = ArtifactAuthoringService(
        harness.uow,
        storage,
        {(a.spec.key.id, a.spec.key.schema_version): a.spec for a in artifacts},
        ArtifactValues(
            artifacts,
            uow=harness.uow,
            storage=storage,
            bucket="artifacts",
            storage_backend="local",
        ),
        bucket="artifacts",
        storage_backend="local",
    )
    artifact_regions = ArtifactRegionService(
        harness.uow, source_views=harness.views, authoring=authoring
    )
    return HeadlessRenderService(
        content=content,
        tables=tables,
        geo=geo,
        geo_tiles=geo_tiles,
        source_views=harness.views,
        thumbnails=harness.thumbnails,
        artifact_regions=artifact_regions,
    )


# --- content_kind and basic rendering ---


async def test_tiff_text_regions_pane_renders_with_region_overlay(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[
                TextRegion(polygon=polygon(220, 120, 280, 160), text="Hello"),
                TextRegion(polygon=polygon(400, 300, 460, 340), text="World"),
            ],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert not meta.truncated
    assert meta.summary == "2 regions"
    assert non_uniform(decode(render.png))


async def test_tiff_recognized_text_pane_renders_with_region_overlay(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffRecognizedText(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[
                TiffRecognizedRegion(
                    polygon=polygon(220, 120, 280, 160),
                    text="N0wa",
                    score=0.5,
                    reading=TextReading(text="Nowa", confidence=0.9, model="trocr"),
                ),
            ],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_recognized_text")
    view = view_of(document, "view-tiff-text")

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert meta.summary == "1 region"
    assert non_uniform(decode(render.png))


# --- raster-first default ---


async def test_tiff_text_uses_raster_when_payload_has_one(tmp_path: Path) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            raster=raster_ref(harness.virtual),
            window=window(0, 0, 1200, 900),
            regions=[TextRegion(polygon=polygon(220, 120, 280, 160), text="Hi")],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert "raster" in meta.summary
    assert non_uniform(decode(render.png))


async def test_tiff_text_uses_source_when_payload_has_no_raster(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[TextRegion(polygon=polygon(220, 120, 280, 160), text="Hi")],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert "raster" not in meta.summary
    assert non_uniform(decode(render.png))


# --- selection highlighting ---


async def test_tiff_text_highlights_selected_regions(tmp_path: Path) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[
                TextRegion(polygon=polygon(220, 120, 280, 160), text="A"),
                TextRegion(polygon=polygon(400, 300, 460, 340), text="B"),
            ],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="tiff-text-pane",
                selection=ViewSessionSelection(
                    artifact_id=artifact.id,
                    items=(ViewSessionItem(kind="region", index=0),),
                ),
            ),
        ),
    )

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
        inspection=inspection,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert meta.selected_count == 1
    assert non_uniform(decode(render.png))


async def test_tiff_text_ignores_selection_with_wrong_artifact_id(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[TextRegion(polygon=polygon(220, 120, 280, 160), text="A")],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="tiff-text-pane",
                selection=ViewSessionSelection(
                    artifact_id=UUID("00000000-0000-4000-8000-0000000000ff"),
                    items=(ViewSessionItem(kind="region", index=0),),
                ),
            ),
        ),
    )

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
        inspection=inspection,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert non_uniform(decode(render.png))


async def test_tiff_text_highlights_selection_with_null_artifact_id(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[TextRegion(polygon=polygon(220, 120, 280, 160), text="A")],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="tiff-text-pane",
                selection=ViewSessionSelection(
                    artifact_id=None,
                    items=(ViewSessionItem(kind="region", index=0),),
                ),
            ),
        ),
    )

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
        inspection=inspection,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert meta.selected_count == 1
    assert non_uniform(decode(render.png))


# --- viewport handling ---


async def test_tiff_text_viewport_on_same_page_crops_to_viewport(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[
                TextRegion(polygon=polygon(220, 120, 280, 160), text="A"),
                TextRegion(polygon=polygon(800, 600, 860, 640), text="B"),
            ],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="tiff-text-pane",
                viewport=ViewSessionImageViewport(
                    kind="image", page=0, x=0.0, y=0.0, width=0.5, height=0.5
                ),
            ),
        ),
    )

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
        inspection=inspection,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert "region" in meta.summary
    assert non_uniform(decode(render.png))


async def test_tiff_text_viewport_on_another_page_falls_back_to_window(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[TextRegion(polygon=polygon(220, 120, 280, 160), text="A")],
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")
    inspection = make_inspection(
        view,
        patches=(
            ViewSessionPanePatch(
                pane_id="tiff-text-pane",
                viewport=ViewSessionImageViewport(
                    kind="image", page=1, x=0.0, y=0.0, width=0.5, height=0.5
                ),
            ),
        ),
    )

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
        inspection=inspection,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert "ignored" in meta.summary
    assert non_uniform(decode(render.png))


# --- failure handling ---


async def test_tiff_text_with_malformed_payload_falls_back_cleanly(
    tmp_path: Path,
) -> None:
    # Prepare
    page = Image.new("RGB", (1200, 900), PAPER)
    harness = await make(page, [], max_level=0)
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="ocr.tiff_text_regions",
        schema_version=1,
        storage_backend="inline",
        content_type="application/json",
        inline_payload=cast(JsonObject, {"invalid": "payload"}),
        id=TIFF_TEXT_ID,
    )
    async with harness.uow:
        await harness.uow.artifacts.add(artifact)
        await harness.uow.commit()
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")

    # Act
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
    )

    # Assert
    meta = cast(PaneRenderMeta, render.meta)
    assert meta.content_kind == "tiff_text"
    assert meta.summary == "unavailable"
    assert non_uniform(decode(render.png))


def record_inspections(
    monkeypatch: pytest.MonkeyPatch,
) -> list[InspectTiffRegionsRequest]:
    """The inspections the renderer asks for, which still run."""
    requests: list[InspectTiffRegionsRequest] = []
    inspect = ArtifactRegionService.inspect

    async def recording(
        self: ArtifactRegionService,
        access: WorkspaceAccess,
        artifact: UUID | ArtifactObject,
        request: InspectTiffRegionsRequest,
        *,
        allow_overview: bool = False,
    ) -> InspectTiffRegionsResponse:
        requests.append(request)
        return await inspect(
            self, access, artifact, request, allow_overview=allow_overview
        )

    monkeypatch.setattr(ArtifactRegionService, "inspect", recording)
    return requests


async def render_with_patch(
    tmp_path: Path, patch: ViewSessionPanePatch
) -> PaneRenderMeta:
    harness = await make(Image.new("RGB", (1200, 900), PAPER), [], max_level=0)
    artifact = await store_regions(
        harness,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[TextRegion(polygon=polygon(220, 120, 280, 160))] * 4,
        ),
    )
    service = make_tiff_text_service(harness, tmp_path)
    document = make_tiff_text_document(artifact.id, "ocr.tiff_text_regions")
    view = view_of(document, "view-tiff-text")
    render = await service.render_pane(
        access=access(),
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        pane=pane_of(view, "tiff-text-pane"),
        width=640,
        height=480,
        inspection=make_inspection(view, patches=(patch,)),
    )
    return cast(PaneRenderMeta, render.meta)


@pytest.mark.parametrize("item_id", ["region-3", "1"])
async def test_a_selected_index_outranks_the_item_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, item_id: str
) -> None:
    requests = record_inspections(monkeypatch)
    patch = ViewSessionPanePatch(
        pane_id="tiff-text-pane",
        selection=ViewSessionSelection(
            items=(ViewSessionItem(kind="region", index=3, id=item_id),)
        ),
    )

    _ = await render_with_patch(tmp_path, patch)

    assert [request.highlight_indices for request in requests] == [[3]]


async def test_a_viewport_at_the_far_edge_shows_the_last_pixel(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    requests = record_inspections(monkeypatch)
    patch = ViewSessionPanePatch(
        pane_id="tiff-text-pane",
        viewport=ViewSessionImageViewport(
            kind="image", page=0, x=0.9999, y=0.9999, width=0.0001, height=0.0001
        ),
    )

    meta = await render_with_patch(tmp_path, patch)

    assert [(r.x, r.y, r.width, r.height) for r in requests] == [(1199, 899, 1, 1)]
    assert meta.summary == "region 1199,899 1×1"
