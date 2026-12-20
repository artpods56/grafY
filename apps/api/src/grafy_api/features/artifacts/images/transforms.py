"""Apply raster operations to decoded display tiles and native windows."""

from collections.abc import Mapping, Sequence
from io import BytesIO
from typing import Any, cast

from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.raster.transforms import (
    RasterTransform,
    RasterTransformStep,
    apply_raster_steps,
)
from PIL import Image

from grafy_api.ports.tiler import (
    TileExtension,
    WindowPlacement,
)

from grafy_api.features.artifacts.images.padding import assemble_padded_canvas

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _to_rgb_over_white(image: Image.Image) -> Image.Image:
    if "A" in image.getbands() or "transparency" in image.info:
        rgba = image.convert("RGBA")
        white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        return Image.alpha_composite(white, rgba).convert("RGB")
    if image.mode == "RGB":
        return image.copy()
    return image.convert("RGB")


def _extract_alpha(image: Image.Image) -> Image.Image | None:
    if "A" in image.getbands():
        return image.getchannel("A").copy()
    if "transparency" in image.info:
        return image.convert("RGBA").getchannel("A").copy()
    return None


def _is_alpha_empty(alpha: Image.Image | None) -> bool:
    if alpha is None:
        return False
    extrema = alpha.getextrema()
    _, maximum = cast(tuple[int, int], extrema)
    return maximum == 0


def is_png_fully_transparent(raw: bytes) -> bool:
    if not raw.startswith(_PNG_SIGNATURE):
        return False
    try:
        with Image.open(BytesIO(raw)) as opened:
            return _is_alpha_empty(_extract_alpha(opened))
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not decode the TIFF tile for raster transform"
        ) from None


def stitch_window_strips(
    strips: Sequence[tuple[int, int, bytes]],
    *,
    width: int,
    height: int,
) -> bytes:
    """Stitch abutting sub-window PNGs into one ``(width, height)`` PNG."""
    decoded: list[tuple[int, int, Image.Image]] = []
    has_alpha = False
    try:
        for offset_x, offset_y, raw in strips:
            with Image.open(BytesIO(raw)) as opened:
                if "A" in opened.getbands() or "transparency" in opened.info:
                    has_alpha = True
                    decoded.append((offset_x, offset_y, opened.convert("RGBA")))
                else:
                    decoded.append((offset_x, offset_y, opened.convert("RGB")))
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not decode the TIFF window for raster transform"
        ) from None

    mode = "RGBA" if has_alpha else "RGB"
    fill: tuple[int, ...] = (0, 0, 0, 0) if has_alpha else (255, 255, 255)
    canvas = Image.new(mode, (width, height), fill)
    for offset_x, offset_y, tile in decoded:
        chunk = tile.convert("RGBA") if has_alpha and tile.mode != "RGBA" else tile
        canvas.paste(chunk, (offset_x, offset_y))
    buf = BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()


def render_display_image(
    center_bytes: bytes,
    neighbors: Mapping[tuple[int, int], bytes],
    *,
    halo: int,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    scale: float,
    extension: TileExtension,
) -> bytes:
    try:
        with Image.open(BytesIO(center_bytes)) as opened:
            alpha = _extract_alpha(opened)
            if _is_alpha_empty(alpha):
                return center_bytes
            center_rgb = _to_rgb_over_white(opened)

        cw, ch = center_rgb.size
        if halo > 0:
            padded_w = cw + 2 * halo
            padded_h = ch + 2 * halo
            decoded_neighbors: dict[tuple[int, int], Image.Image] = {}
            for offset, raw_neighbor in neighbors.items():
                with Image.open(BytesIO(raw_neighbor)) as opened_neighbor:
                    decoded_neighbors[offset] = _to_rgb_over_white(opened_neighbor)
            canvas = assemble_padded_canvas(center_rgb, decoded_neighbors, halo=halo)
        else:
            padded_w, padded_h = cw, ch
            canvas = center_rgb
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not decode the TIFF image for raster transform"
        ) from None

    raw_buf = BytesIO()
    canvas.save(raw_buf, format="PNG")
    transformed_png = apply_raster_steps(
        raw_buf.getvalue(),
        steps,
        transforms,
        width=padded_w,
        height=padded_h,
        scale=scale,
    )

    try:
        with Image.open(BytesIO(transformed_png)) as transformed:
            cropped = (
                transformed.crop((halo, halo, halo + cw, halo + ch))
                if halo > 0
                else transformed.copy()
            )
            if alpha is not None and extension == "png":
                output = cropped.convert("RGBA")
                output.putalpha(alpha)
            else:
                output = cropped.convert("RGB")
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not encode the transformed TIFF image"
        ) from None

    out_buf = BytesIO()
    if extension == "jpg":
        output.convert("RGB").save(out_buf, format="JPEG", quality=90)
    else:
        output.save(out_buf, format="PNG")
    return out_buf.getvalue()


