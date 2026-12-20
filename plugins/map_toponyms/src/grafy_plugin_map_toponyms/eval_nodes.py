"""Evaluate TIFF localization and transcription against reference windows."""

from collections import defaultdict
from collections.abc import Sequence
from difflib import SequenceMatcher
from statistics import mean
from typing import ClassVar, Literal, final, override

from pydantic import Field, StrictStr
from shapely import Polygon, STRtree, make_valid  # pyright: ignore[reportUnknownVariableType]
from shapely.geometry.base import BaseGeometry

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.contracts.eval import (
    RegionDetectionScorer,
    RegionMatchRecord,
    RegionMatchStatus,
    RegionScoreResult,
    TextScorer,
    TextScorerFeature,
    TextScoreResult,
)
from grafy_core.contracts.ocr import TextRegion
from grafy_core.contracts.metrics import (
    CounterAggregable,
    EvalAggregable,
    EvalItemResult,
    MetricValue,
    PrCountsAggregable,
    RatioAggregable,
    evaluation_item_key,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
import grafy_workbench.eval.plugin as _eval_plugin
import grafy_workbench.table.plugin as _table_plugin
import grafy_workbench.text.nodes as _text_nodes
from grafy_workbench.eval.metrics import compute_pr_metrics, levenshtein_distance
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.place_matching import (
    normalize_place_tokens,
    strip_glued_prefix,
)
from grafy_plugin_map_toponyms.text_regions import TiffTextRegions
from grafy_plugin_map_toponyms.tiff_recognition import (
    TiffRecognizedText,
    TiffRecognizedRegion,
)

_ = (_eval_plugin, _table_plugin, _text_nodes)


def _optimal_assignment(weights: list[list[float]]) -> list[tuple[int, int]]:
    """Maximize matched pairs, then total IoU, by rectangular Hungarian assignment."""
    if not weights or not weights[0]:
        return []
    eligible = [
        (i, j)
        for i, row in enumerate(weights)
        for j, weight in enumerate(row)
        if weight > 0
    ]
    active_rows = sorted({i for i, _ in eligible})
    active_cols = sorted({j for _, j in eligible})
    if len(active_rows) == len(active_cols) == len(eligible):
        return eligible
    rows, cols = len(weights), len(weights[0])
    if len(active_rows) < rows or len(active_cols) < cols:
        compact = [[weights[i][j] for j in active_cols] for i in active_rows]
        return [
            (active_rows[i], active_cols[j]) for i, j in _optimal_assignment(compact)
        ]
    if rows > cols:
        return sorted(
            (g, p)
            for p, g in _optimal_assignment(
                [list(col) for col in zip(*weights, strict=True)]
            )
        )
    # Each eligible edge outweighs the total possible IoU gain across all rows.
    cardinality_bonus = rows + 1
    # Column zero represents the unmatched row at the root of each search.
    row_price = [0.0] * (rows + 1)
    col_price = [0.0] * (cols + 1)
    owner = [0] * (cols + 1)
    for row in range(1, rows + 1):
        owner[0] = row
        col = 0
        visited = {0}
        slack = [float("inf")] * (cols + 1)
        parent = [0] * (cols + 1)
        while owner[col]:
            visited.add(col)
            current = owner[col]
            for j in range(1, cols + 1):
                if j in visited:
                    continue
                weight = weights[current - 1][j - 1]
                if weight > 0:
                    weight += cardinality_bonus
                cost = -weight - row_price[current] - col_price[j]
                if cost < slack[j]:
                    slack[j], parent[j] = cost, col
            col = min(
                (j for j in range(1, cols + 1) if j not in visited),
                key=slack.__getitem__,
            )
            delta = slack[col]
            for j in range(cols + 1):
                if j in visited:
                    row_price[owner[j]] += delta
                    col_price[j] -= delta
                else:
                    slack[j] -= delta
        while col:
            owner[col] = owner[parent[col]]
            col = parent[col]
    return sorted(
        (r - 1, c - 1)
        for c, r in enumerate(owner[1:], 1)
        if r and weights[r - 1][c - 1] > 0
    )


def _greedy_assignment(
    weights: list[list[float]], threshold: float
) -> list[tuple[int, int]]:
    candidates = sorted(
        (-v, p, g)
        for p, row in enumerate(weights)
        for g, v in enumerate(row)
        if v >= threshold and v > 0
    )
    used_p: set[int] = set()
    used_g: set[int] = set()
    pairs: list[tuple[int, int]] = []
    for _, p, g in candidates:
        if p not in used_p and g not in used_g:
            pairs.append((p, g))
            used_p.add(p)
            used_g.add(g)
    return pairs


def _polygon(region: TextRegion, oriented: bool) -> BaseGeometry:
    poly = make_valid(Polygon(region.polygon))
    return poly.minimum_rotated_rectangle if oriented and poly.area > 0 else poly


def _overlap(pred: BaseGeometry, gold: BaseGeometry) -> tuple[float, float, float]:
    inter = min(pred.intersection(gold).area, pred.area, gold.area)
    union = pred.area + gold.area - inter
    return (
        inter / union if union else 0.0,
        inter / pred.area if pred.area else 0.0,
        inter / gold.area if gold.area else 0.0,
    )


def _overlap_matrix(
    predictions: list[BaseGeometry], references: list[BaseGeometry]
) -> list[list[tuple[float, float, float]]]:
    tree = STRtree(references)
    rows: list[list[tuple[float, float, float]]] = []
    for prediction in predictions:
        row = [(0.0, 0.0, 0.0)] * len(references)
        for index in tree.query(prediction):
            j = int(index)
            row[j] = _overlap(prediction, references[j])
        rows.append(row)
    return rows


class ObbIouConfig(NodeConfig):
    iou_threshold: float = Field(default=0.5, gt=0.0, le=1.0, title="IoU threshold")
    use_oriented_bbox: bool = Field(
        default=True,
        title="Use oriented bounding box",
        description="Convert each polygon to its minimum rotated rectangle before computing IoU.",
        json_schema_extra=field_ui(widget="switch"),
    )
    partial_overlap_threshold: float = Field(
        default=0.15,
        gt=0.0,
        lt=1.0,
        title="Partial overlap threshold",
        json_schema_extra=field_ui(advanced=True),
    )
    clipped_coverage_threshold: float = Field(
        default=0.75,
        gt=0.0,
        le=1.0,
        title="Clipped coverage threshold",
        json_schema_extra=field_ui(advanced=True),
    )
    matching: Literal["optimal", "greedy"] = Field(
        default="optimal",
        title="Matching strategy",
        json_schema_extra=field_ui(widget="segmented"),
    )


class ObbIouRegionScorer(RegionDetectionScorer):
    def __init__(self, config: ObbIouConfig) -> None:
        self.config = config

    async def score(
        self, predicted: Sequence[TextRegion], reference: Sequence[TextRegion]
    ) -> RegionScoreResult:
        cfg = self.config
        preds = [_polygon(r, cfg.use_oriented_bbox) for r in predicted]
        golds = [_polygon(r, cfg.use_oriented_bbox) for r in reference]
        overlap = _overlap_matrix(preds, golds)
        iou = [[v[0] for v in row] for row in overlap]
        pairs = (
            _greedy_assignment(iou, cfg.iou_threshold)
            if cfg.matching == "greedy"
            else _optimal_assignment(
                [[v if v >= cfg.iou_threshold else 0.0 for v in row] for row in iou]
            )
        )
        unmatched = set(range(len(preds))) - {p for p, _ in pairs}
        missing = sorted(set(range(len(golds))) - {g for _, g in pairs})
        records: list[RegionMatchRecord] = []

        def record(p: int, g: int, status: RegionMatchStatus) -> None:
            records.append(
                RegionMatchRecord(
                    pred_index=p,
                    gold_index=g,
                    status=status,
                    iou=iou[p][g],
                    pred_area=preds[p].area,
                    gold_area=golds[g].area,
                )
            )

        for p, g in pairs:
            record(p, g, "tp")
        counts = {"splits": 0, "merges": 0, "clipped": 0}
        for g in range(len(golds)):
            fragments = [
                p
                for p in sorted(unmatched)
                if overlap[p][g][1] >= cfg.partial_overlap_threshold
            ]
            if len(fragments) >= (2 if g in missing else 1):
                counts["splits"] += 1
                for p in fragments:
                    record(p, g, "split")
                    unmatched.remove(p)
        for p in sorted(unmatched):
            covered = [
                g for g in missing if overlap[p][g][2] >= cfg.partial_overlap_threshold
            ]
            if len(covered) >= 2:
                record(p, max(covered, key=iou[p].__getitem__), "merge")
                counts["merges"] += 1
                continue
            clipped = [
                g
                for g in missing
                if iou[p][g] > 0
                and max(overlap[p][g][1:]) >= cfg.clipped_coverage_threshold
            ]
            if clipped:
                record(p, max(clipped, key=iou[p].__getitem__), "clipped")
                counts["clipped"] += 1
            else:
                records.append(
                    RegionMatchRecord(
                        pred_index=p,
                        status="fp",
                        iou=max(iou[p], default=0),
                        pred_area=preds[p].area,
                    )
                )
        for g in missing:
            records.append(
                RegionMatchRecord(
                    gold_index=g,
                    status="fn",
                    iou=max((row[g] for row in iou), default=0),
                    gold_area=golds[g].area,
                )
            )
        tp = len(pairs)
        fp, fn = len(preds) - tp, len(golds) - tp
        precision, recall, f1 = compute_pr_metrics(tp, fp, fn)
        total = sum(iou[p][g] for p, g in pairs)
        metrics = {
            k: MetricValue(value=v, unit="ratio")
            for k, v in (
                ("precision", precision),
                ("recall", recall),
                ("f1", f1),
                ("mean_iou", total / tp if tp else 0.0),
            )
        }
        aggregables: dict[str, EvalAggregable] = {
            "pr": PrCountsAggregable(tp=tp, fp=fp, fn=fn),
            "mean_iou": RatioAggregable(
                numerator=total, denominator=tp, title="Mean matched IoU"
            ),
        }
        for k, v in counts.items():
            metrics[k] = MetricValue(
                value=v, direction="lower_is_better", unit="count", title=k.title()
            )
            aggregables[k] = CounterAggregable(
                value=v, direction="lower_is_better", title=k.title()
            )
        summary = f"{fp} FP, {fn} FN ({counts['splits']} split, {counts['merges']} merge, {counts['clipped']} clipped)"
        return RegionScoreResult(
            scorer_name="eval.scorer.obb_iou@1",
            primary_metric="f1",
            metrics=metrics,
            aggregables=aggregables,
            matches=records,
            error_summary=summary if fp or fn else None,
        )


class ScorerInput(NodeInput):
    pass


class ObbIouOutput(NodeOutput):
    scorer: ObbIouRegionScorer


@MAP_TOPONYMS.node(
    operator_id="eval.scorer.obb_iou", version=1, title="OBB IoU region scorer"
)
@final
class ObbIouScorerNode(Node[ObbIouConfig, ScorerInput, ObbIouOutput]):
    """Supply a region scorer that matches bounding polygons by overlap."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: ObbIouConfig,
        _inputs: ScorerInput,
        /,
    ) -> ObbIouOutput:
        return ObbIouOutput(scorer=ObbIouRegionScorer(config))


class CyrillicPlaceConfig(NodeConfig):
    strip_prefix: bool = Field(
        default=True,
        title="Strip settlement prefixes",
        json_schema_extra=field_ui(widget="switch"),
    )
    pass_threshold: float = Field(
        default=0.85, ge=0.0, le=1.0, title="Pass similarity threshold"
    )


class CyrillicPlaceTextScorer(TextScorer):
    scorer_name = "eval.scorer.cyrillic_place@1"
    features: ClassVar[frozenset[TextScorerFeature]] = frozenset()

    def __init__(self, config: CyrillicPlaceConfig) -> None:
        self.config = config

    def _normalize(self, text: str) -> str:
        tokens = normalize_place_tokens(text)
        if self.config.strip_prefix and tokens:
            tokens[0] = strip_glued_prefix(tokens[0])
        return " ".join(tokens)

    async def score(
        self, predicted: str, reference: str | None = None
    ) -> TextScoreResult:
        if reference is None:
            raise UserFacingNodeError(
                "Connect a reference place name to use this scorer."
            )
        pred, ref = self._normalize(predicted), self._normalize(reference)
        similarity = SequenceMatcher(None, pred, ref).ratio()
        edits = levenshtein_distance(pred, ref)
        cer = edits / len(ref) if ref else float(edits != 0)
        metrics = {
            "similarity": MetricValue(value=similarity, unit="ratio"),
            "normalized_cer": MetricValue(
                value=cer, direction="lower_is_better", unit="ratio"
            ),
        }
        aggregables: dict[str, EvalAggregable] = {
            "normalized_cer": RatioAggregable(
                numerator=edits, denominator=len(ref), direction="lower_is_better"
            )
        }
        for k, v in (
            ("exact_match", pred == ref),
            ("raw_exact_match", predicted.strip() == reference.strip()),
        ):
            metrics[k] = MetricValue(value=float(v), unit="ratio")
            aggregables[k] = RatioAggregable(numerator=float(v), denominator=1)
        return TextScoreResult(
            scorer_name=self.scorer_name,
            primary_metric="similarity",
            metrics=metrics,
            aggregables=aggregables,
            passed=similarity >= self.config.pass_threshold,
        )


class CyrillicPlaceOutput(NodeOutput):
    scorer: CyrillicPlaceTextScorer


@MAP_TOPONYMS.node(
    operator_id="eval.scorer.cyrillic_place",
    version=1,
    title="Cyrillic place text scorer",
)
@final
class CyrillicPlaceScorerNode(
    Node[CyrillicPlaceConfig, ScorerInput, CyrillicPlaceOutput]
):
    """Supply a text scorer for historical Cyrillic place names."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: CyrillicPlaceConfig,
        _inputs: ScorerInput,
        /,
    ) -> CyrillicPlaceOutput:
        return CyrillicPlaceOutput(scorer=CyrillicPlaceTextScorer(config))


