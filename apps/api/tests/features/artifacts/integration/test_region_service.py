"""Region inspection and patching over real source views and an in-memory tiler."""

import base64
from pathlib import Path
from typing import cast
from uuid import UUID, uuid4

import pytest
from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.errors import (
    InvalidRegionRequestError,
    RegionContentConflictError,
    RegionLimitExceededError,
)
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.artifacts.regions import service as region_service_module
from grafy_api.features.artifacts.regions.contracts import (
    AddRegionOp,
    AdjustRegionBoxOp,
    DeleteRegionOp,
    InspectTiffRegionsRequest,
    InspectTiffRegionsResponse,
    MergeRegionsOp,
    PatchTiffRegionsRequest,
    RegionPatchOp,
    SetRegionPolygonOp,
    SetRegionTextOp,
)
from grafy_api.features.artifacts.regions.drawing import (
    HIGHLIGHTED,
    TRANSCRIBED,
    UNTRANSCRIBED,
)
from grafy_api.features.artifacts.regions.service import (
    MAX_PATCHED_PAYLOAD_BYTES,
    ArtifactRegionService,
)
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.ports.tiler import ImageProxyError, TilerPort
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import (
    TIFF_RECOGNIZED_TEXT,
    TIFF_TEXT_REGIONS,
    PixelPolygon,
    TextReading,
    TextRegion,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import (
    ActorContext,
    CapabilityDeniedError,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.runtime.artifact_values import ArtifactValues, encode_inline_payload
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_shared.config.tiler import TilerConfig
from grafy_storage import LocalFileObjectStore
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    TIFF_SHA,
    USER,
    WS,
    Harness,
    grayscale,
    make,
    open_image,
    rgb,
)

PAPER = (230, 220, 200)
INK = (200, 20, 20)
type Box = tuple[int, int, int, int]


def access(role: WorkspaceRole = WorkspaceRole.EDITOR) -> WorkspaceAccess:
    return WorkspaceAccess(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        membership=WorkspaceMembership(workspace_id=WS, user_id=USER, role=role),
    )


def polygon(x1: float, y1: float, x2: float, y2: float) -> PixelPolygon:
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]


def window(col: int, row: int, width: int, height: int) -> TiffPixelWindow:
    return TiffPixelWindow(page=0, col=col, row=row, width=width, height=height)


def tiff_ref(harness: Harness) -> Ref[TiffFile]:
    return Ref[TiffFile].model_validate(harness.tiff.ref().model_dump())


def raster_ref(artifact: ArtifactObject) -> Ref[VirtualRaster]:
    return Ref[VirtualRaster].model_validate(artifact.ref().model_dump())


def picture(response: InspectTiffRegionsResponse) -> Image.Image:
    return open_image(base64.b64decode(response.png_base64, validate=True))


async def store(
    uow: InMemoryUnitOfWork,
    payload: TiffTextRegions | TiffRecognizedText,
    *,
    artifact_id: UUID | None = None,
    derived_from: UUID | None = None,
    workspace_id: UUID = WS,
) -> ArtifactObject:
    spec = (
        TIFF_RECOGNIZED_TEXT.spec
        if isinstance(payload, TiffRecognizedText)
        else TIFF_TEXT_REGIONS.spec
    )
    encoded = encode_inline_payload(cast(JsonObject, payload.model_dump(mode="json")))
    artifact = ArtifactObject(
        id=artifact_id or uuid4(),
        workspace_id=workspace_id,
        metadata=(
            {}
            if derived_from is None
            else {"derived_from_artifact_id": str(derived_from)}
        ),
        artifact_type=spec.key.id,
        schema_version=spec.key.schema_version,
        storage_backend="inline",
        content_type="application/json",
        inline_payload=encoded.inline_payload,
        byte_size=encoded.byte_size,
        sha256=encoded.sha256,
    )
    async with uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    return artifact


async def stored(uow: InMemoryUnitOfWork, artifact_id: UUID) -> ArtifactObject:
    async with uow:
        artifact = await uow.artifacts.get(WS, artifact_id)
    assert artifact is not None
    return artifact


