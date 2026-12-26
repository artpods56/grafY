"""Page-aligned policy for splitting a scan into TIFF windows."""

from io import BytesIO
from math import ceil, floor
from typing import Self, cast

from grafy_core.artifacts import NodeConfig
from grafy_core.contracts.ocr import TiffPage
from grafy_core.nodes import NodeExecutionContext
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.raster.windows import TiffPixelWindow
from PIL import Image
from pydantic import Field, model_validator

from grafy_plugin_map_toponyms.detection.window_types import (
    CORE_EDGE,
    MAX_READS,
    Window,
)

_OVERVIEW_THUMBNAIL_EDGE = 1024
DEFAULT_SPLIT_EDGE = 12_000


def _aligned_step(edge: int) -> int:
    return max(CORE_EDGE, (edge // CORE_EDGE) * CORE_EDGE)


def _grid_boundaries(start: int, end: int, step: int) -> list[tuple[int, int]]:
    """Split [start, end) along multiples of ``step`` so no slice crosses a step line."""
    spans: list[tuple[int, int]] = []
    cursor = start
    while cursor < end:
        next_stop = min(end, ((cursor // step) + 1) * step)
        spans.append((cursor, next_stop - cursor))
        cursor = next_stop
    return spans


def _alpha_overview(png: bytes) -> Image.Image | None:
    try:
        with Image.open(BytesIO(png)) as overview:
            if "A" not in overview.getbands():
                return None
            return overview.getchannel("A").copy()
    except OSError:
        return None


def _window_has_opaque_pixels(
    alpha: Image.Image,
    *,
    page_width: int,
    page_height: int,
    col: int,
    row: int,
    width: int,
    height: int,
) -> bool:
    thumb_width, thumb_height = alpha.size
    left = max(0, floor(col * thumb_width / page_width) - 1)
    top = max(0, floor(row * thumb_height / page_height) - 1)
    right = min(thumb_width, ceil((col + width) * thumb_width / page_width) + 1)
    bottom = min(thumb_height, ceil((row + height) * thumb_height / page_height) + 1)
    if right <= left or bottom <= top:
        return True
    extrema = alpha.crop((left, top, right, bottom)).getextrema()
    _, maximum = cast(tuple[int, int], extrema)
    return maximum > 0


class WindowGridConfig(NodeConfig):
    tile_width: int = Field(
        default=DEFAULT_SPLIT_EDGE,
        ge=CORE_EDGE,
        le=30_000,
        title="Window width in pixels",
        description=(
            "Rounded down to a multiple of 600 px for the default detector grid. "
            "Smaller detector steps may require smaller split windows."
        ),
    )
    tile_height: int = Field(
        default=DEFAULT_SPLIT_EDGE,
        ge=CORE_EDGE,
        le=30_000,
        title="Window height in pixels",
        description=(
            "Rounded down to a multiple of 600 px for the default detector grid. "
            "Smaller detector steps may require smaller split windows."
        ),
    )
    skip_empty: bool = Field(
        default=True,
        title="Skip empty transparent windows",
        description=(
            "Inspect the page overview mask and drop windows whose pixels are "
            "completely transparent."
        ),
    )

    @model_validator(mode="after")
    def _within_detector_read_limit(self) -> Self:
        cols = _aligned_step(self.tile_width) // CORE_EDGE
        rows = _aligned_step(self.tile_height) // CORE_EDGE
        if cols * rows > MAX_READS:
            raise ValueError(
                f"Each split window would require up to {cols * rows} detector reads "
                f"(maximum is {MAX_READS}). Reduce window width or height."
            )
        return self


async def split_windows(
    context: NodeExecutionContext,
    page: TiffPage,
    area: Window,
    config: WindowGridConfig,
) -> list[TiffPixelWindow]:
    step_x = _aligned_step(config.tile_width)
    step_y = _aligned_step(config.tile_height)
    col_spans = _grid_boundaries(area.col, area.right, step_x)
    row_spans = _grid_boundaries(area.row, area.bottom, step_y)

    alpha: Image.Image | None = None
    if config.skip_empty and page.read_thumbnail is not None:
        overview_png = await page.read_thumbnail(edge=_OVERVIEW_THUMBNAIL_EDGE)
        alpha = _alpha_overview(overview_png)

    total_windows = len(col_spans) * len(row_spans)
    windows: list[TiffPixelWindow] = []
    skipped_empty = 0
    await context.progress(
        "Splitting TIFF into windows", current=0, total=total_windows
    )
    for row, height in row_spans:
        for col, width in col_spans:
            if config.skip_empty:
                if page.window_is_empty is not None and page.window_is_empty(
                    col=col, row=row, width=width, height=height
                ):
                    skipped_empty += 1
                    continue
                if alpha is not None and not _window_has_opaque_pixels(
                    alpha,
                    page_width=page.width,
                    page_height=page.height,
                    col=col,
                    row=row,
                    width=width,
                    height=height,
                ):
                    skipped_empty += 1
                    continue
            windows.append(
                TiffPixelWindow(
                    page=page.page, col=col, row=row, width=width, height=height
                )
            )
        await context.progress(
            "Splitting TIFF into windows",
            current=len(windows) + skipped_empty,
            total=total_windows,
        )

    if not windows:
        raise UserFacingNodeError(
            "All windows in this area are empty in the TIFF transparency "
            "or spatial mask."
        )

    context.output_metadata["total_windows"] = total_windows
    context.output_metadata["kept_windows"] = len(windows)
    context.output_metadata["skipped_empty_windows"] = skipped_empty
    return windows
