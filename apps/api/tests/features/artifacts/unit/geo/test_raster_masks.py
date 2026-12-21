from __future__ import annotations

from grafy_api.features.artifacts.geo.raster_masks import apply_alpha_mask_to_image
from PIL import Image


def test_mask_preserves_partial_opacity_and_color_inside_polygon() -> None:
    source = Image.new("RGBA", (2, 1), (12, 34, 56, 128))
    alpha = Image.frombytes("L", (2, 1), bytes([255, 0]))
    result = apply_alpha_mask_to_image(source, alpha, fill=(90, 80, 70))
    assert result.getpixel((0, 0)) == (12, 34, 56, 128)
    assert result.getpixel((1, 0)) == (90, 80, 70, 0)
