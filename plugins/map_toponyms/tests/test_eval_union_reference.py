from math import isclose
from uuid import uuid4

import pytest
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import TextReading, TextRegion
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_plugin_map_toponyms.contracts import (
    TiffPixelWindow,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)
from grafy_plugin_map_toponyms.evaluation.cyrillic_place_scorer import (
    CyrillicPlaceConfig,
    CyrillicPlaceTextScorer,
)
from grafy_plugin_map_toponyms.evaluation.obb_iou_scorer import (
    ObbIouConfig,
    ObbIouRegionScorer,
)
from grafy_plugin_map_toponyms.evaluation.tiff_ocr import (
    EvalTiffOcrConfig,
    EvalTiffOcrInput,
    EvalTiffOcrNode,
)
from grafy_plugin_map_toponyms.evaluation.tiff_regions import (
    EvalTiffRegionsConfig,
    EvalTiffRegionsInput,
    EvalTiffRegionsNode,
)
from grafy_workbench.implementation_identity import import_closure

CTX = NodeExecutionContext(workspace_id=uuid4())
SOURCE = Ref[TiffFile](artifact_id=uuid4(), artifact_type="file.tiff", schema_version=1)
WINDOW = TiffPixelWindow(page=2, col=10, row=20, width=64, height=32)


def box(start: int, end: int) -> TextRegion:
    return TextRegion(polygon=[(start, 0), (end, 0), (end, 10), (start, 10)])


def text_regions(*items: tuple[int, str | None]) -> TiffTextRegions:
    return TiffTextRegions(
        source=SOURCE,
        window=WINDOW,
        regions=[
            TextRegion(polygon=box(x, x + 4).polygon, text=text) for x, text in items
        ],
    )


def recognized(*items: tuple[int, str]) -> TiffRecognizedText:
    return TiffRecognizedText(
        source=SOURCE,
        window=WINDOW,
        regions=[
            TiffRecognizedRegion(
                polygon=box(x, x + 4).polygon,
                reading=TextReading(text=text, model="test"),
            )
            for x, text in items
        ],
    )


# --- Port derivation: union reference ports accept both artifact types --------


def test_eval_tiff_ocr_reference_port_accepts_both_union_members() -> None:
    port = EvalTiffOcrNode().input_contract.ports["reference"]

    assert port.accepts == ArtifactTypeKey("ocr.tiff_recognized_text", 1)
    assert port.also_accepts == (ArtifactTypeKey("ocr.tiff_text_regions", 1),)


def test_eval_tiff_regions_reference_port_accepts_both_union_members() -> None:
    port = EvalTiffRegionsNode().input_contract.ports["reference"]

    assert port.accepts == ArtifactTypeKey("ocr.tiff_text_regions", 1)
    assert port.also_accepts == (ArtifactTypeKey("ocr.tiff_recognized_text", 1),)


# --- Sibling digest isolation --------------------------------------------------


def test_eval_tiff_ocr_import_closure_excludes_tiff_regions() -> None:
    closure = import_closure("grafy_plugin_map_toponyms.evaluation.tiff_ocr")

    assert "grafy_plugin_map_toponyms.evaluation.tiff_regions" not in closure
    assert "grafy_plugin_map_toponyms.evaluation.shared" in closure
    assert "grafy_plugin_map_toponyms.evaluation.region_overlap" in closure


def test_eval_tiff_regions_import_closure_excludes_tiff_ocr() -> None:
    closure = import_closure("grafy_plugin_map_toponyms.evaluation.tiff_regions")

    assert "grafy_plugin_map_toponyms.evaluation.tiff_ocr" not in closure
    assert "grafy_plugin_map_toponyms.evaluation.shared" in closure


# --- eval.tiff_ocr with TiffTextRegions reference (happy path) -----------------


@pytest.mark.asyncio
async def test_eval_tiff_ocr_with_text_regions_reference_scored_text() -> None:
    scorer = CyrillicPlaceTextScorer(CyrillicPlaceConfig())
    predicted = recognized((0, "Белыничи"), (10, "Москва"))
    reference = text_regions((0, "Белыничи"), (10, "Москва"))

    out = await EvalTiffOcrNode().run(
        CTX,
        EvalTiffOcrConfig(),
        EvalTiffOcrInput(predicted=predicted, reference=reference, scorer=scorer),
    )

    assert [r["status"] for r in out.details.rows] == ["paired", "paired"]
    assert [r["reference_text"] for r in out.details.rows] == ["Белыничи", "Москва"]
    assert out.result.metrics["region_exact_match"].value == 1.0
    assert out.result.metrics["scored_regions"].value == 2
    assert isclose(out.result.metrics["similarity"].value, 1.0)


