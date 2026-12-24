"""Builtin operators for scoring items and comparing evaluation runs."""

from typing import Annotated, final, override

from pydantic import Field, StrictInt, StrictStr

from grafy_core.contracts.artifacts import MarkdownValue
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.eval import (
    TableScoreResult,
    TableScorer,
    TextScoreResult,
    TextScorer,
    TextScorerFeature,
)
from grafy_core.contracts.metrics import (
    EvalComparison,
    EvalItemResult,
    EvalSummary,
    evaluation_item_key,
)
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    Plugs,
    RequiresServiceFeature,
    UserFacingNodeError,
)
from grafy_core.contracts.table import Table

import grafy_workbench.table.declaration  # noqa: F401  # pyright: ignore[reportUnusedImport]
import grafy_workbench.text.declaration  # noqa: F401  # pyright: ignore[reportUnusedImport]
from grafy_workbench.eval.declaration import EVAL
from grafy_workbench.eval.metrics import aggregate_eval_results, compare_eval_summaries


class EvalItemConfig(NodeConfig):
    item_key: StrictStr = ""
    item_label: StrictStr | None = None


def _item_result(
    *,
    evaluator: str,
    context: NodeExecutionContext,
    config: EvalItemConfig,
    score: TextScoreResult | TableScoreResult,
) -> EvalItemResult:
    if score.primary_metric not in score.metrics:
        raise UserFacingNodeError(
            "The scorer's primary_metric must be present in its metrics."
        )
    item_index = context.invocation_index if context.invocation_index is not None else 0
    return EvalItemResult(
        evaluator=evaluator,
        scorer=score.scorer_name,
        item_key=evaluation_item_key(
            config.item_key, context.invocation_index, f"item:{item_index}"
        ),
        item_label=config.item_label,
        primary_metric=score.primary_metric,
        metrics=score.metrics,
        aggregables=score.aggregables,
        passed=score.passed,
        error_summary=score.error_summary,
    )


class EvalTextInput(NodeInput):
    predicted: StrictStr | MarkdownValue
    reference: StrictStr | MarkdownValue | None = None
    scorer: TextScorer


class EvalTextOutput(NodeOutput):
    result: EvalItemResult
    rationale: Annotated[
        StrictStr | None, RequiresServiceFeature("scorer", TextScorerFeature.RATIONALE)
    ] = None


@EVAL.node(
    operator_id="eval.text",
    version=1,
    title="Evaluate text",
    index_sensitive=True,
)
@final
class EvalTextNode(Node[EvalItemConfig, EvalTextInput, EvalTextOutput]):
    """Score a text or Markdown prediction with the connected text scorer."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: EvalItemConfig,
        inputs: EvalTextInput,
        /,
    ) -> EvalTextOutput:
        predicted = inputs.predicted
        reference = inputs.reference
        score = await inputs.scorer.score(
            predicted.markdown if isinstance(predicted, MarkdownValue) else predicted,
            reference.markdown if isinstance(reference, MarkdownValue) else reference,
        )
        return EvalTextOutput(
            result=_item_result(
                evaluator=self.operator_id, context=context, config=config, score=score
            ),
            rationale=score.rationale,
        )


class EvalTableInput(NodeInput):
    predicted: Table
    reference: Table
    scorer: TableScorer


class EvalTableOutput(NodeOutput):
    result: EvalItemResult
    rows: Table


@EVAL.node(
    operator_id="eval.table",
    version=1,
    title="Evaluate table",
    index_sensitive=True,
)
@final
class EvalTableNode(Node[EvalItemConfig, EvalTableInput, EvalTableOutput]):
    """Score a prediction table against a reference table and show row details."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: EvalItemConfig,
        inputs: EvalTableInput,
        /,
    ) -> EvalTableOutput:
        score = await inputs.scorer.score(inputs.predicted, inputs.reference)
        return EvalTableOutput(
            result=_item_result(
                evaluator=self.operator_id, context=context, config=config, score=score
            ),
            rows=score.rows,
        )


class AggregateEvalConfig(NodeConfig):
    run_label: StrictStr = ""
    worst_k: StrictInt = Field(default=10, ge=1, le=200)


class AggregateEvalInput(NodeInput):
    results: list[EvalItemResult] = Field(min_length=1)


class AggregateEvalOutput(NodeOutput):
    summary: EvalSummary
    items: Table


@EVAL.node(operator_id="eval.aggregate", version=1, title="Aggregate evaluation")
@final
class AggregateEvalNode(
    Node[AggregateEvalConfig, AggregateEvalInput, AggregateEvalOutput]
):
    """Combine evaluation results into run metrics and item details."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: AggregateEvalConfig,
        inputs: AggregateEvalInput,
        /,
    ) -> AggregateEvalOutput:
        summary, items = aggregate_eval_results(
            inputs.results, run_label=config.run_label, worst_k=config.worst_k
        )
        return AggregateEvalOutput(summary=summary, items=items)


class CompareEvalConfig(NodeConfig):
    top_k_deltas: StrictInt = Field(default=10, ge=1, le=100)


class CompareEvalInput(NodeInput):
    summaries: Annotated[
        list[EvalSummary],
        Plugs(variadic=True, instance=True, spare=True),
        Field(
            min_length=1,
            title="Summaries",
            description="Evaluation summaries to compare. The first plug is the baseline.",
        ),
    ]


class CompareEvalOutput(NodeOutput):
    comparison: EvalComparison
    leaderboard: Table
    item_deltas: Table


@EVAL.node(operator_id="eval.compare", version=1, title="Compare evaluations")
@final
class CompareEvalNode(Node[CompareEvalConfig, CompareEvalInput, CompareEvalOutput]):
    """Compare evaluation runs and pair their items against the first run."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: CompareEvalConfig,
        inputs: CompareEvalInput,
        /,
    ) -> CompareEvalOutput:
        comparison, leaderboard, item_deltas = compare_eval_summaries(
            inputs.summaries, top_k_deltas=config.top_k_deltas
        )
        return CompareEvalOutput(
            comparison=comparison, leaderboard=leaderboard, item_deltas=item_deltas
        )