class EvalTiffRegionsConfig(NodeConfig):
    require_matching_window: bool = Field(
        default=True,
        title="Require matching source and window",
        json_schema_extra=field_ui(widget="switch"),
    )
    item_key: StrictStr = ""
    item_label: StrictStr | None = None


def _item_identity(
    config: EvalTiffRegionsConfig,
    index: int | None,
    predicted: TiffTextRegions | TiffRecognizedText,
    reference: TiffTextRegions | TiffRecognizedText,
) -> tuple[str, str]:
    w = reference.window
    if config.require_matching_window and (
        predicted.source.artifact_id != reference.source.artifact_id
        or predicted.window != w
    ):
        raise UserFacingNodeError(
            "Predicted and reference regions must have the same source TIFF and pixel window."
        )
    return (
        evaluation_item_key(
            config.item_key,
            index,
            f"{reference.source.artifact_id}:p{w.page}:{w.col},{w.row},{w.width},{w.height}",
        ),
        config.item_label
        if config.item_label is not None
        else f"p{w.page} ({w.col},{w.row} {w.width}x{w.height})",
    )


class EvalTiffRegionsInput(NodeInput):
    predicted: TiffTextRegions
    reference: TiffTextRegions
    scorer: RegionDetectionScorer


class EvalTiffRegionsOutput(NodeOutput):
    result: EvalItemResult
    matches: Table


