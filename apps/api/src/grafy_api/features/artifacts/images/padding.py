"""Complete the halo around a tile using neighbours and the nearest edge."""

from collections.abc import Mapping

from PIL import Image


def _clamp_horizontal_fill(
    canvas: Image.Image,
    *,
    src_x: int,
    dst_x0: int,
    dst_x1: int,
    y0: int,
    y1: int,
) -> None:
    if dst_x1 <= dst_x0 or y1 <= y0:
        return
    col = canvas.crop((src_x, y0, src_x + 1, y1)).resize((dst_x1 - dst_x0, y1 - y0))
    canvas.paste(col, (dst_x0, y0))


def _clamp_vertical_fill(
    canvas: Image.Image,
    *,
    src_y: int,
    dst_y0: int,
    dst_y1: int,
    x0: int,
    x1: int,
) -> None:
    if dst_y1 <= dst_y0 or x1 <= x0:
        return
    row = canvas.crop((x0, src_y, x1, src_y + 1)).resize((x1 - x0, dst_y1 - dst_y0))
    canvas.paste(row, (x0, dst_y0))


def _fill_horizontal_band(
    canvas: Image.Image,
    *,
    left: Image.Image | None,
    right: Image.Image | None,
    y0: int,
    y1: int,
    cw: int,
    halo: int,
    from_bottom: bool,
) -> None:
    band_h = y1 - y0
    full_w = cw + 2 * halo
    if left is not None:
        take_w = min(halo, left.width)
        take_h = min(band_h, left.height)
        src_y0 = left.height - take_h if from_bottom else 0
        dst_y = y1 - take_h if from_bottom else y0
        strip = left.crop((left.width - take_w, src_y0, left.width, src_y0 + take_h))
        canvas.paste(strip, (halo - take_w, dst_y))
        _clamp_horizontal_fill(
            canvas,
            src_x=halo - take_w,
            dst_x0=0,
            dst_x1=halo - take_w,
            y0=dst_y,
            y1=dst_y + take_h,
        )
    else:
        _clamp_horizontal_fill(canvas, src_x=halo, dst_x0=0, dst_x1=halo, y0=y0, y1=y1)

    if right is not None:
        take_w = min(halo, right.width)
        take_h = min(band_h, right.height)
        src_y0 = right.height - take_h if from_bottom else 0
        dst_y = y1 - take_h if from_bottom else y0
        strip = right.crop((0, src_y0, take_w, src_y0 + take_h))
        canvas.paste(strip, (halo + cw, dst_y))
        _clamp_horizontal_fill(
            canvas,
            src_x=halo + cw + take_w - 1,
            dst_x0=halo + cw + take_w,
            dst_x1=full_w,
            y0=dst_y,
            y1=dst_y + take_h,
        )
    else:
        _clamp_horizontal_fill(
            canvas,
            src_x=halo + cw - 1,
            dst_x0=halo + cw,
            dst_x1=full_w,
            y0=y0,
            y1=y1,
        )


def assemble_padded_canvas(
    center: Image.Image,
    neighbors: Mapping[tuple[int, int], Image.Image],
    *,
    halo: int,
) -> Image.Image:
    """Build a ``(cw + 2*halo, ch + 2*halo)`` canvas matching full-frame edge clamping."""
    cw, ch = center.size
    full_w = cw + 2 * halo
    full_h = ch + 2 * halo
    canvas = Image.new("RGB", (full_w, full_h))
    canvas.paste(center, (halo, halo))

    # Middle band: center plus left/right neighbors (or edge clamping when absent).
    _fill_horizontal_band(
        canvas,
        left=neighbors.get((-1, 0)),
        right=neighbors.get((1, 0)),
        y0=halo,
        y1=halo + ch,
        cw=cw,
        halo=halo,
        from_bottom=False,
    )

    # Top band: either stitch the top row of neighbors or clamp the full middle top row.
    top = neighbors.get((0, -1))
    if top is None:
        _clamp_vertical_fill(canvas, src_y=halo, dst_y0=0, dst_y1=halo, x0=0, x1=full_w)
    else:
        take_h = min(halo, top.height)
        take_w = min(cw, top.width)
        canvas.paste(
            top.crop((0, top.height - take_h, take_w, top.height)),
            (halo, halo - take_h),
        )
        _fill_horizontal_band(
            canvas,
            left=neighbors.get((-1, -1)),
            right=neighbors.get((1, -1)),
            y0=halo - take_h,
            y1=halo,
            cw=cw,
            halo=halo,
            from_bottom=True,
        )
        _clamp_vertical_fill(
            canvas,
            src_y=halo - take_h,
            dst_y0=0,
            dst_y1=halo - take_h,
            x0=0,
            x1=full_w,
        )

    # Bottom band: either stitch the bottom row of neighbors or clamp the full middle bottom row.
    bottom = neighbors.get((0, 1))
    if bottom is None:
        _clamp_vertical_fill(
            canvas,
            src_y=halo + ch - 1,
            dst_y0=halo + ch,
            dst_y1=full_h,
            x0=0,
            x1=full_w,
        )
    else:
        take_h = min(halo, bottom.height)
        take_w = min(cw, bottom.width)
        canvas.paste(bottom.crop((0, 0, take_w, take_h)), (halo, halo + ch))
        _fill_horizontal_band(
            canvas,
            left=neighbors.get((-1, 1)),
            right=neighbors.get((1, 1)),
            y0=halo + ch,
            y1=halo + ch + take_h,
            cw=cw,
            halo=halo,
            from_bottom=False,
        )
        _clamp_vertical_fill(
            canvas,
            src_y=halo + ch + take_h - 1,
            dst_y0=halo + ch + take_h,
            dst_y1=full_h,
            x0=0,
            x1=full_w,
        )

    return canvas