@pytest.mark.asyncio
async def test_eval_tiff_ocr_with_text_regions_reference_exact_metrics() -> None:
    scorer = CyrillicPlaceTextScorer(CyrillicPlaceConfig())
    predicted = recognized((0, "Белыничи"), (10, "wrong"))
    reference = text_regions((0, "Белыничи"), (10, "Москва"))

    out = await EvalTiffOcrNode().run(
        CTX,
        EvalTiffOcrConfig(),
        EvalTiffOcrInput(predicted=predicted, reference=reference, scorer=scorer),
    )

    assert out.result.metrics["region_exact_match"].value == 0.5
    assert out.result.metrics["scored_regions"].value == 2
    assert out.result.metrics["exact_match"].value == 0.5
    assert out.result.metrics["raw_exact_match"].value == 0.5


@pytest.mark.asyncio
async def test_eval_tiff_ocr_with_text_regions_reference_blank_and_hallucination() -> (
    None
):
    scorer = CyrillicPlaceTextScorer(CyrillicPlaceConfig())
    predicted = recognized((0, "extra"), (10, ""), (20, "Белыничи"))
    reference = text_regions((0, None), (10, ""), (20, "Белыничи"))

    out = await EvalTiffOcrNode().run(
        CTX,
        EvalTiffOcrConfig(),
        EvalTiffOcrInput(predicted=predicted, reference=reference, scorer=scorer),
    )

    statuses = [r["status"] for r in out.details.rows]
    assert "blank_fp" in statuses or "hallucinated_fp" in statuses
    assert "blank_tn" in statuses
    assert "paired" in statuses
    assert out.result.metrics["scored_regions"].value == 1


# --- eval.tiff_ocr with TiffTextRegions reference: all text=None raises ---------


@pytest.mark.asyncio
async def test_eval_tiff_ocr_with_all_none_text_regions_raises_user_facing_error() -> (
    None
):
    scorer = CyrillicPlaceTextScorer(CyrillicPlaceConfig())
    predicted = recognized((0, "Белыничи"))
    reference = text_regions((0, None), (10, None))

    with pytest.raises(UserFacingNodeError, match="region editor"):
        await EvalTiffOcrNode().run(
            CTX,
            EvalTiffOcrConfig(),
            EvalTiffOcrInput(predicted=predicted, reference=reference, scorer=scorer),
        )


@pytest.mark.asyncio
async def test_eval_tiff_ocr_with_empty_text_regions_reference_is_graceful() -> None:
    scorer = CyrillicPlaceTextScorer(CyrillicPlaceConfig())
    predicted = recognized((0, "Белыничи"))
    reference = TiffTextRegions(source=SOURCE, window=WINDOW, regions=[])

    out = await EvalTiffOcrNode().run(
        CTX,
        EvalTiffOcrConfig(),
        EvalTiffOcrInput(predicted=predicted, reference=reference, scorer=scorer),
    )

    assert out.result.metrics["scored_regions"].value == 0
    assert [r["status"] for r in out.details.rows] == ["hallucinated_fp"]


@pytest.mark.asyncio
async def test_eval_tiff_ocr_with_partially_none_text_regions_does_not_raise() -> None:
    scorer = CyrillicPlaceTextScorer(CyrillicPlaceConfig())
    predicted = recognized((0, "Белыничи"), (10, "Москва"))
    reference = text_regions((0, "Белыничи"), (10, None))

    out = await EvalTiffOcrNode().run(
        CTX,
        EvalTiffOcrConfig(),
        EvalTiffOcrInput(predicted=predicted, reference=reference, scorer=scorer),
    )

    assert out.result.metrics["scored_regions"].value == 1


# --- eval.tiff_regions with TiffRecognizedText reference (happy path) ----------


@pytest.mark.asyncio
async def test_eval_tiff_regions_with_recognized_text_reference() -> None:
    scorer = ObbIouRegionScorer(ObbIouConfig())
    predicted = text_regions((0, "a"), (10, "b"))
    reference = recognized((0, "a"), (10, "b"))

    out = await EvalTiffRegionsNode().run(
        CTX,
        EvalTiffRegionsConfig(),
        EvalTiffRegionsInput(predicted=predicted, reference=reference, scorer=scorer),
    )

    assert out.result.metrics["f1"].value == 1.0
    assert len(out.matches.rows) == 2
    assert all(r["status"] == "tp" for r in out.matches.rows)


@pytest.mark.asyncio
async def test_eval_tiff_regions_with_recognized_text_reference_window_guard() -> None:
    scorer = ObbIouRegionScorer(ObbIouConfig())
    predicted = text_regions((0, "a")).model_copy(update={"window": TiffPixelWindow()})
    reference = recognized((0, "a"))

    with pytest.raises(UserFacingNodeError, match="window"):
        await EvalTiffRegionsNode().run(
            CTX,
            EvalTiffRegionsConfig(),
            EvalTiffRegionsInput(
                predicted=predicted, reference=reference, scorer=scorer
            ),
        )