async def count_text_regions(uow: InMemoryUnitOfWork) -> int:
    async with uow:
        return len(await uow.artifacts.list_by_type(WS, TIFF_TEXT_REGIONS.spec.key))


def region_service(
    harness: Harness,
    workspace: Path,
    *,
    views: ArtifactSourceViewService | None = None,
) -> ArtifactRegionService:
    storage = LocalFileObjectStore(workspace)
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
    return ArtifactRegionService(
        harness.uow, source_views=views or harness.views, authoring=authoring
    )


def views_without_tiler(harness: Harness, workspace: Path) -> ArtifactSourceViewService:
    images = ArtifactImageService(
        harness.uow, TilerConfig.model_construct(), cast(TilerPort, harness.tiler)
    )
    return ArtifactSourceViewService(
        harness.uow, LocalFileObjectStore(workspace), images
    )


# --- inspect ---


async def test_inspect_draws_regions_over_the_native_pixels(tmp_path: Path) -> None:
    page = Image.new("RGB", (1200, 900), PAPER)
    page.paste(INK, (300, 200, 310, 210))
    harness = await make(page, [], max_level=0)
    artifact = await store(
        harness.uow,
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
                TiffRecognizedRegion(polygon=polygon(320, 120, 380, 160), reading=None),
                TiffRecognizedRegion(polygon=polygon(380, 220, 460, 260), reading=None),
                TiffRecognizedRegion(polygon=polygon(700, 700, 760, 740), reading=None),
            ],
        ),
    )

    response = await region_service(harness, tmp_path).inspect(
        access(WorkspaceRole.VIEWER),
        artifact.id,
        InspectTiffRegionsRequest(
            x=200,
            y=100,
            width=200,
            height=200,
            show_grid=False,
            show_labels="none",
            highlight_indices=[2],
        ),
    )

    image = picture(response)
    assert image.size == (200, 200)
    assert rgb(image, 5, 5) == PAPER
    assert rgb(image, 105, 105) == INK
    assert rgb(image, 50, 20) == TRANSCRIBED
    assert rgb(image, 150, 20) == UNTRANSCRIBED
    assert rgb(image, 190, 120) == HIGHLIGHTED
    inspection = response.inspection
    assert inspection.crop.model_dump() == {
        "x": 200,
        "y": 100,
        "width": 200,
        "height": 200,
        "output_width": 200,
        "output_height": 200,
        "scale": 1.0,
    }
    assert [(r.index, r.clipped) for r in inspection.visible_regions] == [
        (0, False),
        (1, False),
        (2, True),
    ]
    first = inspection.visible_regions[0]
    assert (first.text, first.score) == ("N0wa", 0.5)
    assert (first.reading_text, first.reading_confidence, first.reading_model) == (
        "Nowa",
        0.9,
        "trocr",
    )
    assert first.bbox == (220.0, 120.0, 280.0, 160.0)
    assert inspection.total_regions == 4
    assert inspection.content_hash == artifact.sha256
    assert inspection.drawn_on == "source"
    assert inspection.detail == "native"
    assert not inspection.visible_truncated
    assert harness.tiler.windows[0][:4] == (200, 100, 200, 200)


async def test_a_crop_of_exactly_one_megapixel_is_read_natively(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (1200, 1100), PAPER), [], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness), window=window(0, 0, 1200, 1100), regions=[]
        ),
    )

    response = await region_service(harness, tmp_path).inspect(
        access(),
        artifact.id,
        InspectTiffRegionsRequest(x=100, y=100, width=1000, height=1000, max_edge=500),
    )

    assert picture(response).size == (500, 500)
    assert response.inspection.crop.scale == 0.5
    assert harness.tiler.windows[0][:4] == (100, 100, 1000, 1000)


async def test_an_explicit_crop_over_one_megapixel_needs_the_overview(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (1200, 1100), PAPER), [], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness), window=window(0, 0, 1200, 1100), regions=[]
        ),
    )
    service = region_service(harness, tmp_path)
    request = InspectTiffRegionsRequest(x=0, y=0, width=1001, height=1000)

    with pytest.raises(RegionLimitExceededError, match="at most 1000000 pixels"):
        await service.inspect(access(), artifact.id, request)
    reads_after_refusal = len(harness.tiler.info_pages)
    allowed = await service.inspect(access(), artifact.id, request, allow_overview=True)

    assert reads_after_refusal == 0
    assert allowed.inspection.crop.width == 1001
    assert picture(allowed).size == (1001, 1000)
    assert harness.tiler.windows == []


