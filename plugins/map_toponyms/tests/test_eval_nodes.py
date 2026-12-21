from math import isclose
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from grafy_core.contracts.eval import TextScorer
from grafy_core.contracts.ocr import (
    ServiceCacheIdentity,
    TextBoxDetector,
    TextReading,
    TextRegion,
    TiffPage,
)
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.metrics import EvalItemResult
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import VIRTUAL_RASTER, VirtualRaster
from grafy_plugin_map_toponyms.window_nodes import DetectWindowInput, DetectWindowNode
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_workbench.eval.nodes import (
    AggregateEvalConfig,
    AggregateEvalInput,
    AggregateEvalNode,
)
from grafy_workbench.eval.scorers import CerTextScorer, CerTextScorerConfig
from grafy_plugin_map_toponyms import eval_nodes as ev
from grafy_plugin_map_toponyms.text_regions import (
    DetectInWindowsConfig,
    DetectInWindowsInput,
    DetectTiffTextInWindowsNode,
    TiffPixelWindow,
    TiffTextRegions,
)
from grafy_plugin_map_toponyms.tiff_recognition import (
    TiffRecognizedRegion,
    TiffRecognizedText,
)

CTX = NodeExecutionContext(workspace_id=uuid4())
SOURCE = Ref[TiffFile](artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1)
WINDOW = TiffPixelWindow(page=2, col=10, row=20, width=64, height=32)
pytestmark = pytest.mark.asyncio


def box(start: int, end: int) -> TextRegion:
    return TextRegion(polygon=[(start, 0), (end, 0), (end, 10), (start, 10)])


def regions(*items: TextRegion) -> TiffTextRegions:
    return TiffTextRegions(source=SOURCE, window=WINDOW, regions=list(items))


@pytest.mark.parametrize("explicit", [True, False])
async def test_detect_reference_window(explicit: bool) -> None:
    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        assert (col, row, width, height) == (10, 20, 64, 32)
        return b"crop"

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        assert (workspace_id, artifact_id, page) == (
            CTX.workspace_id,
            UUID(int=7) if explicit else SOURCE.artifact_id,
            2,
        )
        return TiffPage(
            width=100, height=100, read=read, page=page, source_sha256="a" * 64
        )

    class Detector(TextBoxDetector):
        def cache_identity(self) -> ServiceCacheIdentity:
            return ServiceCacheIdentity(deployment="test", revision=None)

        async def detect(
            self, png: bytes, *, width: int, height: int
        ) -> list[TextRegion]:
            assert (png, width, height) == (b"crop", 64, 32)
            return [box(0, 5)]

    config = DetectInWindowsConfig(strategy="Single crop")
    if explicit:
        window = VirtualRaster.model_validate(
            {"source": SOURCE, "window": WINDOW.model_dump()}
        )
        result = await DetectWindowNode(open_page, AsyncMock(return_value=window)).run(
            CTX,
            config,
            DetectWindowInput(
                window=Ref[VirtualRaster].from_key(
                    artifact_id=UUID(int=7), key=VIRTUAL_RASTER.key
                ),
                detector=Detector(),
            ),
        )
    else:
        result = await DetectTiffTextInWindowsNode(open_page).run(
            CTX,
            config,
            DetectInWindowsInput(reference=regions(box(50, 52)), detector=Detector()),
        )

    assert result.regions.raster is None
    assert result.regions.source == SOURCE and result.regions.window == WINDOW
    assert result.regions.regions[0].polygon == [(10, 20), (15, 20), (15, 30), (10, 30)]


async def test_region_errors_pool_across_tiles() -> None:
    scorer = ev.ObbIouRegionScorer(ev.ObbIouConfig())
    tiles: list[EvalItemResult] = []
    cases = [
        ([box(0, 10)], [box(0, 10)], ["tp"]),
        ([box(0, 3), box(7, 10)], [box(0, 10)], ["split", "split", "fn"]),
        ([box(0, 10)], [box(0, 3), box(7, 10)], ["merge", "fn", "fn"]),
        ([box(2, 4)], [box(0, 10)], ["clipped", "fn"]),
        ([box(40, 45)], [box(0, 10)], ["fp", "fn"]),
    ]
    for i, (pred, ref, statuses) in enumerate(cases):
        out = await ev.EvalTiffRegionsNode().run(
            CTX,
            ev.EvalTiffRegionsConfig(item_key=str(i)),
            ev.EvalTiffRegionsInput(
                predicted=regions(*pred), reference=regions(*ref), scorer=scorer
            ),
        )
        assert [row["status"] for row in out.matches.rows] == statuses
        tiles.append(out.result)
    assert tiles[0].metrics["f1"].value == 1
    summary = (
        await AggregateEvalNode().run(
            CTX, AggregateEvalConfig(), AggregateEvalInput(results=tiles)
        )
    ).summary
    for key in ("micro_f1", "micro_precision", "micro_recall"):
        assert isclose(summary.micro_metrics[key].value, 1 / 6)
    for key in ("splits", "merges", "clipped"):
        assert summary.micro_metrics[key].value == 1


async def test_rotated_box_and_window_guard() -> None:
    triangle = TextRegion(polygon=[(5, 0), (10, 5), (5, 10)])
    diamond = TextRegion(polygon=[(5, 0), (10, 5), (5, 10), (0, 5)])
    scorer = ev.ObbIouRegionScorer(ev.ObbIouConfig())
    score = await scorer.score([triangle], [triangle])
    assert score.matches[0].pred_area == 50
    assert isclose(score.metrics["mean_iou"].value, 1)
    raw = await ev.ObbIouRegionScorer(ev.ObbIouConfig(use_oriented_bbox=False)).score(
        [triangle], [diamond]
    )
    assert isclose(raw.matches[0].iou, 0.5)
    with pytest.raises(UserFacingNodeError, match="window"):
        await ev.EvalTiffRegionsNode().run(
            CTX,
            ev.EvalTiffRegionsConfig(),
            ev.EvalTiffRegionsInput(
                predicted=regions().model_copy(update={"window": TiffPixelWindow()}),
                reference=regions(),
                scorer=scorer,
            ),
        )


