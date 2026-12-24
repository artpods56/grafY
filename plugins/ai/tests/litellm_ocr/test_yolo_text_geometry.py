"""Geometry contracts for optional YOLO26 multi-pass inference."""

from __future__ import annotations

from grafy_plugin_ai.litellm_ocr.yolo_text_geometry import (
    YOLO_STRIDE,
    effective_imgsz,
    invert_rot45_points,
    invert_rot90_points,
    merge_detections,
    padded_size,
    rot45_request_scale,
    rot90_points,
    service_inference_side,
    transform_points,
)


def test_rot90_round_trip_on_nonsquare_window() -> None:
    h, w = 48, 64
    points = [(6.0, 8.0), (14.0, 8.0), (14.0, 40.0), (6.0, 40.0)]
    rotated = rot90_points(points, 1, h, w)
    restored = invert_rot90_points(rotated, 1, h, w)
    assert restored == points


def test_rot45_scale_matches_service_inference_side() -> None:
    width, height, scale = 1000, 1000, 0.5
    imgsz = service_inference_side(width, height, scale)
    assert imgsz % YOLO_STRIDE == 0
    scale_45, canvas, imgsz45 = rot45_request_scale(width, height, scale)
    assert canvas == padded_size(max(width, height), imgsz)
    assert imgsz45 == effective_imgsz(max(width, height), imgsz, canvas)
    assert abs(scale_45 - imgsz / max(width, height)) < 1e-12
    assert service_inference_side(canvas, canvas, scale_45) == imgsz45


def test_rot45_point_round_trip() -> None:
    tile = 64
    imgsz = service_inference_side(tile, tile, 0.5)
    canvas = padded_size(tile, imgsz)
    offset = (canvas - tile) // 2
    local = [(22.0, 46.0), (50.0, 46.0), (50.0, 54.0), (22.0, 54.0)]
    padded = [(x + offset, y + offset) for x, y in local]
    rotated = transform_points(padded, canvas, 45.0)
    restored = invert_rot45_points(rotated, canvas, offset, offset)
    for (x0, y0), (x1, y1) in zip(local, restored, strict=True):
        assert abs(x0 - x1) < 1e-9
        assert abs(y0 - y1) < 1e-9


def test_merge_keeps_higher_score_duplicate_and_unique() -> None:
    kept = merge_detections(
        [
            ([(0.0, 0.0), (10.0, 0.0), (10.0, 4.0), (0.0, 4.0)], 0.9),
            ([(0.5, 0.2), (10.2, 0.1), (10.1, 4.1), (0.2, 4.0)], 0.4),
            ([(20.0, 20.0), (30.0, 20.0), (30.0, 28.0), (20.0, 28.0)], 0.7),
        ]
    )
    assert [score for _, score in kept] == [0.9, 0.7]