async def test_a_large_default_window_is_cut_out_of_the_overview(
    tmp_path: Path,
) -> None:
    # The page overview is 1024 x 768, so one of its pixels covers about four.
    page = Image.new("RGB", (4000, 3000), PAPER)
    page.paste(INK, (2000, 1000, 3000, 2000))
    harness = await make(page, [], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(1000, 500, 2400, 2000),
            regions=[TextRegion(polygon=polygon(1200, 700, 1600, 900))],
        ),
    )

    response = await region_service(harness, tmp_path).inspect(
        access(),
        artifact.id,
        InspectTiffRegionsRequest(show_grid=False, show_labels="none"),
    )

    image = picture(response)
    crop = response.inspection.crop
    assert (crop.x, crop.y, crop.width, crop.height) == (1000, 500, 2400, 2000)
    assert image.size == (crop.output_width, crop.output_height) == (1024, 853)
    assert crop.scale == pytest.approx(1024 / 2400)  # pyright: ignore[reportUnknownMemberType]
    assert response.inspection.detail == "overview"

    def native(x: int, y: int) -> tuple[int, int, int]:
        return rgb(image, int((x - 1000) * crop.scale), int((y - 500) * crop.scale))

    assert native(1970, 1500) == native(3030, 1500) == PAPER
    assert native(2500, 970) == native(2500, 2030) == PAPER
    assert native(2030, 1030) == native(2970, 1970) == INK
    assert native(1400, 700) == UNTRANSCRIBED
    assert harness.tiler.windows == []
    tiles = response.inspection.suggested_tiles
    assert [(t.x, t.y, t.width, t.height) for t in tiles] == [(1000, 500, 1000, 1000)]


async def test_focus_pads_the_regions_and_stays_on_the_page(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (1200, 900), PAPER), [], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[
                TextRegion(polygon=polygon(10.5, 20.5, 60.5, 40.5)),
                TextRegion(polygon=polygon(100, 100, 150.2, 120)),
                TextRegion(polygon=polygon(900, 700, 950, 720)),
            ],
        ),
    )

    response = await region_service(harness, tmp_path).inspect(
        access(),
        artifact.id,
        InspectTiffRegionsRequest(focus_region_indices=[1, 0], focus_padding_px=50),
    )

    crop = response.inspection.crop
    assert (crop.x, crop.y, crop.width, crop.height) == (0, 0, 201, 170)


async def test_focus_on_distant_regions_falls_back_to_the_overview(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (3000, 2000), PAPER), [], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 3000, 2000),
            regions=[
                TextRegion(polygon=polygon(100, 100, 200, 120)),
                TextRegion(polygon=polygon(2700, 1700, 2800, 1720)),
            ],
        ),
    )

    response = await region_service(harness, tmp_path).inspect(
        access(),
        artifact.id,
        InspectTiffRegionsRequest(
            focus_region_indices=[0, 1], focus_padding_px=100, max_edge=512
        ),
    )

    crop = response.inspection.crop
    assert (crop.x, crop.y, crop.width, crop.height) == (0, 0, 2900, 1820)
    assert picture(response).size == (512, round(1820 * 512 / 2900))
    assert harness.tiler.windows == []


async def test_the_preprocessed_raster_is_drawn_on_request(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), INK), [grayscale()], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            raster=raster_ref(harness.virtual),
            window=window(0, 0, 300, 200),
            regions=[],
        ),
    )
    service = region_service(harness, tmp_path)

    source = await service.inspect(
        access(), artifact.id, InspectTiffRegionsRequest(show_grid=False)
    )
    raster = await service.inspect(
        access(),
        artifact.id,
        InspectTiffRegionsRequest(show_grid=False, use_preprocessed_raster=True),
    )

    assert source.inspection.drawn_on == "source"
    assert rgb(picture(source), 150, 100) == INK
    assert raster.inspection.drawn_on == "raster"
    assert len(set(rgb(picture(raster), 150, 100))) == 1


