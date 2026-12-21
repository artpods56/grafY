from types import SimpleNamespace
from typing import cast

import pytest
from grafy_api.features.artifacts.images.framing import page_frame, window_key
from grafy_api.ports.tiler import ImageFrame, ImageInfoResponse
from grafy_core.raster.masks import CompiledPixelMask
from grafy_core.raster.windows import TiffPixelWindow

PAGE = ImageFrame(col=0, row=0, width=512, height=400)
INFO = ImageInfoResponse(
    width=512,
    height=400,
    page_count=2,
    has_alpha=False,
    tile_size=256,
    min_level=0,
    max_level=9,
    tile_format="jpg",
)
WINDOW = TiffPixelWindow(page=0, col=200, row=150, width=400, height=100)
MASK = cast(
    CompiledPixelMask,
    SimpleNamespace(pixel_bounds=(255.9999999, 100.2, 390.1, 200.0000001)),
)
EXTENT = ImageFrame(col=256, row=100, width=135, height=100)


@pytest.mark.parametrize(
    ("mask", "window", "frame", "extent"),
    [
        (None, None, PAGE, PAGE),
        (MASK, None, EXTENT, EXTENT),
        (None, WINDOW, ImageFrame(col=200, row=150, width=312, height=100), PAGE),
        (MASK, WINDOW, ImageFrame(col=256, row=150, width=135, height=50), EXTENT),
        (MASK, WINDOW.model_copy(update={"row": 200}), None, EXTENT),
        (SimpleNamespace(pixel_bounds=None), WINDOW, None, None),
        (SimpleNamespace(pixel_bounds=(512, 0, 600, 90)), None, None, None),
        (SimpleNamespace(pixel_bounds=(-1, -2, 520, 490)), None, PAGE, PAGE),
    ],
)
def test_intersects_the_page_mask_and_window(
    mask: CompiledPixelMask | None,
    window: TiffPixelWindow | None,
    frame: ImageFrame | None,
    extent: ImageFrame | None,
) -> None:
    result = page_frame(INFO, mask=mask, window=window)

    assert result == (frame, extent)


@pytest.mark.parametrize(
    ("window", "expected"), [(None, "-"), (WINDOW, "0,200,150,400,100")]
)
def test_window_identity(window: TiffPixelWindow | None, expected: str) -> None:
    key = window_key(window)

    assert key == expected
