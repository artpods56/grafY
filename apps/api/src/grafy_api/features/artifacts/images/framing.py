"""Which rectangle of a TIFF page a raster actually shows."""

import math

from grafy_core.raster.masks import CompiledPixelMask
from grafy_core.raster.windows import TiffPixelWindow

from grafy_api.ports.tiler import ImageFrame, ImageInfoResponse

_NOISE_PX = 1e-6


def _clip(
    left: int, top: int, right: int, bottom: int, area: ImageFrame
) -> ImageFrame | None:
    left, top = max(left, area.col), max(top, area.row)
    right = min(right, area.col + area.width)
    bottom = min(bottom, area.row + area.height)
    if right <= left or bottom <= top:
        return None
    return ImageFrame(col=left, row=top, width=right - left, height=bottom - top)


def page_frame(
    info: ImageInfoResponse,
    *,
    window: TiffPixelWindow | None,
    mask: CompiledPixelMask | None,
) -> tuple[ImageFrame | None, ImageFrame | None]:
    """Return ``(frame, extent)`` for one page."""
    extent: ImageFrame | None = ImageFrame(
        col=0, row=0, width=info.width, height=info.height
    )
    if mask is not None:
        bounds = mask.pixel_bounds
        extent = (
            None
            if bounds is None
            else _clip(
                math.floor(bounds[0] + _NOISE_PX),
                math.floor(bounds[1] + _NOISE_PX),
                math.ceil(bounds[2] - _NOISE_PX),
                math.ceil(bounds[3] - _NOISE_PX),
                extent,
            )
        )
    if window is None or extent is None:
        return extent, extent
    return _clip(
        window.col,
        window.row,
        window.col + window.width,
        window.row + window.height,
        extent,
    ), extent


def window_key(window: TiffPixelWindow | None) -> str:
    if window is None:
        return "-"
    return f"{window.page},{window.col},{window.row},{window.width},{window.height}"
