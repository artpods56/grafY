from math import cos, pi, sin
from typing import cast
from uuid import UUID

import pytest
from grafy_api.features.artifacts.errors import RegionLimitExceededError
from grafy_api.features.artifacts.regions import diff as diff_module
from grafy_api.features.artifacts.regions.contracts import TiffRegionDiffResponse
from grafy_api.features.artifacts.regions.diff import (
    PatchHop,
    compose_patch_metadata,
    compute_region_diff,
)
from grafy_core.artifacts import JsonObject
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import (
    PixelPolygon,
    TextReading,
    TextRegion,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)
from grafy_core.nodes.ports import Ref
from grafy_core.raster.windows import TiffPixelWindow

SOURCE = Ref[TiffFile](
    artifact_id="00000000-0000-0000-0000-000000000001",  # pyright: ignore[reportArgumentType]
    artifact_type="file.tiff",
    schema_version=1,
)
WINDOW = TiffPixelWindow(page=0, col=0, row=0, width=2000, height=2000)
BASE_ID = UUID("00000000-0000-0000-0000-00000000000a")
TARGET_ID = UUID("00000000-0000-0000-0000-00000000000b")


def box(x1: float, y1: float, x2: float, y2: float) -> PixelPolygon:
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]


def row(index: int) -> PixelPolygon:
    """A 100x20 box. Each index sits 100 pixels to the right of the one before."""
    return box(index * 100.0, 10.0, index * 100.0 + 100.0, 30.0)


def detected(*regions: TextRegion) -> TiffTextRegions:
    return TiffTextRegions(source=SOURCE, window=WINDOW, regions=list(regions))


def recognized(*regions: TiffRecognizedRegion) -> TiffRecognizedText:
    return TiffRecognizedText(source=SOURCE, window=WINDOW, regions=list(regions))


def reading(text: str, model: str = "trocr") -> TextReading:
    return TextReading(text=text, confidence=0.5, model=model)


def diff(
    base: TiffTextRegions | TiffRecognizedText,
    target: TiffTextRegions | TiffRecognizedText,
    *,
    target_metadata: JsonObject | None = None,
) -> TiffRegionDiffResponse:
    return compute_region_diff(
        base,
        target,
        base_artifact_id=BASE_ID,
        target_artifact_id=TARGET_ID,
        base_artifact_type=base.source.artifact_type,
        target_artifact_type=target.source.artifact_type,
        target_metadata=target_metadata or {},
    )


def assert_invariants(result: TiffRegionDiffResponse) -> None:
    """The summary counts must add up on every scenario."""
    summary = result.summary
    assert summary.base_total == summary.unchanged + summary.modified + summary.deleted
    assert summary.target_total == summary.unchanged + summary.modified + summary.added
    assert summary.added == len(result.added)
    assert summary.deleted == len(result.deleted)
    assert summary.modified == len(result.modified)


def patch_metadata(
    base_id: UUID,
    *,
    index_map: list[int | None] | str | None = None,
    op_counts: dict[str, int] | None = None,
    added_indices: list[int] | None = None,
    deleted_base_indices: list[int] | None = None,
    delete_reasons: dict[str, str] | None = None,
) -> JsonObject:
    meta: dict[str, object] = {"base_artifact_id": str(base_id)}
    if index_map is not None:
        meta["index_map"] = index_map
    if op_counts is not None:
        meta["op_counts"] = op_counts
    if added_indices is not None:
        meta["added_indices"] = added_indices
    if deleted_base_indices is not None:
        meta["deleted_base_indices"] = deleted_base_indices
    if delete_reasons is not None:
        meta["delete_reasons"] = delete_reasons
    return cast(JsonObject, {"region_patch": meta})


# --- Fast path with index_map ---