def _columns(schema: dict[str, TableValueType]) -> list[TableColumn]:
    return [
        TableColumn(
            id=k,
            title=k.replace("_", " ").capitalize(),
            value_type=v,
            identity_hint="ordinal" if k in {"pred_index", "gold_index"} else None,
        )
        for k, v in schema.items()
    ]


@MAP_TOPONYMS.node(
    operator_id="eval.tiff_regions",
    version=1,
    title="Evaluate TIFF text regions",
    index_sensitive=True,
)
@final
class EvalTiffRegionsNode(
    Node[EvalTiffRegionsConfig, EvalTiffRegionsInput, EvalTiffRegionsOutput]
):
    """Score detected regions against the reference window and report each match."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: EvalTiffRegionsConfig,
        inputs: EvalTiffRegionsInput,
        /,
    ) -> EvalTiffRegionsOutput:
        key, label = _item_identity(
            config, _context.invocation_index, inputs.predicted, inputs.reference
        )
        score = await inputs.scorer.score(
            inputs.predicted.regions, inputs.reference.regions
        )
        result = EvalItemResult(
            evaluator=self.operator_id,
            item_key=key,
            item_label=label,
            scorer=score.scorer_name,
            primary_metric=score.primary_metric,
            metrics=score.metrics,
            aggregables=score.aggregables,
            passed=score.passed,
            error_summary=score.error_summary,
        )
        t = TableValueType
        return EvalTiffRegionsOutput(
            result=result,
            matches=Table(
                columns=_columns(
                    {
                        "pred_index": t.INTEGER,
                        "gold_index": t.INTEGER,
                        "status": t.TEXT,
                        "iou": t.NUMBER,
                        "pred_area": t.NUMBER,
                        "gold_area": t.NUMBER,
                    }
                ),
                rows=[r.model_dump() for r in score.matches],
            ),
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
    reference: TiffRecognizedText
    scorer: TextScorer


class EvalTiffOcrOutput(NodeOutput):
    result: EvalItemResult
    details: Table


def _region_text(region: TiffRecognizedRegion) -> str:
    return (
        region.reading.text if region.reading is not None else region.text or ""
    ).strip()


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
        key, label = _item_identity(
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
                columns=_columns(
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