async def test_a_large_windowed_raster_is_cut_in_page_coordinates(
    tmp_path: Path,
) -> None:
    page = Image.new("RGB", (4000, 3000), (255, 255, 255))
    page.paste((0, 0, 0), (2000, 1000, 3000, 2000))
    harness = await make(page, [], max_level=0)
    shown = window(1000, 500, 2400, 2000)
    windowed = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=tiff_ref(harness), steps=[grayscale()], window=shown
            ).model_dump(mode="json"),
        ),
    )
    async with harness.uow as uow:
        await uow.artifacts.add(windowed)
        await uow.commit()
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            raster=raster_ref(windowed),
            window=shown,
            regions=[],
        ),
    )

    response = await region_service(harness, tmp_path).inspect(
        access(),
        artifact.id,
        InspectTiffRegionsRequest(show_grid=False, use_preprocessed_raster=True),
    )

    image = picture(response)
    scale = response.inspection.crop.scale
    outside = rgb(image, int(960 * scale), int(1000 * scale))
    inside = rgb(image, int(1040 * scale), int(1000 * scale))
    assert outside == (255, 255, 255)
    assert inside == (0, 0, 0)


async def test_a_crowded_crop_keeps_the_regions_the_caller_named(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))] * 230,
        ),
    )

    response = await region_service(harness, tmp_path).inspect(
        access(), artifact.id, InspectTiffRegionsRequest(highlight_indices=[225])
    )

    indices = [region.index for region in response.inspection.visible_regions]
    assert indices == [*range(199), 225]
    assert response.inspection.visible_truncated


@pytest.mark.parametrize(
    ("request_", "message"),
    [
        (InspectTiffRegionsRequest(focus_region_indices=[1]), "no region 1"),
        (InspectTiffRegionsRequest(highlight_indices=[1]), "no region 1"),
        (
            InspectTiffRegionsRequest(use_preprocessed_raster=True),
            "no preprocessed raster",
        ),
        (
            InspectTiffRegionsRequest(x=250, y=0, width=51, height=10),
            "outside the page",
        ),
    ],
)
async def test_inspect_refuses_what_the_artifact_does_not_hold(
    tmp_path: Path, request_: InspectTiffRegionsRequest, message: str
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    artifact = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )

    with pytest.raises(InvalidRegionRequestError, match=message):
        await region_service(harness, tmp_path).inspect(access(), artifact.id, request_)


async def test_inspect_refuses_an_artifact_without_text_regions(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)

    with pytest.raises(InvalidRegionRequestError, match="holds no TIFF text regions"):
        await region_service(harness, tmp_path).inspect(
            access(), harness.tiff.id, InspectTiffRegionsRequest()
        )


