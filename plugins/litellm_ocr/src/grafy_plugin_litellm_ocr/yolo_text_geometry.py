"""Rotation helpers for optional multi-pass YOLO26-Text inference.

Mirrors the frozen experiment contracts in grafy-htr-27 results/two_pass_90 and
results/three_pass_45: 90° CCW via np.rot90-equivalent point maps, and +45° CCW
on a neutral-padded square canvas sized so the service's stride-aligned
inference side keeps the upright effective pixel scale.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import TypeAlias

from PIL import Image
from shapely import Polygon, STRtree
from shapely.geometry import box
from shapely.geometry.base import BaseGeometry
from shapely.validation import make_valid

Point: TypeAlias = tuple[float, float]
Quad: TypeAlias = tuple[Point, Point, Point, Point]

# Matches /opt/llm-stack/yolo-text/server.py.
YOLO_STRIDE = 32
MIN_INFERENCE_SIDE = 320
MAX_INFERENCE_SIDE = 2048
NEUTRAL_FILL_RGB = (114, 114, 114)
ANGLE_CCW_DEG = 45.0
PAD_FRAC_MIN = 0.05
MERGE_IOU = 0.3


def service_inference_side(width: int, height: int, scale: float) -> int:
    """Stride-aligned side the YOLO26-Text service will request from Ultralytics."""
    side = YOLO_STRIDE * math.ceil(max(width, height) * scale / YOLO_STRIDE)
    return min(MAX_INFERENCE_SIDE, max(MIN_INFERENCE_SIDE, side))


def min_padded_size(tile: int) -> int:
    return int(math.ceil(tile * math.sqrt(2.0)))


def padded_size(tile: int, imgsz: int, *, stride: int = YOLO_STRIDE) -> int:
    """Smallest S >= ceil(T√2) with exact scale and stride-aligned imgsz45."""
    minimum = min_padded_size(tile)
    size = minimum
    limit = minimum + max(tile, stride * tile)
    while size <= limit:
        if (imgsz * size) % tile == 0:
            imgsz45 = (imgsz * size) // tile
            if imgsz45 % stride == 0 and imgsz45 >= stride:
                return size
        size += 1
    raise RuntimeError(
        f"no stride-aligned padded size for tile={tile} imgsz={imgsz} stride={stride}"
    )


def effective_imgsz(tile: int, imgsz: int, canvas: int) -> int:
    if (imgsz * canvas) % tile != 0:
        raise RuntimeError(f"canvas {canvas} not exact for imgsz={imgsz} tile={tile}")
    imgsz45 = (imgsz * canvas) // tile
    if imgsz45 % YOLO_STRIDE != 0:
        raise RuntimeError(f"imgsz45={imgsz45} not multiple of {YOLO_STRIDE}")
    return imgsz45


def rot45_request_scale(
    width: int, height: int, scale: float
) -> tuple[float, int, int]:
    """Return (scale_45, canvas_side, imgsz45) matching upright effective scale."""
    tile = max(width, height)
    imgsz = service_inference_side(width, height, scale)
    canvas = padded_size(tile, imgsz)
    imgsz45 = effective_imgsz(tile, imgsz, canvas)
    if imgsz45 > MAX_INFERENCE_SIDE:
        raise ValueError(
            f"45° pass needs inference side {imgsz45} above the service limit "
            f"{MAX_INFERENCE_SIDE}"
        )
    scale_45 = imgsz45 / canvas
    if not 0.1 <= scale_45 <= 2.0:
        raise ValueError(
            f"45° pass needs scale {scale_45:.4f} outside the service range [0.1, 2.0]"
        )
    if service_inference_side(canvas, canvas, scale_45) != imgsz45:
        raise ValueError(
            "45° pass scale does not reproduce the intended inference side"
        )
    return scale_45, canvas, imgsz45


def rot90_ccw_image(image: Image.Image) -> Image.Image:
    return image.transpose(Image.Transpose.ROTATE_90)


def rot90_points(points: Sequence[Point], k: int, h: int, w: int) -> list[Point]:
    """Map pixel xy under np.rot90(..., k) with the same (h, w) before rotate."""
    k %= 4
    out: list[Point] = []
    for x, y in points:
        if k == 0:
            out.append((float(x), float(y)))
        elif k == 1:
            out.append((float(y), (w - 1) - float(x)))
        elif k == 2:
            out.append(((w - 1) - float(x), (h - 1) - float(y)))
        else:
            out.append(((h - 1) - float(y), float(x)))
    return out


def invert_rot90_points(
    points: Sequence[Point], k: int, h_src: int, w_src: int
) -> list[Point]:
    """Map points from the rotated image back into the pre-rotation frame."""
    k %= 4
    if k == 0:
        return [(float(x), float(y)) for x, y in points]
    if k == 1:
        return rot90_points(points, 3, w_src, h_src)
    if k == 2:
        return rot90_points(points, 2, h_src, w_src)
    return rot90_points(points, 1, w_src, h_src)


def _center(size: int) -> tuple[float, float]:
    c = (size - 1) / 2.0
    return c, c


def _rotation_matrix(
    size: int, angle_deg: float
) -> tuple[float, float, float, float, float, float]:
    """Forward 2×3 rotation about padded canvas centre (OpenCV getRotationMatrix2D)."""
    cx, cy = _center(size)
    rad = math.radians(angle_deg)
    cos_a = math.cos(rad)
    sin_a = math.sin(rad)
    return (
        cos_a,
        sin_a,
        (1.0 - cos_a) * cx - sin_a * cy,
        -sin_a,
        cos_a,
        sin_a * cx + (1.0 - cos_a) * cy,
    )


def transform_points(
    points: Sequence[Point], size: int, angle_deg: float
) -> list[Point]:
    a, b, c, d, e, f = _rotation_matrix(size, angle_deg)
    return [(a * x + b * y + c, d * x + e * y + f) for x, y in points]


def invert_rot45_points(
    points: Sequence[Point], size: int, offset_x: int, offset_y: int
) -> list[Point]:
    """Map points from rotated padded canvas into original window coordinates."""
    padded = transform_points(points, size, -ANGLE_CCW_DEG)
    return [(x - offset_x, y - offset_y) for x, y in padded]


def rot45_ccw_image(image: Image.Image, canvas: int) -> tuple[Image.Image, int, int]:
    """Pad the window into a neutral S×S canvas and rotate +45° CCW."""
    width, height = image.size
    if canvas < max(width, height):
        raise ValueError(f"canvas {canvas} smaller than window {width}x{height}")
    offset_x = (canvas - width) // 2
    offset_y = (canvas - height) // 2
    padded = Image.new("RGB", (canvas, canvas), NEUTRAL_FILL_RGB)
    padded.paste(image, (offset_x, offset_y))
    # PIL AFFINE maps destination → source; use the inverse of the forward +45° matrix.
    a, b, c, d, e, f = _rotation_matrix(canvas, -ANGLE_CCW_DEG)
    rotated = padded.transform(
        (canvas, canvas),
        Image.Transform.AFFINE,
        (a, b, c, d, e, f),
        resample=Image.Resampling.BILINEAR,
        fillcolor=NEUTRAL_FILL_RGB,
    )
    return rotated, offset_x, offset_y


def polygon_inside_window_fraction(
    polygon: Sequence[Point], width: int, height: int
) -> float:
    shape = make_valid(Polygon(polygon))
    if shape.is_empty or shape.area <= 0:
        return 0.0
    inter = shape.intersection(box(0.0, 0.0, float(width), float(height)))
    return float(inter.area / shape.area)


def is_padding_only(
    polygon: Sequence[Point], width: int, height: int, *, min_frac: float = PAD_FRAC_MIN
) -> bool:
    return polygon_inside_window_fraction(polygon, width, height) < min_frac


def clip_polygon_to_window(
    polygon: Sequence[Point], width: int, height: int
) -> list[Point]:
    return [
        (min(float(width), max(0.0, x)), min(float(height), max(0.0, y)))
        for x, y in polygon
    ]


def merge_detections(
    detections: Sequence[tuple[list[Point], float | None]],
    *,
    iou: float = MERGE_IOU,
) -> list[tuple[list[Point], float | None]]:
    """Score-ranked rotated-polygon IoU suppression within one window."""
    ranked = sorted(
        detections,
        key=lambda item: -(item[1] if item[1] is not None else -1.0),
    )
    shapes: list[BaseGeometry] = []
    usable: list[tuple[list[Point], float | None]] = []
    for polygon, score in ranked:
        shape = make_valid(Polygon(polygon))
        if shape.area > 0:
            shapes.append(shape)
            usable.append((list(polygon), score))
    if not shapes:
        return []
    tree = STRtree(shapes)
    suppressed: set[int] = set()
    kept: list[tuple[list[Point], float | None]] = []
    for index, shape in enumerate(shapes):
        if index in suppressed:
            continue
        kept.append(usable[index])
        for hit in tree.query(shape):
            other = int(hit)
            if other <= index or other in suppressed:
                continue
            inter = shape.intersection(shapes[other]).area
            union = shape.area + shapes[other].area - inter
            if union > 0 and inter / union >= iou:
                suppressed.add(other)
    return kept
