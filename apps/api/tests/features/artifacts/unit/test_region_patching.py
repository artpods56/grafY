import pytest
from grafy_api.features.artifacts.errors import InvalidRegionRequestError
from grafy_api.features.artifacts.regions.contracts import (
    AddRegionOp,
    AdjustRegionBoxOp,
    DeleteRegionOp,
    MergeRegionsOp,
    RegionPatchOp,
    SetRegionPolygonOp,
    SetRegionTextOp,
    SplitRegionOp,
)
from grafy_api.features.artifacts.regions.patching import (
    apply_region_patch,
    ops_require_page_bounds,
)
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
WINDOW = TiffPixelWindow(page=0, col=0, row=0, width=1000, height=1000)


def box(x1: float, y1: float, x2: float, y2: float) -> PixelPolygon:
    return [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]


def row(index: int) -> PixelPolygon:
    """A 100x20 box. Each index sits 100 pixels to the right of the one before."""
    return box(index * 100.0, 10.0, index * 100.0 + 100.0, 30.0)


def detected(*regions: TextRegion) -> TiffTextRegions:
    return TiffTextRegions(source=SOURCE, window=WINDOW, regions=list(regions))


def recognized(*regions: TiffRecognizedRegion) -> TiffRecognizedText:
    return TiffRecognizedText(source=SOURCE, window=WINDOW, regions=list(regions))


def four_detected() -> TiffTextRegions:
    return detected(
        *(TextRegion(polygon=row(i), text=f"t{i}", score=i / 10) for i in range(4))
    )


def reading(text: str, model: str = "trocr") -> TextReading:
    return TextReading(text=text, confidence=0.5, model=model)


@pytest.mark.parametrize(
    ("op", "expected"),
    [
        (DeleteRegionOp(op="delete", index=0), False),
        (SetRegionTextOp(op="set_text", index=0, text="a"), False),
        (AdjustRegionBoxOp(op="adjust", index=0, dx=1), True),
        (SetRegionPolygonOp(op="set_polygon", index=0, polygon=row(0)), True),
        (MergeRegionsOp(op="merge", indices=[0, 1]), True),
        (SplitRegionOp(op="split", index=0), True),
        (AddRegionOp(op="add", polygon=row(0)), True),
    ],
)
def test_only_shape_operations_need_the_page_size(
    op: RegionPatchOp, expected: bool
) -> None:
    text = SetRegionTextOp(op="set_text", index=1, text="b")

    needed = ops_require_page_bounds([text, op])

    assert needed is expected


def test_a_shape_operation_without_a_page_size_is_a_caller_error() -> None:
    with pytest.raises(ValueError, match="page size"):
        apply_region_patch(
            four_detected(),
            [SplitRegionOp(op="split", index=0)],
            page_width=None,
            page_height=None,
            reading_model="manual",
        )


def test_delete_closes_the_gap_and_leaves_the_base_alone() -> None:
    base = four_detected()

    patched, summary = apply_region_patch(
        base,
        [
            DeleteRegionOp(op="delete", index=2),
            DeleteRegionOp(op="delete", index=0, reason="A stain"),
        ],
        page_width=None,
        page_height=None,
        reading_model="manual",
    )

    assert [region.text for region in patched.regions] == ["t1", "t3"]
    assert summary.index_map == [None, 0, None, 1]
    assert summary.deleted_base_indices == [0, 2]
    assert summary.modified_indices == []
    assert summary.added_indices == []
    assert summary.op_counts == {"delete": 2}
    assert summary.total_regions == 2
    assert base == four_detected()