async def test_inspect_does_not_find_a_loaded_row_of_another_workspace(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    foreign = ArtifactObject(
        workspace_id=UUID(int=2),
        artifact_type=TIFF_TEXT_REGIONS.spec.key.id,
        schema_version=1,
        content_type="application/json",
    )

    with pytest.raises(NotFoundError):
        await region_service(harness, tmp_path).inspect(
            access(), foreign, InspectTiffRegionsRequest()
        )


# --- patch ---


async def test_a_text_patch_needs_no_tiler(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffRecognizedText(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[
                TiffRecognizedRegion(
                    polygon=polygon(10, 10, 60, 30),
                    text="N0wa",
                    score=0.5,
                    reading=TextReading(text="Nowa", confidence=0.9, model="trocr"),
                ),
                TiffRecognizedRegion(polygon=polygon(80, 10, 90, 30), reading=None),
                TiffRecognizedRegion(polygon=polygon(100, 10, 160, 30), reading=None),
            ],
        ),
    )
    service = region_service(
        harness, tmp_path, views=views_without_tiler(harness, tmp_path)
    )

    response = await service.patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            expected_content_hash=base.sha256,
            ops=[
                SetRegionTextOp(op="set_text", index=0, text=None),
                DeleteRegionOp(op="delete", index=1),
                SetRegionTextOp(op="set_text", index=2, text="Wólka"),
            ],
            note="Checked against the scan",
            title="Reviewed",
        ),
        authored_by="agent",
    )

    receipt = response.receipt
    assert response.preview is None
    assert response.preview_error is None
    assert receipt.index_map == [0, None, 1]
    assert receipt.derived_from_artifact_id == base.id
    created = await stored(harness.uow, receipt.artifact_id)
    assert created.sha256 == receipt.content_hash != base.sha256
    assert created.inline_payload is not None
    assert created.inline_payload["regions"] == [
        {
            "polygon": [[10.0, 10.0], [60.0, 10.0], [60.0, 30.0], [10.0, 30.0]],
            "text": "N0wa",
            "score": 0.5,
            "reading": None,
        },
        {
            "polygon": [[100.0, 10.0], [160.0, 10.0], [160.0, 30.0], [100.0, 30.0]],
            "text": None,
            "score": None,
            "reading": {"text": "Wólka", "confidence": None, "model": "agent-patch"},
        },
    ]
    assert created.metadata == {
        "authored_by": "agent",
        "authored_by_user_id": str(USER),
        "created_at": receipt.created_at.isoformat(),
        "title": "Reviewed",
        "derived_from_artifact_id": str(base.id),
        "region_patch": {
            "base_artifact_id": str(base.id),
            "op_counts": {"set_text": 2, "delete": 1},
            "index_map": [0, None, 1],
            "added_indices": [],
            "modified_indices": [0, 1],
            "deleted_base_indices": [1],
            "delete_reasons": {},
            "note": "Checked against the scan",
        },
    }
    unchanged = await stored(harness.uow, base.id)
    assert unchanged.sha256 == base.sha256


async def test_a_shape_patch_without_a_tiler_commits_nothing(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness), window=window(0, 0, 300, 200), regions=[]
        ),
    )
    service = region_service(
        harness, tmp_path, views=views_without_tiler(harness, tmp_path)
    )

    with pytest.raises(ImageProxyError) as refused:
        await service.patch(
            access(),
            base.id,
            PatchTiffRegionsRequest(ops=[AddRegionOp(op="add", box=(0, 0, 50, 20))]),
            authored_by="user",
        )

    assert refused.value.status == 501
    assert await count_text_regions(harness.uow) == 1


async def test_a_preview_focuses_on_and_highlights_the_changes(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (1200, 900), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 1200, 900),
            regions=[
                TextRegion(polygon=polygon(50, 50, 100, 70)),
                TextRegion(polygon=polygon(500, 400, 550, 420)),
                TextRegion(polygon=polygon(560, 400, 610, 420)),
            ],
        ),
    )

    response = await region_service(harness, tmp_path).patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            ops=[
                MergeRegionsOp(op="merge", indices=[1, 2]),
                AddRegionOp(op="add", box=(500, 500, 560, 520)),
            ],
            preview_crop=InspectTiffRegionsRequest(
                focus_padding_px=100, show_grid=False, show_labels="none"
            ),
        ),
        authored_by="user",
    )

    assert response.preview_error is None
    assert response.preview is not None
    inspection = response.preview.inspection
    crop = inspection.crop
    assert inspection.artifact_id == response.receipt.artifact_id
    assert inspection.content_hash == response.receipt.content_hash
    assert (crop.x, crop.y, crop.width, crop.height) == (400, 300, 310, 320)
    assert [region.index for region in inspection.visible_regions] == [1, 2]
    image = picture(response.preview)
    assert rgb(image, 150, 100) == HIGHLIGHTED
    assert rgb(image, 130, 200) == HIGHLIGHTED


async def test_a_preview_keeps_the_crop_the_caller_chose(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )

    response = await region_service(harness, tmp_path).patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            ops=[SetRegionTextOp(op="set_text", index=0, text="Wola")],
            preview_crop=InspectTiffRegionsRequest(x=100, y=50, width=80, height=40),
        ),
        authored_by="user",
    )

    assert response.preview is not None
    crop = response.preview.inspection.crop
    assert (crop.x, crop.y, crop.width, crop.height) == (100, 50, 80, 40)


