from typing import final, override

from grafy_core.artifacts import NodeInput, NodeOutput
from grafy_core.contracts.eval import RegionDetectionScorer
from grafy_core.contracts.metrics import EvalItemResult
from grafy_core.contracts.table import Table, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext

from grafy_plugin_map_toponyms.contracts import TiffRecognizedText, TiffTextRegions
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.evaluation.shared import (
    EvalTiffRegionsConfig,
    item_identity,
    result_columns,
)


class EvalTiffRegionsInput(NodeInput):
    predicted: TiffTextRegions
    reference: TiffTextRegions | TiffRecognizedText
    scorer: RegionDetectionScorer


class EvalTiffRegionsOutput(NodeOutput):
    result: EvalItemResult
    matches: Table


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
        key, label = item_identity(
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
                columns=result_columns(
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
