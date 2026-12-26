from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.contracts.ocr import (
    ServiceCacheIdentity,
    TextBoxDetector,
    TextRegion,
    TiffPage,
)
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import validate_config_ui_schema
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.raster.windows import TiffPixelWindow
from grafy_plugin_map_toponyms.detection.detect_window import (
    DetectInWindowsConfig,
    DetectWindowInput,
    DetectWindowNode,
)
from grafy_plugin_map_toponyms.detection.split_window import (
    SplitWindowInput,
    SplitWindowNode,
)
from grafy_plugin_map_toponyms.detection.window_grid import WindowGridConfig
from pydantic import ValidationError

SOURCE = Ref[TiffFile].from_key(artifact_id=UUID(int=1), key=TIFF_FILE.key)
RASTER = Ref[VirtualRaster].from_key(artifact_id=UUID(int=2), key=VIRTUAL_RASTER.key)
VALUE = VirtualRaster(
    source=SOURCE,
    window=TiffPixelWindow(page=3, col=500, row=100, width=800, height=1000),
)


async def unused(*, col: int, row: int, width: int, height: int) -> bytes:
    raise AssertionError("Unexpected pixel read")


class UnusedDetector(TextBoxDetector):
    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity("test", "1")

    async def detect(self, png: bytes, *, width: int, height: int) -> list[TextRegion]:
        raise AssertionError("Unexpected detector call")


async def test_split_retains_page_coordinates_and_filters_the_spatial_mask() -> None:
    def empty(*, col: int, row: int, width: int, height: int) -> bool:
        return col == 600

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        assert (artifact_id, page) == (RASTER.artifact_id, 3)
        return TiffPage(
            2000, 2000, unused, "a" * 64, page, source_ref=SOURCE, window_is_empty=empty
        )

    context = NodeExecutionContext(workspace_id=UUID(int=3))
    config = WindowGridConfig(tile_width=650, tile_height=600)

    output = await SplitWindowNode(open_page, AsyncMock(return_value=VALUE)).run(
        context, config, SplitWindowInput(window=RASTER)
    )

    assert [
        (v.window.col, v.window.row, v.window.width, v.window.height)
        for v in output.windows
        if v.window is not None
    ] == [
        (500, 100, 100, 500),
        (1200, 100, 100, 500),
        (500, 600, 100, 500),
        (1200, 600, 100, 500),
    ]
    for item in output.windows:
        assert (
            item.source == SOURCE and item.window is not None and item.window.page == 3
        )
        assert set(item.model_dump()) == {"window", "source", "steps", "masks"}
    assert context.output_metadata == {
        "total_windows": 6,
        "kept_windows": 4,
        "skipped_empty_windows": 2,
    }


@pytest.mark.parametrize("detect", [True, False])
@pytest.mark.parametrize(
    ("width", "root", "error"),
    [
        (1299, SOURCE, "beyond"),
        (2000, SOURCE.model_copy(update={"artifact_id": UUID(int=8)}), "source"),
    ],
)
async def test_invalid_page_is_rejected_before_reads(
    detect: bool, width: int, root: Ref[TiffFile] | None, error: str
) -> None:
    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(width, 2000, unused, "a" * 64, page, source_ref=root)

    context = NodeExecutionContext(workspace_id=UUID(int=3))

    with pytest.raises(UserFacingNodeError, match=error):
        if detect:
            await DetectWindowNode(open_page, AsyncMock(return_value=VALUE)).run(
                context,
                DetectInWindowsConfig(),
                DetectWindowInput(window=RASTER, detector=UnusedDetector()),
            )
        else:
            await SplitWindowNode(open_page, AsyncMock(return_value=VALUE)).run(
                context, WindowGridConfig(), SplitWindowInput(window=RASTER)
            )


async def test_single_crop_limit_applies_only_at_detection() -> None:
    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(2000, 2000, unused, "a" * 64, page)

    value = VirtualRaster(
        source=SOURCE,
        window=TiffPixelWindow(page=0, col=0, row=0, width=1000, height=1001),
    )
    inputs = DetectWindowInput(window=RASTER, detector=UnusedDetector())
    context = NodeExecutionContext(workspace_id=UUID(int=3))

    with pytest.raises(UserFacingNodeError, match="1,000,000"):
        await DetectWindowNode(open_page, AsyncMock(return_value=value)).run(
            context, DetectInWindowsConfig(strategy="Single crop"), inputs
        )


