"""Tests for splitting large TIFF pages into mapped detection windows."""

from __future__ import annotations

from io import BytesIO
from typing import cast
from uuid import UUID, uuid4

import pytest
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import (
    ServiceCacheIdentity,
    TextBoxDetector,
    TextRegion,
    TiffPage,
)
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_plugin_map_toponyms.detection.detect_io import DetectInWindowsConfig
from grafy_plugin_map_toponyms.detection.legacy_windows import (
    DetectInWindowsInput,
    DetectTiffTextInWindowsNode,
    SplitTiffWindowsConfig,
    SplitTiffWindowsInput,
    SplitTiffWindowsNode,
)
from grafy_plugin_map_toponyms.detection.tiff_scan import (
    _plan,  # pyright: ignore[reportPrivateUsage]
)
from grafy_plugin_map_toponyms.detection.window_grid import WindowGridConfig
from grafy_plugin_map_toponyms.detection.window_types import (
    CORE_EDGE,
    MAX_READS,
    Window,
)
from grafy_workbench.implementation_identity import import_closure
from PIL import Image
from pydantic import ValidationError

SOURCE_REF = Ref[TiffFile](
    artifact_id=uuid4(),
    artifact_type="file.tiff",
    schema_version=1,
    content_hash="a" * 64,
)


def _png_bytes(image: Image.Image) -> bytes:
    buf = BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


async def _unused_read(*, col: int, row: int, width: int, height: int) -> bytes:
    raise AssertionError(f"unexpected read {(col, row, width, height)}")


async def test_split_whole_page_produces_grid_aligned_non_overlapping_windows() -> None:
    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(
            30_500,
            25_000,
            _unused_read,
            source_sha256="a" * 64,
            page=page,
        )

    node = SplitTiffWindowsNode(open_page)
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="split")
    config = SplitTiffWindowsConfig(tile_width=12_345, tile_height=12_000)

    output = await node.run(context, config, SplitTiffWindowsInput(tiff=SOURCE_REF))

    # 12,345 snaps down to 12,000 (multiple of 600).
    coords = [
        (item.window.col, item.window.row, item.window.width, item.window.height)
        for item in output.windows
    ]
    assert coords == [
        (0, 0, 12_000, 12_000),
        (12_000, 0, 12_000, 12_000),
        (24_000, 0, 6_500, 12_000),
        (0, 12_000, 12_000, 12_000),
        (12_000, 12_000, 12_000, 12_000),
        (24_000, 12_000, 6_500, 12_000),
        (0, 24_000, 12_000, 1_000),
        (12_000, 24_000, 12_000, 1_000),
        (24_000, 24_000, 6_500, 1_000),
    ]
    assert all(
        item.source == SOURCE_REF and item.regions == [] for item in output.windows
    )
    assert context.output_metadata == {
        "total_windows": 9,
        "kept_windows": 9,
        "skipped_empty_windows": 0,
    }


async def test_split_selected_area_never_exceeds_detector_read_limit() -> None:
    page = TiffPage(50_000, 50_000, _unused_read, source_sha256="b" * 64, page=0)

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(50_000, 50_000, _unused_read, source_sha256="b" * 64, page=page)

    node = SplitTiffWindowsNode(open_page)
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="split")
    # 19,200 x 19,200 = 32 x 32 = 1024 <= 1152; arbitrary unaligned selection offset.
    config = SplitTiffWindowsConfig(
        scope="Selected area",
        col=555,
        row=777,
        width=40_000,
        height=39_000,
        tile_width=19_200,
        tile_height=19_200,
    )

    output = await node.run(context, config, SplitTiffWindowsInput(tiff=SOURCE_REF))

    assert len(output.windows) == 9
    for item in output.windows:
        w = item.window
        reads = _plan(Window(w.col, w.row, w.width, w.height), page, single=False)
        assert len(reads) <= MAX_READS