async def test_a_failed_preview_still_returns_the_receipt(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )
    harness.tiler.corrupt_body = b"not a picture"

    response = await region_service(harness, tmp_path).patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            ops=[AdjustRegionBoxOp(op="adjust", index=0, dx=5)],
            preview_crop=InspectTiffRegionsRequest(),
        ),
        authored_by="user",
    )

    assert response.preview is None
    assert response.preview_error == "Tiler returned an unreadable image"
    created = await stored(harness.uow, response.receipt.artifact_id)
    assert created.sha256 == response.receipt.content_hash


async def test_an_unexpected_preview_failure_is_reported_without_its_details(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )

    async def broken(*args: object, **kwargs: object) -> None:
        raise RuntimeError("internal path /srv/tiler")

    monkeypatch.setattr(harness.views, "region", broken)

    response = await region_service(harness, tmp_path).patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            ops=[SetRegionTextOp(op="set_text", index=0, text="Wola")],
            preview_crop=InspectTiffRegionsRequest(),
        ),
        authored_by="user",
    )

    assert response.preview_error == "The preview could not be rendered"
    assert response.receipt.modified_indices == [0]


@pytest.mark.parametrize(
    ("crop", "error"),
    [
        # Region 1 exists in the base but not in the patched artifact.
        (InspectTiffRegionsRequest(highlight_indices=[1]), InvalidRegionRequestError),
        (
            InspectTiffRegionsRequest(focus_region_indices=[1]),
            InvalidRegionRequestError,
        ),
        (
            InspectTiffRegionsRequest(use_preprocessed_raster=True),
            InvalidRegionRequestError,
        ),
        (
            InspectTiffRegionsRequest(x=0, y=0, width=1001, height=1000),
            RegionLimitExceededError,
        ),
        (
            InspectTiffRegionsRequest(x=290, y=0, width=20, height=10),
            InvalidRegionRequestError,
        ),
    ],
)
async def test_an_invalid_preview_is_refused_before_the_commit(
    tmp_path: Path, crop: InspectTiffRegionsRequest, error: type[Exception]
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[
                TextRegion(polygon=polygon(10, 10, 60, 30)),
                TextRegion(polygon=polygon(70, 10, 120, 30)),
            ],
        ),
    )

    with pytest.raises(error):
        await region_service(harness, tmp_path).patch(
            access(),
            base.id,
            PatchTiffRegionsRequest(
                ops=[MergeRegionsOp(op="merge", indices=[0, 1])], preview_crop=crop
            ),
            authored_by="user",
        )

    assert await count_text_regions(harness.uow) == 1


async def test_a_patched_payload_is_capped_in_bytes(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    # Two bytes a letter: under the limit in characters, just under it in bytes.
    long_text = "ż" * (MAX_PATCHED_PAYLOAD_BYTES // 2 - 500)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[
                TextRegion(polygon=polygon(10, 10, 60, 30), text=long_text),
                TextRegion(polygon=polygon(70, 10, 120, 30)),
            ],
        ),
    )
    service = region_service(harness, tmp_path)

    fits = await service.patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            ops=[SetRegionTextOp(op="set_text", index=1, text="ż")]
        ),
        authored_by="user",
    )
    with pytest.raises(RegionLimitExceededError, match="the limit is 4194304"):
        await service.patch(
            access(),
            base.id,
            PatchTiffRegionsRequest(
                ops=[SetRegionTextOp(op="set_text", index=1, text="ż" * 1024)]
            ),
            authored_by="user",
        )

    assert base.byte_size is not None
    assert base.byte_size < MAX_PATCHED_PAYLOAD_BYTES
    assert fits.receipt.total_regions == 2
    assert await count_text_regions(harness.uow) == 2


async def test_a_stale_content_hash_commits_nothing(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )

    with pytest.raises(RegionContentConflictError):
        await region_service(harness, tmp_path).patch(
            access(),
            base.id,
            PatchTiffRegionsRequest(
                expected_content_hash=TIFF_SHA,
                ops=[DeleteRegionOp(op="delete", index=0)],
            ),
            authored_by="user",
        )

    assert await count_text_regions(harness.uow) == 1


