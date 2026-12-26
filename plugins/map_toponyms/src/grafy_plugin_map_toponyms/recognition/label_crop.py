"""Read the pixels for one TIFF polygon and prepare a single OCR line.

Straight polygons use a fast rigid deskew rotation. Curved text ribbons (low
solidity or a bent centerline) are rectified into a straight horizontal strip
via piecewise quadrilateral mesh warping along their medial rails so line-OCR
recognizers receive readable horizontal text.
"""

from io import BytesIO
from math import ceil, dist, floor
from typing import cast

from grafy_core.contracts.ocr import PixelPolygon, PixelPolyline, TiffPage
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.raster.polygons import (
    Point,
    RibbonRails,
    extract_ribbon_rails,
    measure_polygon,
    polygon_exterior,
)
from PIL import Image, ImageDraw, ImageFilter, ImageOps

CROP_MARGIN = 4
NATIVE_CROP_PIXEL_LIMIT = 1_000_000
_MAX_STITCH_READS = 64
_CURVE_RAIL_PAD = 2.0


def crop_pixels(polygon: PixelPolygon, *, margin: int = CROP_MARGIN) -> int:
    """What one read of this polygon costs the TIFF reader, in pixels.

    The reader crops the axis-aligned box around the polygon plus a margin, so a
    long polygon tilted off the axes costs much more than its own area: a label run
    of a few hundred pixels on each side is a million-pixel read.
    """

    xs, ys = zip(*polygon)
    width = ceil(max(xs)) - floor(min(xs)) + 2 * margin
    height = ceil(max(ys)) - floor(min(ys)) + 2 * margin
    return width * height


async def _read_window(
    page: TiffPage, *, col: int, row: int, width: int, height: int
) -> Image.Image:
    png = await page.read(col=col, row=row, width=width, height=height)
    with Image.open(BytesIO(png)) as source:
        return source.convert("RGBA")


async def _read_rect(
    page: TiffPage, *, col: int, row: int, width: int, height: int, where: str
) -> Image.Image:
    """The pixels of one page rectangle, in as many native reads as it takes.

    The tiler serves at most `NATIVE_CROP_PIXEL_LIMIT` pixels per window, and that
    bound belongs to it, so a longer label is read in full-width strips and pasted
    back into one image. The strips abut exactly: PNG is lossless and no strip
    overlaps another, so the assembled rectangle is the same pixels a single read
    would have returned and everything downstream cannot tell the difference.
    """

    if width * height <= NATIVE_CROP_PIXEL_LIMIT:
        return await _read_window(page, col=col, row=row, width=width, height=height)

    strip = NATIVE_CROP_PIXEL_LIMIT // height
    reads = ceil(width / strip) if strip >= 1 else 0
    if reads < 1 or reads > _MAX_STITCH_READS:
        raise UserFacingNodeError(
            f"{where} measures {width} x {height} = {width * height:,} pixels, which "
            f"cannot be assembled from reads of {NATIVE_CROP_PIXEL_LIMIT:,} pixels."
        )

    canvas = Image.new("RGBA", (width, height))
    for offset in range(0, width, strip):
        part = min(strip, width - offset)
        canvas.paste(
            await _read_window(
                page, col=col + offset, row=row, width=part, height=height
            ),
            (offset, 0),
        )
    return canvas


def _expand_rail_pair(
    top: Point, bottom: Point, *, col: int, row: int, pad: float
) -> tuple[Point, Point]:
    """Shift a top/bottom rail pair into crop pixels and pad slightly outward."""
    tx, ty = top[0] - col, top[1] - row
    bx, by = bottom[0] - col, bottom[1] - row
    dx, dy = bx - tx, by - ty
    span = dist((tx, ty), (bx, by))
    if span <= 1e-6 or pad <= 0.0:
        return (tx, ty), (bx, by)
    nx, ny = dx / span, dy / span
    return (tx - nx * pad, ty - ny * pad), (bx + nx * pad, by + ny * pad)