@pytest.mark.parametrize(
    "pred,ref",
    [
        ("Бѣлыничи", "Белыничи"),
        ("сел. Бѣлыничи", "Белыничи"),
        ("селоБѣлыничи", "Белыничи"),
        ("Bолга", "Волга"),
    ],
)
async def test_cyrillic_normalization(pred: str, ref: str) -> None:
    scorer = ev.CyrillicPlaceTextScorer(ev.CyrillicPlaceConfig())
    result = await scorer.score(pred, ref)
    assert result.passed
    assert {k: v.value for k, v in result.metrics.items()} == dict(
        similarity=1, normalized_cer=0, exact_match=1, raw_exact_match=0
    )
    with pytest.raises(UserFacingNodeError):
        await scorer.score(pred)


def recognized(*items: tuple[int, str]) -> TiffRecognizedText:
    return TiffRecognizedText(
        source=SOURCE,
        window=WINDOW,
        regions=[
            TiffRecognizedRegion(
                polygon=box(x, x + 4).polygon,
                reading=TextReading(text=text, model="test"),
                text="fallback",
            )
            for x, text in items
        ],
    )


async def evaluate(
    config: ev.EvalTiffOcrConfig,
    scorer: TextScorer,
    pred: TiffRecognizedText,
    ref: TiffRecognizedText,
) -> ev.EvalTiffOcrOutput:
    return await ev.EvalTiffOcrNode().run(
        CTX, config, ev.EvalTiffOcrInput(predicted=pred, reference=ref, scorer=scorer)
    )


async def test_spatial_blank_specificity_and_missed_readings() -> None:
    scorer = ev.CyrillicPlaceTextScorer(ev.CyrillicPlaceConfig())
    result = await evaluate(
        ev.EvalTiffOcrConfig(),
        scorer,
        recognized((20, "wrong"), (10, "Бѣлыничи"), (40, "extra")),
        recognized((0, ""), (10, "Белыничи"), (20, ""), (30, "Москва")),
    )
    assert [r["status"] for r in result.details.rows] == [
        "blank_fp",
        "paired",
        "blank_tn",
        "missed",
        "hallucinated_fp",
    ]
    assert result.result.metrics["similarity"].value == 0.5
    assert isclose(result.result.metrics["blank_specificity"].value, 1 / 3)
    assert result.result.metrics["scored_regions"].value == 2
    assert result.result.item_key == f"{SOURCE.artifact_id}:p2:10,20,64,32"
    for pred, expected in [(recognized(), 1.0), (recognized((0, "extra")), 0.0)]:
        empty = await evaluate(ev.EvalTiffOcrConfig(), scorer, pred, recognized())
        assert empty.result.primary_metric == "region_exact_match"
        assert empty.result.metrics["blank_specificity"].value == expected


async def test_index_pairing_pools_character_denominators() -> None:
    scorer = CerTextScorer(CerTextScorerConfig())
    config = ev.EvalTiffOcrConfig(pairing="index", item_key="first")
    first = await evaluate(
        config,
        scorer,
        recognized((0, ""), (5, "long")),
        recognized((5, "x"), (0, "long")),
    )
    assert first.details.rows[0]["pair_iou"] == 0
    assert isclose(first.result.metrics["cer"].value, 1 / 5)
    second = await evaluate(
        config.model_copy(update={"item_key": "second"}),
        scorer,
        recognized((0, "")),
        recognized((0, "abc")),
    )
    blank = await evaluate(
        config.model_copy(update={"item_key": "blank"}),
        scorer,
        recognized((0, "")),
        recognized((0, "")),
    )
    summary = (
        await AggregateEvalNode().run(
            CTX,
            AggregateEvalConfig(),
            AggregateEvalInput(results=[blank.result, first.result, second.result]),
        )
    ).summary
    assert summary.scorer == "eval.scorer.text_cer"
    assert summary.micro_metrics["region_exact_match"].value == 0.5
    assert summary.macro_metrics["cer"].count == 2
    assert isclose(summary.micro_metrics["cer"].value, 4 / 8)
    with pytest.raises(UserFacingNodeError, match="equal"):
        await evaluate(config, scorer, recognized(), recognized((0, "x")))


async def test_optimal_assignment_beats_greedy_for_competing_detections() -> None:
    pred = [box(2, 12), box(0, 10), box(40, 50)]
    gold = [box(2, 12), box(4, 14)]
    optimal = ev.ObbIouRegionScorer(ev.ObbIouConfig())
    for left, right in ((pred, gold), (gold, pred)):
        result = await optimal.score(left, right)
        assert sum(r.status == "tp" for r in result.matches) == 2
    greedy = await ev.ObbIouRegionScorer(ev.ObbIouConfig(matching="greedy")).score(
        pred, gold
    )
    assert sum(r.status == "tp" for r in greedy.matches) == 1


async def test_optimal_matching_prioritizes_two_valid_pairs_over_one_perfect_pair() -> (
    None
):
    scorer = ev.ObbIouRegionScorer(ev.ObbIouConfig(iou_threshold=0.24))
    result = await scorer.score([box(10, 20), box(16, 26)], [box(10, 20), box(4, 14)])
    assert result.metrics["f1"].value == 1.0