@pytest.mark.parametrize("edge", [599, 30001])
def test_split_edge_range(edge: int) -> None:
    with pytest.raises(ValidationError):
        WindowGridConfig(tile_width=edge, tile_height=600)


@pytest.mark.parametrize("ref", [SOURCE, RASTER])
async def test_raw_scan_is_split_on_page_zero(
    ref: Ref[TiffFile] | Ref[VirtualRaster],
) -> None:
    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        assert (artifact_id, page) == (ref.artifact_id, 0)
        return TiffPage(
            900,
            600,
            unused,
            "a" * 64,
            page,
            source_ref=SOURCE if ref == RASTER else None,
        )

    context = NodeExecutionContext(workspace_id=UUID(int=3))
    config = WindowGridConfig(tile_width=600, tile_height=600)

    output = await SplitWindowNode(
        open_page, AsyncMock(return_value=VirtualRaster(source=SOURCE))
    ).run(context, config, SplitWindowInput(window=ref))

    assert [item.window for item in output.windows] == [
        TiffPixelWindow(page=0, col=0, row=0, width=600, height=600),
        TiffPixelWindow(page=0, col=600, row=0, width=300, height=600),
    ]
    for item in output.windows:
        assert item.source == SOURCE
        assert not item.steps and not item.masks


@pytest.mark.parametrize("ref", [SOURCE, RASTER])
async def test_direct_detection_reads_page_zero(
    ref: Ref[TiffFile] | Ref[VirtualRaster],
) -> None:
    read = AsyncMock(return_value=b"crop")

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        assert (artifact_id, page) == (ref.artifact_id, 0)
        return TiffPage(
            900, 600, read, "a" * 64, page, source_ref=SOURCE if ref == RASTER else None
        )

    class Detector(UnusedDetector):
        async def detect(
            self, png: bytes, *, width: int, height: int
        ) -> list[TextRegion]:
            return []

    context = NodeExecutionContext(workspace_id=UUID(int=3))
    inputs = DetectWindowInput(window=ref, detector=Detector())

    result = await DetectWindowNode(
        open_page, AsyncMock(return_value=VirtualRaster(source=SOURCE))
    ).run(context, DetectInWindowsConfig(strategy="Single crop"), inputs)

    read.assert_awaited_once_with(col=0, row=0, width=900, height=600)
    assert result.regions.source == SOURCE
    assert result.regions.raster is None
    assert result.regions.window.model_dump() == dict(
        page=0, col=0, row=0, width=900, height=600
    )


def test_detector_settings_are_advanced_and_only_visible_for_automatic() -> None:
    config = DetectInWindowsConfig()
    assert (config.window_size, config.context_margin) == (1000, 200)
    schema = DetectInWindowsConfig.model_json_schema()
    assert not validate_config_ui_schema(schema, input_ports={"window", "detector"})
    for key in ("window_size", "context_margin"):
        field = schema["properties"][key]
        assert field["x-grafy-advanced"]
        assert field["x-grafy-visible-when"] == {"field": "strategy", "eq": "Automatic"}


@pytest.mark.parametrize(
    ("size", "margin"), [(768, 384), (768, 400), (1000, -1), (2049, 0), (255, 0)]
)
def test_invalid_automatic_grid(size: int, margin: int) -> None:
    with pytest.raises(ValidationError):
        DetectInWindowsConfig(window_size=size, context_margin=margin)


async def test_custom_detector_window_uses_page_grid_and_clips_at_edges() -> None:
    read = AsyncMock(return_value=b"tile")
    page = TiffPage(3000, 1080, read, "a" * 64, 0)

    class Detector(UnusedDetector):
        async def detect(
            self, png: bytes, *, width: int, height: int
        ) -> list[TextRegion]:
            return []

    await DetectWindowNode(AsyncMock(return_value=page)).run(
        NodeExecutionContext(workspace_id=UUID(int=3)),
        DetectInWindowsConfig(window_size=1536, context_margin=128),
        DetectWindowInput(window=SOURCE, detector=Detector()),
    )
    assert [c.kwargs for c in read.await_args_list] == [
        dict(col=0, row=0, width=1408, height=1080),
        dict(col=1152, row=0, width=1536, height=1080),
        dict(col=2432, row=0, width=568, height=1080),
    ]