def test_fast_path_delete_with_reason() -> None:
    base = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
        TextRegion(polygon=row(2), text="c"),
    )
    target = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(2), text="c"),
    )
    metadata = patch_metadata(
        BASE_ID,
        index_map=[0, None, 1],
        op_counts={"delete": 1},
        delete_reasons={"1": "smudge"},
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.base_total == 3
    assert result.summary.target_total == 2
    assert result.summary.unchanged == 2
    assert result.summary.deleted == 1
    assert result.summary.modified == 0
    assert result.summary.added == 0
    assert len(result.deleted) == 1
    assert result.deleted[0].index == 1
    assert result.deleted[0].reason == "smudge"
    assert result.deleted[0].merged_into is None
    assert_invariants(result)


def test_fast_path_split() -> None:
    base = detected(TextRegion(polygon=row(0), text="hello world"))
    target = detected(
        TextRegion(polygon=box(0, 10, 40, 30), text="hello"),
        TextRegion(polygon=box(40, 10, 100, 30), text="world"),
    )
    metadata = patch_metadata(
        BASE_ID,
        index_map=[0],
        op_counts={"split": 1},
        added_indices=[1],
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.base_total == 1
    assert result.summary.target_total == 2
    assert result.summary.modified == 1
    assert result.summary.added == 1
    assert len(result.modified) == 1
    assert result.modified[0].base_index == 0
    assert result.modified[0].target_index == 0
    assert result.modified[0].geometry_changed is True
    assert result.modified[0].text_changed is True
    assert len(result.added) == 1
    assert result.added[0].index == 1
    assert_invariants(result)


def test_fast_path_add() -> None:
    base = detected(TextRegion(polygon=row(0), text="a"))
    target = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="new"),
    )
    metadata = patch_metadata(
        BASE_ID,
        index_map=[0],
        op_counts={"add": 1},
        added_indices=[1],
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.unchanged == 1
    assert result.summary.added == 1
    assert result.added[0].index == 1
    assert result.added[0].text == "new"
    assert_invariants(result)


def test_fast_path_adjust_geometry() -> None:
    base = detected(TextRegion(polygon=row(0), text="a"))
    target = detected(TextRegion(polygon=box(5, 10, 105, 30), text="a"))
    metadata = patch_metadata(
        BASE_ID,
        index_map=[0],
        op_counts={"adjust": 1},
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.modified == 1
    assert result.modified[0].geometry_changed is True
    assert result.modified[0].text_changed is False
    assert_invariants(result)


def test_fast_path_set_text() -> None:
    base = detected(TextRegion(polygon=row(0), text="old"))
    target = detected(TextRegion(polygon=row(0), text="new"))
    metadata = patch_metadata(
        BASE_ID,
        index_map=[0],
        op_counts={"set_text": 1},
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.modified == 1
    assert result.modified[0].geometry_changed is False
    assert result.modified[0].text_changed is True
    assert result.modified[0].base_text == "old"
    assert result.modified[0].target_text == "new"
    assert_invariants(result)


def test_fast_path_merge_with_merged_into() -> None:
    base = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
        TextRegion(polygon=row(2), text="c"),
    )
    target = detected(
        TextRegion(polygon=box(0, 10, 300, 30), text="a b c"),
    )
    metadata = patch_metadata(
        BASE_ID,
        index_map=[0, 0, 0],
        op_counts={"merge": 1},
        delete_reasons={"1": "merged away", "2": "merged away"},
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.base_total == 3
    assert result.summary.target_total == 1
    # Base 0 pairs with target 0 (modified: geometry+text changed).
    # Bases 1 and 2 are deleted with merged_into=0.
    assert result.summary.modified == 1
    assert result.summary.deleted == 2
    assert len(result.modified) == 1
    assert result.modified[0].base_index == 0
    assert result.modified[0].target_index == 0
    assert len(result.deleted) == 2
    deleted_indices = {d.index for d in result.deleted}
    assert deleted_indices == {1, 2}
    for d in result.deleted:
        assert d.merged_into == 0
        assert d.reason == "merged away"
    assert_invariants(result)


def test_fast_path_unchanged_noop_edit() -> None:
    """A no-op edit (e.g. set_text to the same value) classifies as unchanged."""
    base = detected(TextRegion(polygon=row(0), text="same"))
    target = detected(TextRegion(polygon=row(0), text="same"))
    metadata = patch_metadata(
        BASE_ID,
        index_map=[0],
        op_counts={"set_text": 1},
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.unchanged == 1
    assert result.summary.modified == 0
    assert_invariants(result)


# --- Fast path without index_map (PR A legacy) ---


def test_fast_path_without_index_map_no_merge() -> None:
    """Legacy PR A artifact: no index_map, no merge, rebuild from index lists."""
    base = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
        TextRegion(polygon=row(2), text="c"),
    )
    target = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(2), text="c"),
        TextRegion(polygon=row(3), text="new"),
    )
    metadata = patch_metadata(
        BASE_ID,
        op_counts={"delete": 1, "add": 1},
        deleted_base_indices=[1],
        added_indices=[2],
        delete_reasons={"1": "typo"},
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "patch_metadata"
    assert result.summary.base_total == 3
    assert result.summary.target_total == 3
    assert result.summary.unchanged == 2
    assert result.summary.deleted == 1
    assert result.summary.added == 1
    assert result.deleted[0].index == 1
    assert result.deleted[0].reason == "typo"
    assert result.added[0].index == 2
    assert_invariants(result)


def test_fast_path_without_index_map_with_merge_falls_back_to_matcher() -> None:
    """Legacy artifact with a merge op: cannot rebuild, fall back to matcher."""
    base = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
    )
    target = detected(
        TextRegion(polygon=box(0, 10, 200, 30), text="a b"),
    )
    metadata = patch_metadata(
        BASE_ID,
        op_counts={"merge": 1},
        deleted_base_indices=[1],
        added_indices=[],
    )

    result = diff(base, target, target_metadata=metadata)

    # No index_map + merge present → falls back to matcher.
    assert result.method == "matched"
    assert_invariants(result)


# --- Malformed metadata falls back to matcher ---


@pytest.mark.parametrize(
    "metadata",
    [
        pytest.param({"region_patch": "not-a-dict"}, id="not-a-dict"),
        pytest.param(
            {"region_patch": {"base_artifact_id": "wrong-id"}}, id="wrong-base"
        ),
        pytest.param(
            patch_metadata(BASE_ID, index_map=[0, 999]), id="index-out-of-range"
        ),
        pytest.param(
            patch_metadata(BASE_ID, index_map=[0, True]), id="bool-in-index-map"
        ),
        pytest.param(patch_metadata(BASE_ID, index_map=[0]), id="wrong-length"),
        pytest.param(patch_metadata(BASE_ID, index_map="not-a-list"), id="not-a-list"),
        pytest.param(
            patch_metadata(
                BASE_ID,
                op_counts={"delete": 1},
                deleted_base_indices=[0, 99],
                added_indices=[],
            ),
            id="deleted-out-of-range",
        ),
        pytest.param(
            patch_metadata(
                BASE_ID,
                op_counts={"delete": 1},
                deleted_base_indices=[0],
                added_indices=[0, 1],
            ),
            id="length-mismatch",
        ),
    ],
)
def test_malformed_metadata_falls_back_to_matcher(
    metadata: JsonObject,
) -> None:
    base = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
    )
    target = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
    )

    result = diff(base, target, target_metadata=metadata)

    assert result.method == "matched"
    assert result.summary.unchanged == 2
    assert_invariants(result)


