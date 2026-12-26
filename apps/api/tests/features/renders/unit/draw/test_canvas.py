"""Canvas drawing at overview scale."""

from grafy_api.features.renders.draw import canvas as canvas_draw
from grafy_api.features.renders.models import WorldBoundsResponse


def test_overview_keeps_tiny_cards_without_drawing_an_inverted_body() -> None:
    card = canvas_draw.CanvasCardSpec("tiny", "Map", None, 100, 100, 200, 150, None)
    bounds = WorldBoundsResponse(min_x=0, min_y=0, max_x=8000, max_y=5000)
    spec = canvas_draw.CanvasSpec(bounds, (), (card,), (), (), (), ())
    image = canvas_draw.draw_canvas(spec, 256, 256)
    assert image.size == (256, 256)
    assert image.getbbox() is not None
