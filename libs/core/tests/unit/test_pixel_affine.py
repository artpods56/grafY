import pytest

from grafy_core.contracts.ocr import PixelAffine, shifted_pixel_affine

NORTH_UP: PixelAffine = (2.0, 0.0, 1000.0, 0.0, -2.0, 5000.0)
ROTATED: PixelAffine = (2.0, 0.5, 1000.0, 0.25, -2.0, 5000.0)


def _apply(affine: PixelAffine, col: float, row: float) -> tuple[float, float]:
    a, b, c, d, e, f = affine
    return (a * col + b * row + c, d * col + e * row + f)


def test_shift_moves_the_origin_and_keeps_scale_and_rotation() -> None:
    shifted = shifted_pixel_affine(ROTATED, col_offset=40, row_offset=30)

    assert shifted == (2.0, 0.5, 1095.0, 0.25, -2.0, 4950.0)


@pytest.mark.parametrize("affine", [NORTH_UP, ROTATED])
def test_shifted_pixels_land_on_the_same_map_position(affine: PixelAffine) -> None:
    shifted = shifted_pixel_affine(affine, col_offset=12.5, row_offset=-4)

    assert _apply(shifted, 3, 7) == _apply(affine, 15.5, 3)


def test_zero_offset_returns_the_same_affine() -> None:
    shifted = shifted_pixel_affine(ROTATED, col_offset=0, row_offset=0)

    assert shifted == ROTATED
