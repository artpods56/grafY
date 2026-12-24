from collections import defaultdict
from statistics import mean
from typing import Literal, final, override

from grafy_core.artifacts import NodeInput, NodeOutput
from grafy_core.contracts.eval import TextScorer
from grafy_core.contracts.metrics import (
    CounterAggregable,
    EvalAggregable,
    EvalItemResult,
    MetricValue,
    PrCountsAggregable,
    RatioAggregable,
)
from grafy_core.contracts.ocr import TextRegion
from grafy_core.contracts.table import Table, TableValue, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import (
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.evaluation.region_overlap import (
    _optimal_assignment,  # pyright: ignore[reportPrivateUsage]
    _overlap,  # pyright: ignore[reportPrivateUsage]
    _overlap_matrix,  # pyright: ignore[reportPrivateUsage]
    _polygon,  # pyright: ignore[reportPrivateUsage]
)
from grafy_plugin_map_toponyms.evaluation.shared import (
    EvalTiffRegionsConfig,
    item_identity,
    result_columns,
)


class EvalTiffOcrConfig(EvalTiffRegionsConfig):
    pairing: Literal["spatial", "index"] = Field(
        default="spatial",
        title="Region pairing",
        json_schema_extra=field_ui(widget="segmented"),
    )
    iou_threshold: float = Field(
        default=0.3, ge=0.0, le=1.0, title="Spatial pairing IoU threshold"
    )


class EvalTiffOcrInput(NodeInput):
    predicted: TiffRecognizedText
    reference: TiffRecognizedText | TiffTextRegions
    scorer: TextScorer


class EvalTiffOcrOutput(NodeOutput):
    result: EvalItemResult
    details: Table


def _region_text(region: TextRegion) -> str:
    if isinstance(region, TiffRecognizedRegion):
        return (
            region.reading.text if region.reading is not None else region.text or ""
        ).strip()
    return (region.text or "").strip()


def _ocr_pairs(
    config: EvalTiffOcrConfig, inputs: EvalTiffOcrInput
) -> list[tuple[int | None, int | None, float | None]]:
    preds = [_polygon(r, False) for r in inputs.predicted.regions]
    golds = [_polygon(r, False) for r in inputs.reference.regions]
    if config.pairing == "index":
        if len(preds) != len(golds):
            raise UserFacingNodeError(
                "Index pairing requires equal numbers of predicted and reference regions."
            )
        return [
            (i, i, _overlap(p, g)[0])
            for i, (p, g) in enumerate(zip(preds, golds, strict=True))
        ]
    weights = [[cell[0] for cell in row] for row in _overlap_matrix(preds, golds)]
    pairs = _optimal_assignment(
        [[v if v >= config.iou_threshold else 0.0 for v in row] for row in weights]
    )
    result: list[tuple[int | None, int | None, float | None]] = [
        (p, g, weights[p][g]) for p, g in pairs
    ]
    used_p, used_g = {p for p, _ in pairs}, {g for _, g in pairs}
    result.extend((None, g, None) for g in range(len(golds)) if g not in used_g)
    result.extend(
        (p, None, None)
        for p, r in enumerate(inputs.predicted.regions)
        if p not in used_p and _region_text(r)
    )
    return result


def _pool(previous: EvalAggregable, value: EvalAggregable) -> EvalAggregable:
    if isinstance(previous, RatioAggregable) and isinstance(value, RatioAggregable):
        return previous.model_copy(
            update={
                "numerator": previous.numerator + value.numerator,
                "denominator": previous.denominator + value.denominator,
            }
        )
    if isinstance(previous, CounterAggregable) and isinstance(value, CounterAggregable):
        return previous.model_copy(update={"value": previous.value + value.value})
    if isinstance(previous, PrCountsAggregable) and isinstance(
        value, PrCountsAggregable
    ):
        return PrCountsAggregable(
            tp=previous.tp + value.tp,
            fp=previous.fp + value.fp,
            fn=previous.fn + value.fn,
        )
    raise UserFacingNodeError(
        "OCR region scoring requires consistent ratio, counter or precision/recall aggregables."
    )


@MAP_TOPONYMS.node(
    operator_id="eval.tiff_ocr",
    version=1,
    title="Evaluate TIFF OCR transcription",
    index_sensitive=True,
)
@final
class EvalTiffOcrNode(Node[EvalTiffOcrConfig, EvalTiffOcrInput, EvalTiffOcrOutput]):
    """Evaluate paired transcriptions and count spurious readings on blank regions."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: EvalTiffOcrConfig,
        inputs: EvalTiffOcrInput,
        /,
    ) -> EvalTiffOcrOutput:
        if isinstance(inputs.reference, TiffTextRegions):
            regions = inputs.reference.regions
            missing = sum(region.text is None for region in regions)
            if missing:
                raise UserFacingNodeError(
                    f"Missing text in {missing} of {len(regions)} reference regions. "
                    "Enter reference text in the region editor before evaluating OCR."
                )
        key, label = item_identity(
            config, _context.invocation_index, inputs.predicted, inputs.reference
        )
        rows: list[dict[str, TableValue]] = []
        groups: dict[str, list[MetricValue]] = defaultdict(list)
        pooled: dict[str, EvalAggregable] = {}
        blank_tn = blank_fp = scored = exact_pairs = 0
        primary = "blank_specificity"
        scorer_name = inputs.scorer.scorer_name
        for p, g, iou in _ocr_pairs(config, inputs):
            pred = _region_text(inputs.predicted.regions[p]) if p is not None else ""
            ref = _region_text(inputs.reference.regions[g]) if g is not None else ""
            exact_pairs += int(pred == ref)
            value = None
            if ref:
                score = await inputs.scorer.score(pred, ref)
                scored += 1
                primary, scorer_name = score.primary_metric, score.scorer_name
                value = score.metrics[primary].value
                for name, metric in score.metrics.items():
                    groups[name].append(metric)
                for name, agg in score.aggregables.items():
                    pooled[name] = _pool(pooled[name], agg) if name in pooled else agg
                status = "missed" if p is None else "paired"
            elif pred:
                blank_fp += 1
                status = "hallucinated_fp" if g is None else "blank_fp"
            else:
                blank_tn += 1
                status = "blank_tn"
            rows.append(
                dict(
                    pred_index=p,
                    gold_index=g,
                    pair_iou=iou,
                    predicted_text=pred,
                    reference_text=ref,
                    is_blank_gold=not ref,
                    is_blank_pred=not pred,
                    primary_score=value,
                    status=status,
                )
            )
        metrics = {
            name: values[0].model_copy(update={"value": mean(v.value for v in values)})
            for name, values in groups.items()
        }
        ratio = pooled.get(primary)
        if isinstance(ratio, RatioAggregable) and ratio.denominator:
            metrics[primary] = metrics[primary].model_copy(
                update={"value": ratio.numerator / ratio.denominator}
            )
        blanks = blank_tn + blank_fp
        if blanks or not scored:
            metrics["blank_specificity"] = MetricValue(
                value=blank_tn / blanks if blanks else 1.0,
                unit="ratio",
                title="Blank specificity",
            )
            pooled["blank_specificity"] = RatioAggregable(
                numerator=blank_tn, denominator=blanks, title="Blank specificity"
            )
        metrics["region_exact_match"] = MetricValue(
            value=exact_pairs / len(rows) if rows else 1.0,
            unit="ratio",
            title="Region exact match",
        )
        pooled["region_exact_match"] = RatioAggregable(
            numerator=exact_pairs, denominator=len(rows), title="Region exact match"
        )
        metrics["scored_regions"] = MetricValue(
            value=scored, direction="neutral", unit="count"
        )
        result = EvalItemResult(
            evaluator=self.operator_id,
            scorer=scorer_name,
            item_key=key,
            item_label=label,
            primary_metric="region_exact_match",
            metrics=metrics,
            aggregables=pooled,
        )
        t = TableValueType
        return EvalTiffOcrOutput(
            result=result,
            details=Table(
                columns=result_columns(
                    {
                        "pred_index": t.INTEGER,
                        "gold_index": t.INTEGER,
                        "pair_iou": t.NUMBER,
                        "predicted_text": t.TEXT,
                        "reference_text": t.TEXT,
                        "is_blank_gold": t.BOOLEAN,
                        "is_blank_pred": t.BOOLEAN,
                        "primary_score": t.NUMBER,
                        "status": t.TEXT,
                    }
                ),
                rows=rows,
            ),
        )