async def test_a_viewer_cannot_patch(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)

    with pytest.raises(CapabilityDeniedError):
        await region_service(harness, tmp_path).patch(
            access(WorkspaceRole.VIEWER),
            uuid4(),
            PatchTiffRegionsRequest(ops=[DeleteRegionOp(op="delete", index=0)]),
            authored_by="user",
        )


async def test_delete_reasons_are_kept_with_the_patched_artifact(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))] * 3,
        ),
    )

    response = await region_service(harness, tmp_path).patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            ops=[
                DeleteRegionOp(op="delete", index=0, reason="fold in the paper"),
                DeleteRegionOp(op="delete", index=1, reason=""),
                DeleteRegionOp(op="delete", index=2),
            ]
        ),
        authored_by="agent",
    )

    created = await stored(harness.uow, response.receipt.artifact_id)
    region_patch = cast(JsonObject, created.metadata["region_patch"])
    assert region_patch["delete_reasons"] == {"0": "fold in the paper"}


async def test_a_text_patch_refuses_a_preview_off_the_page_before_the_commit(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )

    with pytest.raises(InvalidRegionRequestError, match="outside the page"):
        await region_service(harness, tmp_path).patch(
            access(),
            base.id,
            PatchTiffRegionsRequest(
                ops=[SetRegionTextOp(op="set_text", index=0, text="Wola")],
                preview_crop=InspectTiffRegionsRequest(x=290, y=0, width=20, height=10),
            ),
            authored_by="user",
        )

    assert await count_text_regions(harness.uow) == 1


async def test_a_text_patch_with_a_preview_rectangle_needs_no_tiler(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )
    service = region_service(
        harness, tmp_path, views=views_without_tiler(harness, tmp_path)
    )

    response = await service.patch(
        access(),
        base.id,
        PatchTiffRegionsRequest(
            ops=[SetRegionTextOp(op="set_text", index=0, text="Wola")],
            preview_crop=InspectTiffRegionsRequest(x=0, y=0, width=80, height=40),
        ),
        authored_by="user",
    )

    assert response.preview is None
    assert response.preview_error is not None
    assert await count_text_regions(harness.uow) == 2


