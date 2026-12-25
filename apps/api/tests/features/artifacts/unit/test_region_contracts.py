import pytest
from grafy_api.features.artifacts.regions.contracts import (
    AddRegionOp,
    InspectTiffRegionsRequest,
    PatchTiffRegionsRequest,
    TiffRegionCrop,
)
from pydantic import ValidationError

TRIANGLE = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0)]


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"x": 0, "y": 0, "width": 10, "height": 10},
        {"focus_region_indices": [0, 4]},
    ],
)
def test_inspect_accepts_one_way_to_choose_the_crop(payload: dict[str, object]) -> None:
    request = InspectTiffRegionsRequest.model_validate(payload)

    assert request.model_dump(exclude_unset=True) == payload


@pytest.mark.parametrize(
    "payload",
    [
        {"x": 0, "y": 0, "width": 10},
        {"x": 0, "y": 0, "width": 10, "height": 10, "focus_region_indices": [1]},
        {"x": 0, "focus_region_indices": [1]},
        {"focus_region_indices": []},
        {"focus_region_indices": [-1]},
        {"highlight_indices": [-1]},
        {"max_edge": 1025},
        {"unknown": 1},
    ],
)
def test_inspect_rejects_an_ambiguous_or_invalid_crop(
    payload: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        InspectTiffRegionsRequest.model_validate(payload)


@pytest.mark.parametrize(
    "op",
    [
        pytest.param({"index": 0}, id="missing-op"),
        pytest.param({"op": "set_text", "index": 0}, id="missing-text"),
        pytest.param({"op": "delete", "index": -1}, id="negative-index"),
        pytest.param({"op": "adjust", "index": 0, "dx": float("nan")}, id="nan"),
        pytest.param({"op": "merge", "indices": [1, 1]}, id="repeated-index"),
        pytest.param({"op": "merge", "indices": [1, -1]}, id="negative-merge"),
        pytest.param({"op": "split", "index": 0, "ratio": 0.1}, id="ratio-at-end"),
        pytest.param(
            {"op": "split", "index": 0, "texts": ["a" * 1025, None]}, id="long-text"
        ),
        pytest.param({"op": "add"}, id="no-shape"),
        pytest.param(
            {"op": "add", "polygon": TRIANGLE, "box": (0, 0, 1, 1)}, id="two-shapes"
        ),
        pytest.param(
            {"op": "add", "polygon": TRIANGLE, "angle_deg": 5}, id="turned-polygon"
        ),
        pytest.param({"op": "add", "box": (5, 0, 5, 9)}, id="flat-box"),
        pytest.param({"op": "add", "box": (0, 0, float("inf"), 9)}, id="infinite-box"),
    ],
)
def test_patch_rejects_an_invalid_operation(op: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        PatchTiffRegionsRequest.model_validate({"ops": [op]})


def test_patch_picks_the_operation_from_its_op() -> None:
    payload = {"ops": [{"op": "add", "box": [0, 0, 20, 10], "angle_deg": 15}]}

    request = PatchTiffRegionsRequest.model_validate(payload)

    assert request.ops == [AddRegionOp(op="add", box=(0, 0, 20, 10), angle_deg=15)]


@pytest.mark.parametrize("side", ["width", "height", "output_width", "output_height"])
def test_a_crop_has_no_empty_side(side: str) -> None:
    payload = {
        "x": 0,
        "y": 0,
        "width": 10,
        "height": 10,
        "output_width": 10,
        "output_height": 10,
        "scale": 1.0,
        side: 0,
    }

    with pytest.raises(ValidationError):
        TiffRegionCrop.model_validate(payload)
