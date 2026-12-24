from collections.abc import Sequence
from typing import Literal, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.eval import (
    RegionDetectionScorer,
    RegionMatchRecord,
    RegionMatchStatus,
    RegionScoreResult,
)
from grafy_core.contracts.metrics import (
    CounterAggregable,
    EvalAggregable,
    MetricValue,
    PrCountsAggregable,
    RatioAggregable,
)
from grafy_core.contracts.ocr import TextRegion
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.config_ui import field_ui
from grafy_workbench.eval.metrics import compute_pr_metrics
from pydantic import Field

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.evaluation.region_overlap import (
    _greedy_assignment,  # pyright: ignore[reportPrivateUsage]
    _optimal_assignment,  # pyright: ignore[reportPrivateUsage]
    _overlap_matrix,  # pyright: ignore[reportPrivateUsage]
    _polygon,  # pyright: ignore[reportPrivateUsage]
)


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


class ObbIouOutput(NodeOutput):
    scorer: ObbIouRegionScorer


@MAP_TOPONYMS.node(
    operator_id="eval.scorer.obb_iou", version=1, title="OBB IoU region scorer"
)
@final
class ObbIouScorerNode(Node[ObbIouConfig, NodeInput, ObbIouOutput]):
    """Supply a region scorer that matches bounding polygons by overlap."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: ObbIouConfig,
        _inputs: NodeInput,
        /,
    ) -> ObbIouOutput:
        return ObbIouOutput(scorer=ObbIouRegionScorer(config))