async def test_split_skips_fully_transparent_windows_using_overview_alpha() -> None:
    overview = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
    # Paint only the top-left quadrant (0..49, 0..49) opaque.
    for y in range(40):
        for x in range(40):
            overview.putpixel((x, y), (200, 180, 160, 255))
    overview_png = _png_bytes(overview)

    async def read_thumb(*, edge: int) -> bytes:
        assert edge == 1024
        return overview_png

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(
            24_000,
            24_000,
            _unused_read,
            source_sha256="c" * 64,
            page=page,
            read_thumbnail=read_thumb,
        )

    node = SplitTiffWindowsNode(open_page)
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="split")
    output = await node.run(
        context,
        SplitTiffWindowsConfig(tile_width=12_000, tile_height=12_000, skip_empty=True),
        SplitTiffWindowsInput(tiff=SOURCE_REF),
    )

    assert [
        (item.window.col, item.window.row, item.window.width, item.window.height)
        for item in output.windows
    ] == [(0, 0, 12_000, 12_000)]
    assert context.output_metadata == {
        "total_windows": 4,
        "kept_windows": 1,
        "skipped_empty_windows": 3,
    }

    # With skip_empty=False all 4 windows stay.
    keep_all = await node.run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="split-all"),
        SplitTiffWindowsConfig(tile_width=12_000, tile_height=12_000, skip_empty=False),
        SplitTiffWindowsInput(tiff=SOURCE_REF),
    )
    assert len(keep_all.windows) == 4


async def test_split_skips_spatially_masked_windows_with_opaque_overview() -> None:
    opaque = _png_bytes(Image.new("RGBA", (100, 100), (200, 180, 160, 255)))

    async def read_thumb(*, edge: int) -> bytes:
        assert edge == 1024
        return opaque

    def window_is_empty(*, col: int, row: int, width: int, height: int) -> bool:
        del row, width, height
        return col >= 12_000

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(
            24_000,
            24_000,
            _unused_read,
            source_sha256="c" * 64,
            page=page,
            read_thumbnail=read_thumb,
            window_is_empty=window_is_empty,
        )

    node = SplitTiffWindowsNode(open_page)
    output = await node.run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="split-spatial"),
        SplitTiffWindowsConfig(tile_width=12_000, tile_height=12_000, skip_empty=True),
        SplitTiffWindowsInput(tiff=SOURCE_REF),
    )

    assert [
        (item.window.col, item.window.row, item.window.width, item.window.height)
        for item in output.windows
    ] == [(0, 0, 12_000, 12_000), (0, 12_000, 12_000, 12_000)]

    keep_all = await node.run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="split-spatial-all"),
        SplitTiffWindowsConfig(tile_width=12_000, tile_height=12_000, skip_empty=False),
        SplitTiffWindowsInput(tiff=SOURCE_REF),
    )
    assert len(keep_all.windows) == 4


async def test_split_errors_when_all_windows_are_empty() -> None:
    blank = _png_bytes(Image.new("RGBA", (64, 64), (0, 0, 0, 0)))

    async def read_thumb(*, edge: int) -> bytes:
        return blank

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(
            12_000,
            12_000,
            _unused_read,
            source_sha256="d" * 64,
            page=page,
            read_thumbnail=read_thumb,
        )

    with pytest.raises(UserFacingNodeError, match="empty"):
        await SplitTiffWindowsNode(open_page).run(
            NodeExecutionContext(workspace_id=uuid4(), node_id="split"),
            SplitTiffWindowsConfig(tile_width=6_000, tile_height=6_000),
            SplitTiffWindowsInput(tiff=SOURCE_REF),
        )


@pytest.mark.parametrize("config", [SplitTiffWindowsConfig, WindowGridConfig])
def test_split_config_rejects_window_exceeding_detector_read_limit(
    config: type[WindowGridConfig],
) -> None:
    with pytest.raises(ValidationError, match=str(MAX_READS)):
        config(tile_width=24_000, tile_height=24_000)