def test_no_region_patch_metadata_uses_matcher() -> None:
    base = detected(TextRegion(polygon=row(0), text="a"))
    target = detected(TextRegion(polygon=row(0), text="a"))

    result = diff(base, target, target_metadata={})

    assert result.method == "matched"
    assert result.summary.unchanged == 1
    assert_invariants(result)


# --- Deterministic matcher ---


def test_matcher_exact_polygon_and_text() -> None:
    base = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
    )
    target = detected(
        TextRegion(polygon=row(1), text="b"),
        TextRegion(polygon=row(0), text="a"),
    )

    result = diff(base, target)

    assert result.method == "matched"
    assert result.summary.unchanged == 2
    assert result.summary.modified == 0
    assert_invariants(result)


def test_matcher_exact_polygon_different_text_is_modified() -> None:
    base = detected(TextRegion(polygon=row(0), text="old"))
    target = detected(TextRegion(polygon=row(0), text="new"))

    result = diff(base, target)

    assert result.method == "matched"
    assert result.summary.modified == 1
    assert result.modified[0].geometry_changed is False
    assert result.modified[0].text_changed is True
    assert_invariants(result)


def test_matcher_iou_shifted_polygon() -> None:
    """A slightly shifted polygon still matches by IoU >= 0.3."""
    base = detected(TextRegion(polygon=box(0, 0, 100, 20), text="a"))
    # Shifted by 10px right: IoU = 90*20 / (100*20 + 100*20 - 90*20) = 1800/2200 ≈ 0.818
    target = detected(TextRegion(polygon=box(10, 0, 110, 20), text="a"))

    result = diff(base, target)

    assert result.method == "matched"
    assert result.summary.modified == 1
    assert result.modified[0].geometry_changed is True
    assert result.modified[0].text_changed is False
    assert_invariants(result)