def transform_native_window(
    raw_png: bytes,
    *,
    read_width: int,
    read_height: int,
    crop_left: int,
    crop_top: int,
    crop_width: int,
    crop_height: int,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
) -> bytes:
    """Apply virtual-raster steps to a native window, preserving transparent skips."""
    target_alpha: Image.Image | None = None
    if raw_png.startswith(_PNG_SIGNATURE):
        try:
            with Image.open(BytesIO(raw_png)) as opened:
                alpha = _extract_alpha(opened)
                if alpha is not None:
                    target_alpha = (
                        alpha.crop(
                            (
                                crop_left,
                                crop_top,
                                crop_left + crop_width,
                                crop_top + crop_height,
                            )
                        )
                        if (
                            crop_left
                            or crop_top
                            or read_width != crop_width
                            or read_height != crop_height
                        )
                        else alpha
                    )
                    if _is_alpha_empty(target_alpha):
                        if (
                            crop_left == 0
                            and crop_top == 0
                            and read_width == crop_width
                            and read_height == crop_height
                        ):
                            return raw_png
                        cropped_empty = opened.crop(
                            (
                                crop_left,
                                crop_top,
                                crop_left + crop_width,
                                crop_top + crop_height,
                            )
                        )
                        buf = BytesIO()
                        cropped_empty.save(buf, format="PNG")
                        return buf.getvalue()
        except (OSError, Image.DecompressionBombError):
            raise UserFacingNodeError(
                "Could not decode the TIFF window for raster transform"
            ) from None

    transformed_png = apply_raster_steps(
        raw_png,
        steps,
        transforms,
        width=read_width,
        height=read_height,
        scale=1.0,
    )
    no_crop = (
        crop_left == 0
        and crop_top == 0
        and read_width == crop_width
        and read_height == crop_height
    )
    if target_alpha is None and no_crop:
        return transformed_png
    try:
        with Image.open(BytesIO(transformed_png)) as transformed:
            cropped = (
                transformed.crop(
                    (
                        crop_left,
                        crop_top,
                        crop_left + crop_width,
                        crop_top + crop_height,
                    )
                )
                if not no_crop
                else transformed.copy()
            )
            if target_alpha is not None:
                output = cropped.convert("RGBA")
                output.putalpha(target_alpha)
            else:
                output = cropped
            buf = BytesIO()
            output.save(buf, format="PNG")
            return buf.getvalue()
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not encode the transformed TIFF window"
        ) from None


def shift_placement(
    placement: WindowPlacement,
    *,
    col: int,
    row: int,
    width: int,
    height: int,
    pad_left: int,
    pad_top: int,
) -> WindowPlacement:
    if pad_left == 0 and pad_top == 0:
        return placement
    affine = placement.affine
    if affine is not None:
        a, b, c, d, e, f = affine
        affine = (
            a,
            b,
            a * pad_left + b * pad_top + c,
            d,
            e,
            d * pad_left + e * pad_top + f,
        )
    return WindowPlacement(
        col=col,
        row=row,
        width=width,
        height=height,
        affine=affine,
        crs=placement.crs,
    )