async def test_a_polygon_over_the_vertex_limit_commits_nothing(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    base = await store(
        harness.uow,
        TiffTextRegions(
            source=tiff_ref(harness),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )
    outline: PixelPolygon = [(10 + i % 100, 10 + i // 100) for i in range(513)]
    ops: list[RegionPatchOp] = [
        SetRegionPolygonOp(op="set_polygon", index=0, polygon=outline)
    ]

    with pytest.raises(InvalidRegionRequestError, match="at most 512 vertices"):
        await region_service(harness, tmp_path).patch(
            access(),
            base.id,
            PatchTiffRegionsRequest(ops=ops),
            authored_by="user",
        )

    assert await count_text_regions(harness.uow) == 1


async def artifact_naming_a_foreign_source(harness: Harness) -> ArtifactObject:
    """Regions in this Workspace whose source TIFF belongs to another one."""
    foreign = ArtifactObject(
        workspace_id=UUID(int=2),
        artifact_type=harness.tiff.artifact_type,
        schema_version=harness.tiff.schema_version,
        storage_backend=harness.tiff.storage_backend,
        content_type=harness.tiff.content_type,
        bucket=harness.tiff.bucket,
        object_key=harness.tiff.object_key,
        byte_size=harness.tiff.byte_size,
        sha256=harness.tiff.sha256,
    )
    async with harness.uow as uow:
        await uow.artifacts.add(foreign)
        await uow.commit()
    return await store(
        harness.uow,
        TiffTextRegions(
            source=Ref[TiffFile].model_validate(foreign.ref().model_dump()),
            window=window(0, 0, 300, 200),
            regions=[TextRegion(polygon=polygon(10, 10, 60, 30))],
        ),
    )


@pytest.mark.parametrize(
    "op",
    [
        pytest.param(None, id="inspect"),
        pytest.param(AdjustRegionBoxOp(op="adjust", index=0, dx=1), id="shape-patch"),
    ],
)
async def test_a_source_of_another_workspace_is_never_read(
    tmp_path: Path, op: AdjustRegionBoxOp | None
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    artifact = await artifact_naming_a_foreign_source(harness)
    service = region_service(harness, tmp_path)

    with pytest.raises(ImageProxyError) as refused:
        if op is None:
            await service.inspect(access(), artifact.id, InspectTiffRegionsRequest())
        else:
            await service.patch(
                access(),
                artifact.id,
                PatchTiffRegionsRequest(ops=[op]),
                authored_by="user",
            )

    assert refused.value.status == 404
    assert harness.tiler.info_pages == []
    assert await count_text_regions(harness.uow) == 1


async def test_a_text_patch_cannot_carry_a_foreign_source_into_a_new_artifact(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (300, 200), PAPER), [], max_level=0)
    artifact = await artifact_naming_a_foreign_source(harness)

    with pytest.raises(NotFoundError):
        await region_service(harness, tmp_path).patch(
            access(),
            artifact.id,
            PatchTiffRegionsRequest(
                ops=[SetRegionTextOp(op="set_text", index=0, text="Wola")]
            ),
            authored_by="user",
        )

    assert await count_text_regions(harness.uow) == 1


# --- diff lineage ---


def one_region(harness: Harness) -> TiffTextRegions:
    return TiffTextRegions(
        source=tiff_ref(harness),
        window=window(0, 0, 100, 100),
        regions=[TextRegion(polygon=polygon(10, 10, 40, 20), text="a")],
    )


async def test_origin_stops_at_an_ancestor_in_another_workspace(
    tmp_path: Path,
) -> None:
    harness = await make(Image.new("RGB", (100, 100), PAPER), [], max_level=0)
    payload = one_region(harness)
    foreign = await store(harness.uow, payload, workspace_id=uuid4())
    first = await store(harness.uow, payload, derived_from=foreign.id)
    second = await store(harness.uow, payload, derived_from=first.id)

    result = await region_service(harness, tmp_path).diff(
        access(WorkspaceRole.VIEWER), second.id, baseline="origin"
    )

    assert result.base_artifact_id == first.id


async def test_origin_ends_on_a_lineage_cycle(tmp_path: Path) -> None:
    harness = await make(Image.new("RGB", (100, 100), PAPER), [], max_level=0)
    payload = one_region(harness)
    first_id = uuid4()
    second = await store(harness.uow, payload, derived_from=first_id)
    _ = await store(harness.uow, payload, artifact_id=first_id, derived_from=second.id)

    result = await region_service(harness, tmp_path).diff(
        access(WorkspaceRole.VIEWER), second.id, baseline="origin"
    )

    assert result.base_artifact_id == first_id


async def test_origin_refuses_a_lineage_past_the_hop_cap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(region_service_module, "MAX_LINEAGE_HOPS", 2)
    harness = await make(Image.new("RGB", (100, 100), PAPER), [], max_level=0)
    payload = one_region(harness)
    latest = await store(harness.uow, payload)
    for _ in range(3):
        latest = await store(harness.uow, payload, derived_from=latest.id)
    service = region_service(harness, tmp_path)

    with pytest.raises(InvalidRegionRequestError, match="exceeds maximum depth"):
        await service.diff(access(WorkspaceRole.VIEWER), latest.id, baseline="origin")


async def test_origin_follows_a_lineage_as_long_as_the_hop_cap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(region_service_module, "MAX_LINEAGE_HOPS", 2)
    harness = await make(Image.new("RGB", (100, 100), PAPER), [], max_level=0)
    payload = one_region(harness)
    origin = await store(harness.uow, payload)
    middle = await store(harness.uow, payload, derived_from=origin.id)
    latest = await store(harness.uow, payload, derived_from=middle.id)

    result = await region_service(harness, tmp_path).diff(
        access(WorkspaceRole.VIEWER), latest.id, baseline="origin"
    )

    assert result.base_artifact_id == origin.id