def test_matcher_moved_beyond_overlap_is_delete_plus_add() -> None:
    base = detected(TextRegion(polygon=box(0, 0, 100, 20), text="a"))
    target = detected(TextRegion(polygon=box(500, 500, 600, 520), text="a"))

    result = diff(base, target)

    assert result.method == "matched"
    assert result.summary.deleted == 1
    assert result.summary.added == 1
    assert result.summary.modified == 0
    assert result.summary.unchanged == 0
    assert result.deleted[0].reason is None
    assert result.deleted[0].merged_into is None
    assert_invariants(result)


def test_matcher_cross_type_detected_vs_recognized() -> None:
    """TiffTextRegions vs TiffRecognizedText: displayed text drives comparison."""
    base = detected(TextRegion(polygon=row(0), text="hello"))
    target = recognized(
        TiffRecognizedRegion(
            polygon=row(0), text="detector-text", reading=reading("hello")
        )
    )

    result = diff(base, target)

    assert result.method == "matched"
    # Displayed text: base="hello", target=reading.text="hello" → unchanged.
    assert result.summary.unchanged == 1
    assert result.summary.modified == 0
    assert_invariants(result)


def test_matcher_cross_type_reading_differs_is_modified() -> None:
    base = detected(TextRegion(polygon=row(0), text="hello"))
    target = recognized(
        TiffRecognizedRegion(polygon=row(0), text="hello", reading=reading("goodbye"))
    )

    result = diff(base, target)

    assert result.method == "matched"
    assert result.summary.modified == 1
    assert result.modified[0].text_changed is True
    assert result.modified[0].geometry_changed is False
    assert result.modified[0].base_text == "hello"
    assert result.modified[0].target_text == "hello"
    assert result.modified[0].base_reading_text is None
    assert result.modified[0].target_reading_text == "goodbye"
    assert_invariants(result)


def test_matcher_recognized_reading_takes_precedence_over_detector_text() -> None:
    base = recognized(
        TiffRecognizedRegion(polygon=row(0), text="noise", reading=reading("actual"))
    )
    target = recognized(
        TiffRecognizedRegion(polygon=row(0), text="noise", reading=reading("actual"))
    )

    result = diff(base, target)

    assert result.method == "matched"
    assert result.summary.unchanged == 1
    assert_invariants(result)


def test_matcher_duplicate_exact_matches_pair_in_order() -> None:
    """Two identical regions in base and target pair up without crossing."""
    base = detected(
        TextRegion(polygon=row(0), text="dup"),
        TextRegion(polygon=row(0), text="dup"),
    )
    target = detected(
        TextRegion(polygon=row(0), text="dup"),
        TextRegion(polygon=row(0), text="dup"),
    )

    result = diff(base, target)

    assert result.method == "matched"
    assert result.summary.unchanged == 2
    assert_invariants(result)


def test_matcher_candidate_pair_limit_raises_413() -> None:
    """More than MAX_CANDIDATE_PAIRS overlapping pairs raises RegionLimitExceededError."""
    # Polygons must not exact-match (or step 1 pairs them all), but must all
    # overlap so the sweep line generates n_base * n_target candidate pairs.
    # 400 * 400 = 160,000 > 100,000.
    side = 400
    base = detected(
        *(
            TextRegion(polygon=box(0, 0, 100, 100 + i * 0.001), text=f"b{i}")
            for i in range(side)
        )
    )
    target = detected(
        *(
            TextRegion(polygon=box(0, 0, 100 + j * 0.001, 100), text=f"t{j}")
            for j in range(side)
        )
    )

    with pytest.raises(RegionLimitExceededError):
        diff(base, target)