def _unwarp_curved_strip(
    masked: Image.Image, rails: RibbonRails, *, col: int, row: int
) -> Image.Image | None:
    """Rectify a curved text ribbon into a straight horizontal strip via PIL MESH."""
    if len(rails.centerline) < 2 or rails.arc_length < 1.0 or rails.thickness < 1.0:
        return None
    cumulative: list[float] = [0.0]
    for a, b in zip(rails.centerline, rails.centerline[1:], strict=False):
        cumulative.append(cumulative[-1] + dist(a, b))
    total_arc = cumulative[-1]
    if total_arc < 1.0:
        return None

    out_width = max(2, ceil(total_arc))
    out_height = max(2, ceil(rails.thickness + 2.0 * _CURVE_RAIL_PAD))

    # Bound the allocation before PIL creates the output, including pathological
    # inferred axes. Fall back to the masked rotation if the strip is unsafe.
    if out_width * out_height > 3200 * 640 or out_width > 12800 or out_height > 2560:
        return None
    local_top: list[Point] = []
    local_bottom: list[Point] = []
    for top, bottom in zip(rails.top_rail, rails.bottom_rail, strict=True):
        pt_t, pt_b = _expand_rail_pair(
            top, bottom, col=col, row=row, pad=_CURVE_RAIL_PAD
        )
        local_top.append(pt_t)
        local_bottom.append(pt_b)

    mesh: list[
        tuple[
            tuple[int, int, int, int],
            tuple[float, float, float, float, float, float, float, float],
        ]
    ] = []
    last_segment = len(rails.centerline) - 2
    for idx in range(len(rails.centerline) - 1):
        x0 = round(cumulative[idx] * out_width / total_arc)
        x1 = (
            out_width
            if idx == last_segment
            else round(cumulative[idx + 1] * out_width / total_arc)
        )
        if x1 <= x0:
            continue
        tl = local_top[idx]
        bl = local_bottom[idx]
        br = local_bottom[idx + 1]
        tr = local_top[idx + 1]
        # PIL MESH source quad order: upper-left, lower-left, lower-right, upper-right.
        mesh.append(
            (
                (x0, 0, x1, out_height),
                (tl[0], tl[1], bl[0], bl[1], br[0], br[1], tr[0], tr[1]),
            )
        )
    if not mesh:
        return None
    return masked.transform(
        (out_width, out_height),
        Image.Transform.MESH,
        cast(list[tuple[tuple[int, int, int, int], tuple[float, ...]]], mesh),
        resample=Image.Resampling.BICUBIC,
        fillcolor="white",
    )


async def read_label_crop(
    page: TiffPage,
    polygon: PixelPolygon,
    *,
    centerline: PixelPolyline | None = None,
    straighten_curves: bool = False,
) -> bytes | None:
    metrics = measure_polygon(polygon, centerline=centerline)
    if metrics is None:
        return None
    xs, ys = zip(*polygon)
    left, top, right, bottom = (
        floor(min(xs)),
        floor(min(ys)),
        ceil(max(xs)),
        ceil(max(ys)),
    )
    if right > page.width or bottom > page.height:
        raise UserFacingNodeError("A text polygon extends outside its source TIFF page")
    col, row = max(0, left - CROP_MARGIN), max(0, top - CROP_MARGIN)
    width = min(page.width, right + CROP_MARGIN) - col
    height = min(page.height, bottom + CROP_MARGIN) - row

    rgba = await _read_rect(
        page,
        col=col,
        row=row,
        width=width,
        height=height,
        where=f"A single label at x {left}-{right}, y {top}-{bottom}",
    )
    ring = polygon_exterior(metrics.shape)
    mask = Image.new("L", (width, height))
    ImageDraw.Draw(mask).polygon([(x - col, y - row) for x, y in ring], fill=255)
    mask = mask.filter(ImageFilter.MaxFilter(5))
    background = Image.new("RGBA", rgba.size, "white")
    pixels = Image.alpha_composite(background, rgba).convert("RGB")
    masked = Image.new("RGB", pixels.size, "white")
    masked.paste(pixels, mask=mask)

    crop_body: Image.Image | None = None
    if straighten_curves and metrics.is_curved:
        rails = extract_ribbon_rails(metrics.shape, centerline=centerline)
        if rails is not None:
            crop_body = _unwarp_curved_strip(masked, rails, col=col, row=row)

    if crop_body is None:
        angle = metrics.box.angle_deg
        if abs(angle) >= 0.5:
            masked = masked.rotate(
                angle, Image.Resampling.BICUBIC, expand=True, fillcolor="white"
            )
            mask = mask.rotate(angle, Image.Resampling.BICUBIC, expand=True)
        box = mask.getbbox()
        if box is None:
            return None
        crop_body = masked.crop(box)

    crop = ImageOps.expand(crop_body, border=CROP_MARGIN, fill="white")
    crop.thumbnail((3200, 640), Image.Resampling.LANCZOS)
    result = BytesIO()
    crop.save(result, format="PNG")
    return result.getvalue()
