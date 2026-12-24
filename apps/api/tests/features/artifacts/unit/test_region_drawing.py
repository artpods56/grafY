from io import BytesIO

import pytest
from grafy_api.features.artifacts.regions.contracts import (
    TiffRegionCrop,
    VisibleTiffRegion,
)
from grafy_api.features.artifacts.regions.drawing import (
    HIGHLIGHTED,
    TRANSCRIBED,
    UNTRANSCRIBED,
    draw_regions,
)
from PIL import Image, ImageChops
from PIL.Image import Image as PILImage

WHITE = (255, 255, 255)

# 800x600 native pixels from (1000, 2000), drawn at half size.
CROP = TiffRegionCrop(
    x=1000,
    y=2000,
    width=800,
    height=600,
    output_width=400,
    output_height=300,
    scale=0.5,
)


def picture(
    mode: str = "RGB",
    color: tuple[int, ...] = WHITE,
    size: tuple[int, int] = (400, 300),
) -> bytes:
    buffer = BytesIO()
    Image.new(mode, size, color).save(buffer, format="PNG")
    return buffer.getvalue()


def opened(png: bytes) -> PILImage:
    return Image.open(BytesIO(png))


def darkest(channel: PILImage) -> int:
    return next(value for value, count in enumerate(channel.histogram()) if count)


def region(
    index: int,
    box: tuple[float, float, float, float],
    *,
    text: str | None = None,
    reading_text: str | None = None,
) -> VisibleTiffRegion:
    x1, y1, x2, y2 = box
    return VisibleTiffRegion(
        index=index,
        bbox=box,
        polygon=[(x1, y1), (x2, y1), (x2, y2), (x1, y2)],
        text=text,
        score=None,
        reading_text=reading_text,
        reading_confidence=None,
        reading_model=None,
        clipped=False,
    )


@pytest.mark.parametrize(
    ("text", "reading_text", "highlights", "expected"),
    [
        pytest.param(None, None, frozenset[int](), UNTRANSCRIBED, id="no-text"),
        pytest.param(" ", "", frozenset[int](), UNTRANSCRIBED, id="blank-text"),
        pytest.param("a", None, frozenset[int](), TRANSCRIBED, id="own-text"),
        pytest.param(None, "a", frozenset[int](), TRANSCRIBED, id="reading"),
        pytest.param("a", "a", frozenset({7}), HIGHLIGHTED, id="highlighted"),
    ],
)
def test_outline_colour_shows_the_state_of_a_region(
    text: str | None,
    reading_text: str | None,
    highlights: frozenset[int],
    expected: tuple[int, int, int],
) -> None:
    # Native (1200, 2200)-(1600, 2400) lands on output (100, 100)-(300, 200).
    shown = region(7, (1200, 2200, 1600, 2400), text=text, reading_text=reading_text)

    png = draw_regions(
        picture(),
        CROP,
        [shown],
        highlights=highlights,
        show_grid=False,
        show_labels="none",
    )

    image = opened(png)
    assert image.format == "PNG"
    assert image.mode == "RGB"
    assert image.size == (400, 300)
    assert image.getpixel((200, 100)) == expected
    assert image.getpixel((300, 150)) == expected
    inside = image.getpixel((200, 150))
    assert inside not in (WHITE, expected)
    assert image.getpixel((50, 50)) == WHITE
    assert image.getpixel((350, 250)) == WHITE


def test_a_highlighted_region_stays_above_its_neighbour() -> None:
    first = region(0, (1200, 2200, 1600, 2400))
    second = region(1, (1200, 2200, 1600, 2400))

    png = draw_regions(
        picture(),
        CROP,
        [first, second],
        highlights={0},
        show_grid=False,
        show_labels="none",
    )

    assert opened(png).getpixel((200, 100)) == HIGHLIGHTED


def test_uneven_rounding_maps_each_axis_by_its_own_size() -> None:
    crop = TiffRegionCrop(
        x=0, y=0, width=3000, height=100, output_width=300, output_height=11, scale=0.1
    )
    shown = region(0, (0, 0, 3000, 50))

    png = draw_regions(
        picture(size=(300, 11)), crop, [shown], show_grid=False, show_labels="none"
    )

    image = opened(png)
    # 50 native rows are 5.5 output rows, so the bottom edge covers row 5.
    assert image.getpixel((150, 5)) == UNTRANSCRIBED
    assert image.getpixel((150, 9)) == WHITE