def test_matcher_below_candidate_limit_succeeds() -> None:
    """Just under the limit works fine."""
    # 300 * 300 = 90,000 < 100,000. Polygons differ slightly so exact matching
    # does not short-circuit; all bboxes overlap so the sweep line sees every pair.
    side = 300
    base = detected(
        *(
            TextRegion(polygon=box(0, 0, 100, 100 + i * 0.001), text=f"b{i}")
            for i in range(side)
        )
    )
    target = detected(
        *(
            TextRegion(polygon=box(0, 0, 100 + j * 0.001, 100), text=f"t{j}")
            for j in range(side)
        )
    )

    result = diff(base, target)

    assert result.method == "matched"
    assert_invariants(result)


def test_matcher_greedy_prefers_higher_iou() -> None:
    """When two targets overlap one base, the higher-IoU one wins."""
    base = detected(TextRegion(polygon=box(0, 0, 100, 100), text="base"))
    target = detected(
        # Nearly identical: IoU very high.
        TextRegion(polygon=box(0, 0, 100, 100), text="exact"),
        # Shifted 90px: IoU = 10*100/(100*100+100*100-10*100) ≈ 0.053 < 0.3, no match.
        TextRegion(polygon=box(90, 0, 190, 100), text="far"),
    )

    result = diff(base, target)

    assert result.method == "matched"
    # Base pairs with target 0 (exact polygon match in step 1b).
    # Target 1 is added (IoU too low).
    assert result.summary.modified == 1
    assert result.summary.added == 1
    assert result.modified[0].target_index == 0
    assert result.added[0].index == 1
    assert_invariants(result)


def test_summary_invariants_on_empty_payloads() -> None:
    base = detected()
    target = detected()

    result = diff(base, target)

    assert result.summary.base_total == 0
    assert result.summary.target_total == 0
    assert result.summary.unchanged == 0
    assert result.summary.modified == 0
    assert result.summary.added == 0
    assert result.summary.deleted == 0
    assert_invariants(result)


def test_summary_invariants_all_added() -> None:
    base = detected()
    target = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
    )

    result = diff(base, target)

    assert result.summary.base_total == 0
    assert result.summary.target_total == 2
    assert result.summary.added == 2
    assert_invariants(result)


def test_summary_invariants_all_deleted() -> None:
    base = detected(
        TextRegion(polygon=row(0), text="a"),
        TextRegion(polygon=row(1), text="b"),
    )
    target = detected()

    result = diff(base, target)

    assert result.summary.base_total == 2
    assert result.summary.target_total == 0
    assert result.summary.deleted == 2
    assert_invariants(result)


# --- Matcher work limits ---


def circle(x: float, y: float, radius: float, vertices: int) -> PixelPolygon:
    step = 2.0 * pi / vertices
    return [
        (x + radius * cos(k * step), y + radius * sin(k * step))
        for k in range(vertices)
    ]


def test_matcher_refuses_too_much_clipping_over_many_vertices() -> None:
    """Few pairs of 512-vertex hulls already cost more than the clip budget."""
    base = detected(
        *(
            TextRegion(polygon=circle(500.0 + i, 500.0, 100.0, 512), text=f"b{i}")
            for i in range(12)
        )
    )
    target = detected(
        *(
            TextRegion(polygon=circle(500.0, 500.0 + j + 0.5, 100.0, 512), text="t")
            for j in range(12)
        )
    )

    with pytest.raises(RegionLimitExceededError, match="vertex comparisons"):
        diff(base, target)