async def test_split_feeds_detect_in_windows_with_seam_dedup_and_transparent_skip() -> (
    None
):
    """Labels straddling a split boundary appear once, and blank PNG windows skip YOLO."""
    page_w, page_h = 2 * CORE_EDGE, CORE_EDGE  # 1200 x 600 -> 2 chunks of 600 x 600
    detector_calls: list[tuple[int, int]] = []
    # Full-page label centered at x=610 (inside right chunk, crossing x=600 boundary).
    seam_label = ("seam-town", 550, 260, 670, 300)

    async def read_window(*, col: int, row: int, width: int, height: int) -> bytes:
        # Leftmost pure-left area (not touching x >= 550) is transparent, right is opaque.
        img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        if col + width > 550:
            # Put an opaque pixel so the window is non-empty.
            img.putpixel((width - 1, height // 2), (10, 20, 30, 255))
            # Encode col/row in top-left pixel RGB for the fake detector below.
            img.putpixel((0, 0), (col // 10, row // 10, 0, 255))
        return _png_bytes(img)

    class SeamDetector(TextBoxDetector):
        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity("test.seam", "1")

        async def detect(
            self, png: bytes, *, width: int, height: int
        ) -> list[TextRegion]:
            with Image.open(BytesIO(png)) as img:
                r, g, _, _ = cast(tuple[int, int, int, int], img.getpixel((0, 0)))
                col, row = int(r) * 10, int(g) * 10
            detector_calls.append((col, row))
            text, left, top, right, bottom = seam_label
            x0, x1 = max(0, left - col), min(width, right - col)
            y0, y1 = max(0, top - row), min(height, bottom - row)
            if x0 < x1 and y0 < y1:
                return [
                    TextRegion(
                        text=text,
                        polygon=[(x0, y0), (x1, y0), (x1, y1), (x0, y1)],
                    )
                ]
            return []

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(page_w, page_h, read_window, source_sha256="e" * 64, page=page)

    split_out = await SplitTiffWindowsNode(open_page).run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="split"),
        SplitTiffWindowsConfig(tile_width=CORE_EDGE, tile_height=CORE_EDGE),
        SplitTiffWindowsInput(tiff=SOURCE_REF),
    )
    assert len(split_out.windows) == 2

    detect_node = DetectTiffTextInWindowsNode(open_page)
    all_detected: list[TextRegion] = []
    for ref_window in split_out.windows:
        out = await detect_node.run(
            NodeExecutionContext(workspace_id=uuid4(), node_id="detect"),
            DetectInWindowsConfig(strategy="Automatic"),
            DetectInWindowsInput(reference=ref_window, detector=SeamDetector()),
        )
        all_detected.extend(out.regions.regions)

    assert len(all_detected) == 1
    assert all_detected[0].text == "seam-town"
    assert all_detected[0].polygon == [(550, 260), (670, 260), (670, 300), (550, 300)]

    # Verify a 100%-transparent window does NOT call the detector at all.
    detector_calls.clear()
    blank_png = _png_bytes(Image.new("RGBA", (CORE_EDGE, CORE_EDGE), (0, 0, 0, 0)))

    async def blank_read(*, col: int, row: int, width: int, height: int) -> bytes:
        return blank_png

    async def open_blank_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        return TiffPage(
            CORE_EDGE, CORE_EDGE, blank_read, source_sha256="f" * 64, page=page
        )

    blank_out = await DetectTiffTextInWindowsNode(open_blank_page).run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="detect-blank"),
        DetectInWindowsConfig(strategy="Single crop"),
        DetectInWindowsInput(reference=split_out.windows[0], detector=SeamDetector()),
    )
    assert blank_out.regions.regions == []
    assert detector_calls == []


def test_split_window_import_closure_excludes_the_detector_scan() -> None:
    closure = import_closure("grafy_plugin_map_toponyms.detection.split_window")

    assert "grafy_plugin_map_toponyms.detection.window_types" in closure
    assert "grafy_plugin_map_toponyms.detection.tiff_scan" not in closure