def test_grid_lines_sit_on_multiples_of_the_step_in_page_pixels() -> None:
    crop = CROP.model_copy(update={"x": 1050, "y": 2050})

    png = draw_regions(picture(), crop, [], show_labels="none")

    image = opened(png)
    # Half scale needs 200 native pixels between lines. The first are at 1200 and 2200.
    assert image.size == (400, 300)
    assert image.getpixel((75, 200)) != WHITE
    assert image.getpixel((175, 200)) != WHITE
    assert image.getpixel((125, 200)) == WHITE
    assert image.getpixel((250, 75)) != WHITE
    assert image.getpixel((250, 125)) == WHITE


def test_an_explicit_grid_step_replaces_the_automatic_one() -> None:
    png = draw_regions(picture(), CROP, [], grid_step_px=100, show_labels="none")

    image = opened(png)
    assert image.getpixel((50, 230)) != WHITE
    assert image.getpixel((75, 230)) == WHITE


def test_grid_numbers_are_drawn_inside_the_top_and_left_edges() -> None:
    png = draw_regions(picture(), CROP, [], show_labels="none")

    image = opened(png)
    # The dark backing starts beside the line at 1200 and below the line at 2200.
    beside_column = image.convert("L").crop((103, 2, 120, 12))
    below_row = image.convert("L").crop((2, 103, 20, 113))
    assert darkest(beside_column) < 120
    assert darkest(below_row) < 120


def test_labels_carry_cyrillic_text() -> None:
    shown = region(3, (1200, 2200, 1600, 2400), text="old", reading_text="Могилевъ")

    with_text = draw_regions(
        picture(), CROP, [shown], show_grid=False, show_labels="index_and_text"
    )
    index_only = draw_regions(
        picture(), CROP, [shown], show_grid=False, show_labels="index"
    )

    def badge_width(png: bytes) -> int:
        above_the_region = opened(png).crop((0, 0, 400, 95))
        blank = Image.new("RGB", above_the_region.size, WHITE)
        bounds = ImageChops.difference(above_the_region, blank).getbbox()
        assert bounds is not None
        assert bounds[0] == 100
        return bounds[2] - bounds[0]

    assert badge_width(with_text) > badge_width(index_only) + 30


def test_a_long_label_is_cut_to_the_same_badge_whatever_follows() -> None:
    first = region(3, (1200, 2200, 1600, 2400), text="a" * 24 + "bcd")
    second = region(3, (1200, 2200, 1600, 2400), text="a" * 24 + "z" * 500)

    first_png = draw_regions(picture(), CROP, [first], show_labels="index_and_text")
    second_png = draw_regions(picture(), CROP, [second], show_labels="index_and_text")

    assert first_png == second_png


def test_a_label_stays_visible_when_its_region_starts_outside_the_crop() -> None:
    shown = region(3, (900, 1900, 1100, 2100))

    png = draw_regions(picture(), CROP, [shown], show_grid=False)

    # The badge is nearly opaque, while the region's fill is mostly white.
    red, _, _ = opened(png).split()
    assert darkest(red.crop((0, 0, 20, 15))) < 100


def test_transparent_pixels_become_white() -> None:
    png = draw_regions(
        picture("RGBA", (0, 0, 0, 0)), CROP, [], show_grid=False, show_labels="none"
    )

    image = opened(png)
    assert image.mode == "RGB"
    assert image.getextrema() == ((255, 255), (255, 255), (255, 255))


def test_nothing_is_added_when_every_overlay_is_off() -> None:
    png = draw_regions(
        picture(color=(12, 140, 200)), CROP, [], show_grid=False, show_labels="none"
    )

    assert opened(png).getextrema() == ((12, 12), (140, 140), (200, 200))


def test_a_picture_that_does_not_match_its_crop_is_refused() -> None:
    with pytest.raises(ValueError, match="crop says 400x300"):
        draw_regions(picture(size=(10, 10)), CROP, [])