def test_matcher_clips_larger_hull_by_smaller_to_bound_asymmetric_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Small base triangles enclosing a 2000-vertex target stay O(n * m), not O(m^2)."""
    from grafy_api.features.artifacts.regions import diff as diff_module

    base = detected(
        *(
            TextRegion(
                polygon=[
                    (100.0 + i, 100.0),
                    (900.0 + i, 100.0),
                    (500.0 + i, 900.0),
                ],
                text=f"tri{i}",
            )
            for i in range(5)
        )
    )
    target = detected(
        TextRegion(polygon=circle(500.0, 400.0, 100.0, 2000), text="circle")
    )
    clip_calls: list[tuple[int, int]] = []
    real_clip = diff_module._convex_clip

    def counted_clip(
        subject: list[tuple[float, float]], clip: list[tuple[float, float]]
    ) -> list[tuple[float, float]]:
        clip_calls.append((len(subject), len(clip)))
        return real_clip(subject, clip)

    monkeypatch.setattr(diff_module, "_convex_clip", counted_clip)

    result = diff(base, target)

    assert len(clip_calls) == 5
    assert all(clip_len <= subject_len for subject_len, clip_len in clip_calls)
    assert all(
        clip_len == 3 and subject_len == 2000 for subject_len, clip_len in clip_calls
    )
    assert_invariants(result)


def test_matcher_never_compares_regions_apart_along_x() -> None:
    """3000 x 3000 comparisons would pass the sweep budget, so none of this is."""
    base = detected(
        *(
            TextRegion(polygon=box(i * 100.0, 0, i * 100.0 + 40, 20), text="b")
            for i in range(3000)
        )
    )
    target = detected(
        *(
            TextRegion(polygon=box(j * 100.0 + 50, 0, j * 100.0 + 90, 20), text="t")
            for j in range(3000)
        )
    )

    result = diff(base, target)

    assert result.summary.deleted == 3000
    assert result.summary.added == 3000


def test_matcher_refuses_too_many_box_comparisons_without_overlaps() -> None:
    """A column shares its x range, so every pair is compared though none overlap."""
    base = detected(
        *(
            TextRegion(polygon=box(0, i * 40.0, 100, i * 40.0 + 10), text="b")
            for i in range(1500)
        )
    )
    target = detected(
        *(
            TextRegion(polygon=box(0, j * 40.0 + 20, 100, j * 40.0 + 30), text="t")
            for j in range(1500)
        )
    )

    with pytest.raises(RegionLimitExceededError, match="box comparisons"):
        diff(base, target)


def test_matcher_scores_a_concave_region_by_its_hull() -> None:
    l_shape: PixelPolygon = [
        (0, 0),
        (100, 0),
        (100, 100),
        (90, 100),
        (90, 10),
        (0, 100),
    ]
    base = detected(TextRegion(polygon=l_shape, text="a"))
    target = detected(
        TextRegion(polygon=box(0, 0, 100, 60), text="a"),
        TextRegion(polygon=box(0, 0, 100, 100), text="a"),
    )

    result = diff(base, target)

    assert [region.target_index for region in result.modified] == [1]
    assert [region.index for region in result.added] == [0]


def test_matcher_builds_each_unpaired_hull_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    built: list[int] = []
    convex_hull = diff_module.convex_hull

    def counting_hull(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
        built.append(len(points))
        return convex_hull(points)

    monkeypatch.setattr(diff_module, "convex_hull", counting_hull)
    base = detected(
        *(TextRegion(polygon=box(i, 0, i + 100, 20), text="b") for i in range(5))
    )
    target = detected(
        *(TextRegion(polygon=box(j, 1, j + 100, 21), text="t") for j in range(4))
    )

    diff(base, target)

    assert len(built) == 9


# --- Composing a lineage ---

MIDDLE_ID = UUID("00000000-0000-0000-0000-00000000000c")


def test_composed_hops_keep_each_reason_and_merge() -> None:
    hops = [
        PatchHop(
            MIDDLE_ID,
            3,
            patch_metadata(
                BASE_ID, index_map=[0, None, 1, 2], delete_reasons={"1": "smudge"}
            ),
        ),
        PatchHop(
            TARGET_ID,
            1,
            patch_metadata(
                MIDDLE_ID, index_map=[0, 0, None], delete_reasons={"2": "noise"}
            ),
        ),
    ]

    composed = compose_patch_metadata(hops, base_artifact_id=BASE_ID, base_total=4)

    assert composed == patch_metadata(
        BASE_ID,
        index_map=[0, None, 0, None],
        delete_reasons={"1": "smudge", "3": "noise"},
    )


@pytest.mark.parametrize(
    "second_hop",
    [
        pytest.param({}, id="manual-save"),
        pytest.param(patch_metadata(BASE_ID, index_map=[0]), id="other-base"),
        pytest.param(
            patch_metadata(MIDDLE_ID, op_counts={"merge": 1}), id="merge-without-map"
        ),
    ],
)
def test_a_hop_without_a_usable_map_composes_nothing(second_hop: JsonObject) -> None:
    hops = [
        PatchHop(MIDDLE_ID, 1, patch_metadata(BASE_ID, index_map=[0])),
        PatchHop(TARGET_ID, 1, second_hop),
    ]

    composed = compose_patch_metadata(hops, base_artifact_id=BASE_ID, base_total=1)

    assert composed is None