def test_adjust_moves_a_region_and_keeps_its_text() -> None:
    patched, summary = apply_region_patch(
        four_detected(),
        [AdjustRegionBoxOp(op="adjust", index=1, dx=5, dy=7, expand_right=10)],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    region = patched.regions[1]
    assert [(round(x, 6), round(y, 6)) for x, y in region.polygon] == box(
        105.0, 17.0, 215.0, 37.0
    )
    assert (region.text, region.score) == ("t1", 0.1)
    assert summary.modified_indices == [1]
    assert summary.index_map == [0, 1, 2, 3]


def test_set_polygon_is_clamped_to_the_page() -> None:
    patched, _ = apply_region_patch(
        four_detected(),
        [
            SetRegionPolygonOp(
                op="set_polygon", index=0, polygon=box(900.0, 0.0, 1200.0, 50.0)
            )
        ],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    assert patched.regions[0].polygon == box(900.0, 0.0, 1000.0, 50.0)


@pytest.mark.parametrize("text_first", [True, False])
def test_shape_and_text_of_one_region_change_together(text_first: bool) -> None:
    ops: list[RegionPatchOp] = [
        SetRegionTextOp(op="set_text", index=0, text="Łódź"),
        SetRegionPolygonOp(op="set_polygon", index=0, polygon=row(5)),
    ]

    patched, summary = apply_region_patch(
        four_detected(),
        ops if text_first else ops[::-1],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    assert patched.regions[0].polygon == row(5)
    assert patched.regions[0].text == "Łódź"
    assert summary.modified_indices == [0]
    assert summary.op_counts == {"set_text": 1, "set_polygon": 1}


def test_mixed_operations_keep_base_order_and_map_every_index() -> None:
    base = detected(
        *(TextRegion(polygon=row(i), text=f"t{i}", score=None) for i in range(7))
    )

    patched, summary = apply_region_patch(
        base,
        [
            AddRegionOp(op="add", box=(0, 500, 50, 520), text="first"),
            MergeRegionsOp(op="merge", indices=[5, 2], text="merged"),
            SplitRegionOp(op="split", index=1, texts=("left", "right")),
            AddRegionOp(op="add", polygon=box(0.0, 600.0, 50.0, 620.0), text="second"),
            DeleteRegionOp(op="delete", index=0),
            SetRegionTextOp(op="set_text", index=6, text="edited"),
        ],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    assert [region.text for region in patched.regions] == [
        "left",
        "right",
        "merged",
        "t3",
        "t4",
        "edited",
        "first",
        "second",
    ]
    assert summary.index_map == [None, 0, 2, 3, 4, 2, 5]
    assert summary.added_indices == [1, 6, 7]
    assert summary.modified_indices == [0, 2, 5]
    assert summary.deleted_base_indices == [0]
    assert summary.op_counts == {
        "add": 2,
        "merge": 1,
        "split": 1,
        "delete": 1,
        "set_text": 1,
    }
    assert summary.total_regions == 8


@pytest.mark.parametrize(
    "ops",
    [
        pytest.param(
            [
                DeleteRegionOp(op="delete", index=0),
                DeleteRegionOp(op="delete", index=0),
            ],
            id="delete-twice",
        ),
        pytest.param(
            [DeleteRegionOp(op="delete", index=0), SplitRegionOp(op="split", index=0)],
            id="delete-split",
        ),
        pytest.param(
            [
                MergeRegionsOp(op="merge", indices=[1, 0]),
                DeleteRegionOp(op="delete", index=0),
            ],
            id="merge-delete",
        ),
        pytest.param(
            [
                MergeRegionsOp(op="merge", indices=[0, 1]),
                MergeRegionsOp(op="merge", indices=[1, 2]),
            ],
            id="merge-twice",
        ),
        pytest.param(
            [
                SplitRegionOp(op="split", index=1),
                MergeRegionsOp(op="merge", indices=[1, 2]),
            ],
            id="split-merge",
        ),
        pytest.param(
            [
                SetRegionTextOp(op="set_text", index=0, text="a"),
                DeleteRegionOp(op="delete", index=0),
            ],
            id="text-delete",
        ),
        pytest.param(
            [
                SplitRegionOp(op="split", index=0),
                AdjustRegionBoxOp(op="adjust", index=0, dx=1),
            ],
            id="split-adjust",
        ),
        pytest.param(
            [
                MergeRegionsOp(op="merge", indices=[0, 1]),
                SetRegionPolygonOp(op="set_polygon", index=1, polygon=row(1)),
            ],
            id="merge-polygon",
        ),
        pytest.param(
            [
                AdjustRegionBoxOp(op="adjust", index=0, dx=1),
                SetRegionPolygonOp(op="set_polygon", index=0, polygon=row(1)),
            ],
            id="adjust-polygon",
        ),
        pytest.param(
            [
                AdjustRegionBoxOp(op="adjust", index=0, dx=1),
                AdjustRegionBoxOp(op="adjust", index=0, dy=1),
            ],
            id="adjust-twice",
        ),
        pytest.param(
            [
                SetRegionTextOp(op="set_text", index=0, text="a"),
                SetRegionTextOp(op="set_text", index=0, text="a"),
            ],
            id="text-twice",
        ),
    ],
)
def test_two_operations_cannot_claim_the_same_part_of_a_region(
    ops: list[RegionPatchOp],
) -> None:
    with pytest.raises(InvalidRegionRequestError, match=r"ops\[1\].*conflicts with"):
        apply_region_patch(
            four_detected(),
            ops,
            page_width=1000,
            page_height=1000,
            reading_model="manual",
        )


@pytest.mark.parametrize(
    "op",
    [
        DeleteRegionOp(op="delete", index=4),
        MergeRegionsOp(op="merge", indices=[0, 4]),
        SetRegionTextOp(op="set_text", index=4, text=None),
    ],
)
def test_an_index_past_the_base_is_refused_even_when_an_add_comes_first(
    op: RegionPatchOp,
) -> None:
    with pytest.raises(InvalidRegionRequestError, match="there is no region 4"):
        apply_region_patch(
            four_detected(),
            [AddRegionOp(op="add", polygon=row(4)), op],
            page_width=1000,
            page_height=1000,
            reading_model="manual",
        )


def test_a_shape_off_the_page_names_its_operation() -> None:
    with pytest.raises(InvalidRegionRequestError, match=r"ops\[1\] \(add\): .*page"):
        apply_region_patch(
            four_detected(),
            [
                DeleteRegionOp(op="delete", index=0),
                AddRegionOp(op="add", box=(1100, 0, 1200, 50)),
            ],
            page_width=1000,
            page_height=1000,
            reading_model="manual",
        )


@pytest.mark.parametrize(("text", "score"), [("new", 0.1), ("", 0.1), (None, None)])
def test_detected_text_keeps_its_score_until_it_is_cleared(
    text: str | None, score: float | None
) -> None:
    patched, _ = apply_region_patch(
        four_detected(),
        [SetRegionTextOp(op="set_text", index=1, text=text)],
        page_width=None,
        page_height=None,
        reading_model="manual",
    )

    assert patched.regions[1].text == text
    assert patched.regions[1].score == score


def test_merged_detected_text_follows_the_reading_order() -> None:
    base = detected(
        TextRegion(polygon=row(3), text="Wola", score=0.4),
        TextRegion(polygon=row(0), text=" Nowa ", score=None),
        TextRegion(polygon=row(2), text="Wola", score=0.9),
        TextRegion(polygon=row(1), text="  ", score=0.2),
    )

    patched, summary = apply_region_patch(
        base,
        [MergeRegionsOp(op="merge", indices=[0, 1, 2, 3])],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    (region,) = patched.regions
    assert (region.text, region.score) == ("Nowa Wola", 0.9)
    assert summary.index_map == [0, 0, 0, 0]


def test_merging_blank_detected_regions_leaves_no_text() -> None:
    base = detected(
        TextRegion(polygon=row(0), text=None), TextRegion(polygon=row(1), text=" ")
    )

    patched, _ = apply_region_patch(
        base,
        [MergeRegionsOp(op="merge", indices=[0, 1])],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    assert patched.regions == [TextRegion(polygon=box(0.0, 10.0, 200.0, 30.0))]


@pytest.mark.parametrize(
    ("texts", "expected"),
    [(None, [None, None]), (("Nowa", None), ["Nowa", None])],
)
def test_split_detected_pieces_take_only_the_given_texts(
    texts: tuple[str | None, str | None] | None, expected: list[str | None]
) -> None:
    patched, _ = apply_region_patch(
        detected(TextRegion(polygon=row(0), text="Nowa Wola", score=0.9)),
        [SplitRegionOp(op="split", index=0, ratio=0.4, texts=texts)],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    assert [region.text for region in patched.regions] == expected
    assert [region.score for region in patched.regions] == [None, None]
    assert patched.regions[0].polygon == box(0.0, 10.0, 40.0, 30.0)
    assert patched.regions[1].polygon == box(40.0, 10.0, 100.0, 30.0)


@pytest.mark.parametrize("model", ["agent-patch", "manual"])
def test_recognized_text_edits_write_only_the_reading(model: str) -> None:
    base = recognized(
        TiffRecognizedRegion(
            polygon=row(0), text="Wo1a", score=0.7, reading=reading("Wola")
        )
    )

    patched, _ = apply_region_patch(
        base,
        [SetRegionTextOp(op="set_text", index=0, text="Wólka")],
        page_width=None,
        page_height=None,
        reading_model=model,
    )

    assert patched.regions == [
        TiffRecognizedRegion(
            polygon=row(0),
            text="Wo1a",
            score=0.7,
            reading=TextReading(text="Wólka", confidence=None, model=model),
        )
    ]


def test_a_cleared_reading_stays_in_the_payload_as_null() -> None:
    base = recognized(
        TiffRecognizedRegion(
            polygon=row(0), text="Wo1a", score=0.7, reading=reading("Wola")
        )
    )

    patched, _ = apply_region_patch(
        base,
        [SetRegionTextOp(op="set_text", index=0, text=None)],
        page_width=None,
        page_height=None,
        reading_model="manual",
    )

    dumped = patched.model_dump(mode="json")["regions"][0]
    assert dumped["reading"] is None
    assert (dumped["text"], dumped["score"]) == ("Wo1a", 0.7)


def test_merged_recognition_prefers_readings_and_drops_the_detected_text() -> None:
    base = recognized(
        TiffRecognizedRegion(polygon=row(1), text="Wola", score=0.3, reading=None),
        TiffRecognizedRegion(
            polygon=row(0), text="N0wa", score=0.8, reading=reading("Nowa")
        ),
        TiffRecognizedRegion(
            polygon=row(2), text="noise", score=None, reading=reading(" ")
        ),
    )

    patched, _ = apply_region_patch(
        base,
        [MergeRegionsOp(op="merge", indices=[0, 1, 2])],
        page_width=1000,
        page_height=1000,
        reading_model="agent-patch",
    )

    (region,) = patched.regions
    assert isinstance(region, TiffRecognizedRegion)
    assert (region.text, region.score) == (None, 0.8)
    assert region.reading == TextReading(
        text="Nowa Wola", confidence=None, model="agent-patch"
    )


def test_merging_unread_recognized_regions_leaves_no_reading() -> None:
    base = recognized(
        TiffRecognizedRegion(polygon=row(0), score=0.3, reading=None),
        TiffRecognizedRegion(polygon=row(1), reading=None),
    )

    patched, _ = apply_region_patch(
        base,
        [MergeRegionsOp(op="merge", indices=[0, 1])],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    dumped = patched.model_dump(mode="json")["regions"]
    assert [(r["text"], r["score"], r["reading"]) for r in dumped] == [
        (None, 0.3, None)
    ]


@pytest.mark.parametrize(
    ("texts", "expected"),
    [
        (None, [None, None]),
        (
            (None, "Wola"),
            [None, TextReading(text="Wola", confidence=None, model="manual")],
        ),
    ],
)
def test_split_recognized_pieces_drop_the_detector_fields(
    texts: tuple[str | None, str | None] | None, expected: list[TextReading | None]
) -> None:
    base = recognized(
        TiffRecognizedRegion(
            polygon=row(0), text="Nowa Wola", score=0.9, reading=reading("Nowa Wola")
        )
    )

    patched, _ = apply_region_patch(
        base,
        [SplitRegionOp(op="split", index=0, texts=texts)],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    assert isinstance(patched, TiffRecognizedText)
    assert [region.reading for region in patched.regions] == expected
    assert [(region.text, region.score) for region in patched.regions] == [
        (None, None),
        (None, None),
    ]


@pytest.mark.parametrize("text", ["Wola", None])
def test_an_added_recognized_region_carries_its_text_as_a_reading(
    text: str | None,
) -> None:
    patched, summary = apply_region_patch(
        recognized(),
        [AddRegionOp(op="add", polygon=row(0), text=text)],
        page_width=1000,
        page_height=1000,
        reading_model="agent-patch",
    )

    expected = (
        TextReading(text=text, confidence=None, model="agent-patch") if text else None
    )
    assert patched.regions == [TiffRecognizedRegion(polygon=row(0), reading=expected)]
    assert summary.added_indices == [0]
    assert summary.index_map == []


def test_a_batch_of_splits_merges_and_deletes_maps_every_base_region() -> None:
    base = detected(
        *(TextRegion(polygon=row(i), text=f"t{i}", score=None) for i in range(8))
    )

    patched, summary = apply_region_patch(
        base,
        [
            MergeRegionsOp(op="merge", indices=[6, 4]),
            SplitRegionOp(op="split", index=5),
            DeleteRegionOp(op="delete", index=7),
            SplitRegionOp(op="split", index=0, texts=("a", "b")),
            DeleteRegionOp(op="delete", index=2, reason="smudge"),
            MergeRegionsOp(op="merge", indices=[1, 3]),
        ],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )

    assert [region.text for region in patched.regions] == [
        "a",
        "b",
        "t1 t3",
        "t4 t6",
        None,
        None,
    ]
    assert summary.index_map == [0, 2, None, 2, 3, 4, 3, None]
    assert summary.added_indices == [1, 5]
    assert summary.modified_indices == [0, 2, 3, 4]
    assert summary.deleted_base_indices == [2, 7]
    assert summary.delete_reasons == {"2": "smudge"}
    assert summary.total_regions == 6


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("", TextReading(text="", confidence=None, model="manual")),
        (None, None),
    ],
)
def test_an_empty_reading_is_kept_apart_from_a_cleared_one(
    text: str | None, expected: TextReading | None
) -> None:
    base = recognized(
        TiffRecognizedRegion(
            polygon=row(0), text="N0wa", score=0.5, reading=reading("Nowa")
        )
    )

    patched, _ = apply_region_patch(
        base,
        [SetRegionTextOp(op="set_text", index=0, text=text)],
        page_width=None,
        page_height=None,
        reading_model="manual",
    )

    assert isinstance(patched, TiffRecognizedText)
    region = patched.regions[0]
    assert region.reading == expected
    assert (region.text, region.score) == ("N0wa", 0.5)


def test_centerline_tracks_adjust_and_clears_on_polygon_replacement() -> None:
    base = detected(
        TextRegion(
            polygon=row(0),
            centerline=[(0.0, 20.0), (50.0, 16.0), (100.0, 20.0)],
            text="curve",
        )
    )

    moved, _ = apply_region_patch(
        base,
        [AdjustRegionBoxOp(op="adjust", index=0, dx=10, dy=5)],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )
    assert moved.regions[0].centerline == [
        (pytest.approx(10.0), pytest.approx(25.0)),  # pyright: ignore[reportUnknownMemberType]
        (pytest.approx(60.0), pytest.approx(21.0)),  # pyright: ignore[reportUnknownMemberType]
        (pytest.approx(110.0), pytest.approx(25.0)),  # pyright: ignore[reportUnknownMemberType]
    ]

    replaced, _ = apply_region_patch(
        base,
        [SetRegionPolygonOp(op="set_polygon", index=0, polygon=row(2))],
        page_width=1000,
        page_height=1000,
        reading_model="manual",
    )
    assert replaced.regions[0].centerline is None
