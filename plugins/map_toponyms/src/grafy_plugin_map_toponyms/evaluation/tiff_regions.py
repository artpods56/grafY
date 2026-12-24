from typing import final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.eval import RegionDetectionScorer
from grafy_core.contracts.metrics import EvalItemResult, evaluation_item_key
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from pydantic import Field, StrictStr

from grafy_plugin_map_toponyms.contracts import TiffRecognizedText, TiffTextRegions
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS


class EvalTiffRegionsConfig(NodeConfig):
    require_matching_window: bool = Field(
        default=True,
        title="Require matching source and window",
        json_schema_extra=field_ui(widget="switch"),
    )
    item_key: StrictStr = ""
    item_label: StrictStr | None = None


def item_identity(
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


def result_columns(schema: dict[str, TableValueType]) -> list[TableColumn]:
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
