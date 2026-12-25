import pytest

from grafy_core.layout.sizes import card_size, pixels_to_cells


@pytest.mark.parametrize(
    ("artifact_type", "size"),
    [
        ("table.data", (20, 12)),
        ("geo.map_layer", (18, 14)),
        ("file.tiff", (16, 14)),
        ("image.virtual_raster", (16, 14)),
        ("scalar.integer", (10, 5)),
        ("scalar.text", (10, 5)),
        ("file.pdf", (8, 4)),
        ("text.document", (16, 12)),
        ("markdown.document", (16, 12)),
        ("vendor.unknown", (10, 6)),
        (None, (10, 6)),
    ],
)
def test_card_size_follows_the_artifact_type(
    artifact_type: str | None, size: tuple[int, int]
) -> None:
    assert card_size(artifact_type) == size


def test_viewer_decides_for_a_type_the_table_does_not_name() -> None:
    assert card_size("vendor.scores", "table") == (20, 12)


def test_image_card_reserves_its_tallest_shape() -> None:
    assert card_size("file.png", "image") == (10, 14)


@pytest.mark.parametrize(("pixels", "cells"), [(1, 1), (25, 1), (26, 2), (300, 12)])
def test_cells_cover_the_whole_length(pixels: float, cells: int) -> None:
    assert pixels_to_cells(pixels) == cells
