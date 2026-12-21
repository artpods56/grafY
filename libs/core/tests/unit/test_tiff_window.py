from uuid import UUID

import pytest
from pydantic import ValidationError

from grafy_core.artifacts import ArtifactPreviewKind
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_core.raster.windows import TiffPixelWindow

SOURCE = Ref[TiffFile].from_key(
    artifact_id=UUID(int=1), key=TIFF_FILE.key, content_hash="a" * 64
)

AREA = TiffPixelWindow(page=1, col=10, row=20, width=12000, height=8000)


def test_large_window_round_trips_as_a_reference_backed_descriptor() -> None:
    value = VirtualRaster(source=SOURCE, window=AREA)

    restored = VirtualRaster.model_validate_json(value.model_dump_json())
    restored.validate_page(width=12010, height=8020, source_ref=SOURCE.plain())

    assert restored == value
    assert VIRTUAL_RASTER.bundle.format == "inline-json"
    assert VIRTUAL_RASTER.preview_kind == ArtifactPreviewKind.TIFF
    assert [(r.path, r.shape, r.target) for r in VIRTUAL_RASTER.references] == [
        (("source",), "one", TIFF_FILE.key),
    ]


@pytest.mark.parametrize(
    ("field", "bad"),
    [
        ("page", -1),
        ("col", -1),
        ("row", -1),
        ("width", 0),
        ("height", 0),
        ("width", 1.0),
        ("page", True),
        ("row", "3"),
        ("extra", 1),
    ],
)
def test_pixel_coordinates_are_strict(field: str, bad: object) -> None:
    payload = {**AREA.model_dump(), field: bad}

    with pytest.raises(ValidationError):
        TiffPixelWindow.model_validate(payload)


@pytest.mark.parametrize("field", ["page", "col", "row", "width", "height"])
def test_all_coordinates_are_required(field: str) -> None:
    payload = AREA.model_dump(exclude={field})

    with pytest.raises(ValidationError):
        TiffPixelWindow.model_validate(payload)


def test_reference_type_is_checked() -> None:
    payload = VirtualRaster(source=SOURCE, window=AREA).model_dump()
    payload["source"]["schema_version"] = 2

    with pytest.raises(ValidationError):
        VirtualRaster.model_validate(payload)


def test_window_has_no_regions_field() -> None:
    payload = VirtualRaster(source=SOURCE, window=AREA).model_dump()

    with pytest.raises(ValidationError):
        VirtualRaster.model_validate({**payload, "regions": []})


@pytest.mark.parametrize(("width", "height"), [(12009, 8020), (12010, 8019)])
def test_overrun_is_not_clipped(width: int, height: int) -> None:
    value = VirtualRaster(source=SOURCE, window=AREA)

    with pytest.raises(UserFacingNodeError, match="beyond"):
        value.validate_page(width=width, height=height, source_ref=None)


@pytest.mark.parametrize(
    "root",
    [
        SOURCE.model_copy(update={"artifact_id": UUID(int=3)}),
        SOURCE.model_copy(update={"content_hash": "b" * 64}),
    ],
)
def test_raster_requires_the_selected_root(root: Ref[TiffFile] | None) -> None:
    value = VirtualRaster(source=SOURCE, window=AREA)

    with pytest.raises(UserFacingNodeError, match="source"):
        value.validate_page(width=12010, height=8020, source_ref=root)


def test_existing_raster_without_window_still_decodes() -> None:
    payload: dict[str, object] = {
        "source": SOURCE.model_dump(),
        "steps": [],
        "masks": [],
    }

    raster = VirtualRaster.model_validate(payload)

    assert raster.window is None
