from math import isclose
from pathlib import Path
from typing import ClassVar
from uuid import UUID

import pytest
from grafy_api.features.runs._engine.contract_types import BoundNode
from grafy_api.features.runs._engine.node_execution import NodeExecutionService
from grafy_core.contracts.artifacts import MARKDOWN, TEXT_VALUE, MarkdownValue
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.contracts.eval import TextScorer, TextScoreResult, TextScorerFeature
from grafy_core.contracts.metrics import (
    EVAL_SUMMARY,
    ConfusionMatrixAggregable,
    CounterAggregable,
    EvalAggregable,
    EvalComparison,
    EvalItemResult,
    EvalSummary,
    MetricDirection,
    MetricValue,
    PrCountsAggregable,
    RatioAggregable,
    WinTieLoss,
)
from grafy_core.nodes import (
    NodeExecutionContext,
    UserFacingNodeError,
    resolve_node_contracts,
)
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.edge_transform import EdgeTransform
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.invocation import (
    InvocationMode,
    NodeInvocation,
    validate_invocation,
)
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationProvenance,
)
from grafy_core.runtime.persistence import (
    ArtifactWriteContext,
    OutputPersister,
    PersistedNodeOutput,
)
from grafy_core.contracts.services import BoundServiceProvider, ServiceContractKey
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_storage.adapters.local import LocalFileObjectStore
from grafy_workbench.catalog import build_builtin_registry
from grafy_workbench.eval.metrics import aggregate_eval_results, compare_eval_summaries
from grafy_workbench.eval.nodes import (
    AggregateEvalConfig,
    AggregateEvalInput,
    AggregateEvalNode,
    CompareEvalNode,
    EvalItemConfig,
    EvalTableInput,
    EvalTableNode,
    EvalTextInput,
    EvalTextNode,
)
from grafy_workbench.eval.scorers import (
    CerTextScorer,
    CerTextScorerConfig,
    CerTextScorerNode,
    ClassificationTableScorer,
    ClassificationTableScorerConfig,
    ExactTextScorer,
    FuzzyTextScorer,
    FuzzyTextScorerConfig,
    ScorerInput,
    TextNormalizationConfig,
)
from pydantic import ValidationError

WORKSPACE_ID = UUID(int=7)


@pytest.fixture
def values(tmp_path: Path) -> ArtifactValues:
    return ArtifactValues(
        build_builtin_registry().artifacts,
        uow=InMemoryUnitOfWork(),
        storage=LocalFileObjectStore(tmp_path),
        bucket="artifacts",
        storage_backend="local",
    )


def _runtime(values: ArtifactValues) -> NodeRuntime:
    return NodeRuntime(
        materializer=InputMaterializer(values), persister=OutputPersister(values)
    )


async def _write(
    values: ArtifactValues, key: ArtifactTypeKey, value: object
) -> ArtifactRef:
    return await values.write(
        key,
        value,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=WORKSPACE_ID, node_id="seed"
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )


async def _resolve[T](values: ArtifactValues, ref: object, model: type[T]) -> T:
    assert isinstance(ref, ArtifactRef)
    value = await values.resolve(ref, WORKSPACE_ID)
    assert isinstance(value, model)
    return value


def _item(
    key: str,
    score: float,
    *,
    direction: MetricDirection = "higher_is_better",
    primary_metric: str = "score",
    aggregables: dict[str, EvalAggregable] | None = None,
    passed: bool | None = None,
) -> EvalItemResult:
    return EvalItemResult(
        evaluator="eval.text",
        scorer="test",
        item_key=key,
        primary_metric=primary_metric,
        metrics={
            primary_metric: MetricValue(value=score, direction=direction, unit="ratio")
        },
        aggregables={} if aggregables is None else aggregables,
        passed=passed,
    )


@pytest.mark.parametrize("non_finite", [float("nan"), float("inf"), -float("inf")])
def test_eval_payloads_reject_non_finite_values(non_finite: float) -> None:
    item = _item("x", 1.0)
    summary, _ = aggregate_eval_results([item], run_label="baseline", worst_k=1)
    comparison, _, _ = compare_eval_summaries([summary, summary], top_k_deltas=1)
    item_payload = item.model_dump()
    item_payload["metrics"]["score"]["value"] = non_finite
    with pytest.raises(ValidationError, match=r"metrics.score.value"):
        EvalItemResult.model_validate(item_payload)
    summary_payload = summary.model_dump()
    summary_payload["items"][0]["metrics"]["score"] = non_finite
    with pytest.raises(ValidationError, match=r"items.0.metrics.score"):
        EvalSummary.model_validate(summary_payload)
    comparison_payload = comparison.model_dump()
    comparison_payload["candidates"][1]["deltas_vs_baseline"]["score"] = non_finite
    with pytest.raises(ValidationError, match=r"candidates.1.deltas_vs_baseline.score"):
        EvalComparison.model_validate(comparison_payload)


def test_eval_payloads_validate_primary_metric_and_confusion_matrix() -> None:
    item = _item("x", 1.0)
    with pytest.raises(ValidationError, match="primary_metric must be present"):
        EvalItemResult.model_validate({**item.model_dump(), "primary_metric": "other"})
    with pytest.raises(ValidationError, match="dimensions"):
        EvalItemResult.model_validate(
            {
                **item.model_dump(),
                "aggregables": {
                    "confusion": {
                        "kind": "confusion_matrix",
                        "labels": ["a", "b"],
                        "counts": [[1]],
                    },
                },
            }
        )
    summary, _ = aggregate_eval_results([item], run_label="baseline", worst_k=1)
    with pytest.raises(ValidationError, match="dimensions"):
        EvalSummary.model_validate(
            {
                **summary.model_dump(),
                "confusion_matrices": {
                    "confusion": {
                        "labels": ["a"],
                        "counts": [[1, 0]],
                        "per_class": [],
                        "accuracy": 1.0,
                        "macro_f1": 1.0,
                        "micro_f1": 1.0,
                    },
                },
            }
        )


@pytest.mark.parametrize(
    ("scorer", "predicted", "reference", "expected_metric", "expected_score", "passed"),
    [
        (
            ExactTextScorer(TextNormalizationConfig()),
            MarkdownValue(markdown="  Café\n Noir "),
            "CAFÉ noir",
            "exact_match",
            1.0,
            True,
        ),
        (ExactTextScorer(TextNormalizationConfig()), "", "", "exact_match", 1.0, True),
        (CerTextScorer(CerTextScorerConfig()), "", "", "cer", 0.0, None),
        (CerTextScorer(CerTextScorerConfig()), "abc", "", "cer", 1.0, None),
        (
            CerTextScorer(CerTextScorerConfig(pass_cer_threshold=0.2)),
            "test",
            "text",
            "cer",
            0.25,
            False,
        ),
        (
            FuzzyTextScorer(FuzzyTextScorerConfig()),
            "cat",
            "car",
            "similarity",
            2 / 3,
            False,
        ),
        (FuzzyTextScorer(FuzzyTextScorerConfig()), "", "", "similarity", 1.0, True),
    ],
)
async def test_eval_text(
    scorer: TextScorer,
    predicted: str | MarkdownValue,
    reference: str,
    expected_metric: str,
    expected_score: float,
    passed: bool | None,
) -> None:
    output = await EvalTextNode().run(
        NodeExecutionContext(workspace_id=WORKSPACE_ID, invocation_index=2),
        EvalItemConfig(item_key=" ", item_label="Example"),
        EvalTextInput(predicted=predicted, reference=reference, scorer=scorer),
    )
    assert output.result.item_key == "item:2"
    assert output.result.item_label == "Example"
    assert output.result.primary_metric == expected_metric
    assert output.result.metrics[expected_metric].value == expected_score
    assert output.result.passed is passed
    assert output.rationale is None
    if expected_metric == "cer":
        assert output.result.metrics["wer"].value == float(predicted != reference)


async def test_eval_text_requires_reference_for_exact_scorer() -> None:
    with pytest.raises(UserFacingNodeError, match="Connect a reference"):
        await EvalTextNode().run(
            NodeExecutionContext(workspace_id=WORKSPACE_ID),
            EvalItemConfig(),
            EvalTextInput(
                predicted="", scorer=ExactTextScorer(TextNormalizationConfig())
            ),
        )


class _RationaleScorer(TextScorer):
    scorer_name = "test.rationale"
    features: ClassVar[frozenset[TextScorerFeature]] = frozenset(
        {TextScorerFeature.RATIONALE}
    )

    async def score(
        self, predicted: str, reference: str | None = None
    ) -> TextScoreResult:
        return TextScoreResult(
            scorer_name=self.scorer_name,
            primary_metric="exact_match",
            metrics={"exact_match": MetricValue(value=float(predicted == reference))},
            rationale="The texts agree.",
        )


def _bound_text_scorer(scorer: TextScorer) -> dict[str, BoundServiceProvider]:
    return {
        "scorer": BoundServiceProvider(
            "Test scorer",
            ServiceContractKey("eval.text_scorer", 1),
            frozenset(feature.value for feature in scorer.features),
        )
    }


async def test_runtime_gates_rationale_on_the_bound_scorer_feature(
    values: ArtifactValues,
) -> None:
    text = await _write(values, MARKDOWN.key, MarkdownValue(markdown="same"))
    exact = ExactTextScorer(TextNormalizationConfig())
    context = NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="score")
    runtime = _runtime(values)
    output = await runtime.run_node(
        EvalTextNode(),
        context,
        {"predicted": text, "reference": text, "scorer": exact},
        bound_services=_bound_text_scorer(exact),
    )
    assert isinstance(output, PersistedNodeOutput)
    assert "rationale" not in output.values
    result = await _resolve(values, output["result"], EvalItemResult)
    assert result.item_key == "item:0"
    assert context.output_metadata["unsupported_outputs"] == {
        "rationale": "Test scorer"
    }

    rationale = _RationaleScorer()
    output = await runtime.run_node(
        EvalTextNode(),
        NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="score"),
        {"predicted": text, "reference": text, "scorer": rationale},
        bound_services=_bound_text_scorer(rationale),
    )
    assert isinstance(output, PersistedNodeOutput)
    assert await _resolve(values, output["rationale"], str) == "The texts agree."
    with pytest.raises(UserFacingNodeError, match="without declaring it"):
        await runtime.run_node(
            EvalTextNode(),
            NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="score"),
            {"predicted": text, "reference": text, "scorer": rationale},
            bound_services=_bound_text_scorer(exact),
        )


def _labels(*rows: tuple[str, str]) -> Table:
    return Table(
        columns=[
            TableColumn(id="id", title="Identifier", value_type=TableValueType.TEXT),
            TableColumn(id="kind", title="Class", value_type=TableValueType.TEXT),
        ],
        rows=[{"id": key, "kind": label} for key, label in rows],
    )


async def test_classification_joins_by_key_and_scores_positive_class() -> None:
    predicted = _labels(("b", "yes"), ("a", "YES"), ("extra", "no"))
    reference = _labels(("a", "yes"), ("b", "no"), ("missing", "yes"))
    scorer = ClassificationTableScorer(
        ClassificationTableScorerConfig(key_column="Identifier", positive_class="YES")
    )
    output = await EvalTableNode().run(
        NodeExecutionContext(workspace_id=WORKSPACE_ID),
        EvalItemConfig(item_key="example"),
        EvalTableInput(predicted=predicted, reference=reference, scorer=scorer),
    )
    result = output.result
    assert result.item_key == "example"
    assert result.primary_metric == "positive_f1"
    assert result.metrics["positive_f1"].value == 2 / 3
    assert result.metrics["accuracy"].value == 0.5
    assert (
        result.metrics["matched_rows"].value
        == result.metrics["unmatched_rows"].value
        == 2.0
    )
    assert result.aggregables["positive"] == PrCountsAggregable(tp=1, fp=1, fn=0)
    assert result.aggregables["confusion"] == ConfusionMatrixAggregable(
        labels=["no", "yes"],
        counts=[[0, 1], [0, 1]],
    )
    assert [
        (row["row_key"], row["status"], row["correct"]) for row in output.rows.rows
    ] == [
        ("a", "match", True),
        ("b", "mismatch", False),
        ("missing", "missing_pred", False),
        ("extra", "extra_pred", False),
    ]


async def test_empty_positive_classes_do_not_improve_pooled_f1() -> None:
    scorer = ClassificationTableScorer(
        ClassificationTableScorerConfig(positive_class="yes")
    )
    items: list[EvalItemResult] = []
    for index, reference in enumerate(("yes", "no")):
        output = await EvalTableNode().run(
            NodeExecutionContext(workspace_id=WORKSPACE_ID),
            EvalItemConfig(item_key=str(index)),
            EvalTableInput(
                predicted=_labels(("1", "no")),
                reference=_labels(("1", reference)),
                scorer=scorer,
            ),
        )
        items.append(output.result)
    summary, _ = aggregate_eval_results(items, run_label="", worst_k=2)
    assert summary.micro_metrics["positive_f1"].value == 0
    assert summary.macro_metrics["positive_f1"].mean == 0


async def test_classification_aligns_by_index_and_reports_missing_columns() -> None:
    predicted = _labels(("unused", "A"), ("unused", "B"))
    reference = _labels(("different", "a"))
    config = ClassificationTableScorerConfig(reference_label_column="Class")
    output = await EvalTableNode().run(
        NodeExecutionContext(workspace_id=WORKSPACE_ID),
        EvalItemConfig(),
        EvalTableInput(
            predicted=predicted,
            reference=reference,
            scorer=ClassificationTableScorer(config),
        ),
    )
    assert output.result.primary_metric == "macro_f1"
    assert output.result.metrics["macro_f1"].value == 1.0
    assert [(row["row_key"], row["status"]) for row in output.rows.rows] == [
        ("0", "match"),
        ("1", "extra_pred"),
    ]
    assert output.rows.rows[1]["reference_label"] is None
    scorer = ClassificationTableScorer(
        ClassificationTableScorerConfig(predicted_label_column="unknown")
    )
    with pytest.raises(UserFacingNodeError, match="Predicted table.*unknown"):
        await scorer.score(predicted, reference)


@pytest.mark.parametrize(
    ("direction", "worst_key"),
    [("lower_is_better", "b"), ("higher_is_better", "a")],
)
async def test_aggregate_computes_macro_micro_and_worst_first(
    direction: MetricDirection, worst_key: str
) -> None:
    results = [
        _item(
            "a",
            0.25,
            direction=direction,
            primary_metric="cer",
            passed=True,
            aggregables={
                "cer": RatioAggregable(
                    numerator=1,
                    denominator=4,
                    direction="lower_is_better",
                    title="Micro CER",
                ),
                "pr": PrCountsAggregable(tp=1, fp=1, fn=0),
                "confusion": ConfusionMatrixAggregable(
                    labels=["a", "b"], counts=[[2, 1], [0, 1]]
                ),
                "edits": CounterAggregable(value=1, direction="lower_is_better"),
            },
        ),
        _item(
            "b",
            0.5,
            direction=direction,
            primary_metric="cer",
            passed=False,
            aggregables={
                "cer": RatioAggregable(
                    numerator=1,
                    denominator=2,
                    direction="lower_is_better",
                    title="Micro CER",
                ),
                "pr": PrCountsAggregable(tp=2, fp=0, fn=1),
                "confusion": ConfusionMatrixAggregable(
                    labels=["c", "b"], counts=[[2, 1], [0, 2]]
                ),
                "edits": CounterAggregable(value=1, direction="lower_is_better"),
            },
        ),
    ]
    output = await AggregateEvalNode().run(
        NodeExecutionContext(workspace_id=WORKSPACE_ID),
        AggregateEvalConfig(run_label="  ", worst_k=1),
        AggregateEvalInput(results=results),
    )
    summary = output.summary
    assert summary.run_label == "eval.text · test"
    assert summary.item_count == 2
    assert summary.macro_metrics["cer"].mean == 0.375
    assert summary.macro_metrics["cer"].median == 0.375
    assert summary.macro_metrics["cer"].std == 0.125
    assert summary.micro_metrics["cer"] == MetricValue(
        value=1 / 3, direction="lower_is_better", unit="ratio", title="Micro CER"
    )
    assert {
        name: summary.micro_metrics[name].value
        for name in ("micro_precision", "micro_recall", "micro_f1")
    } == {
        "micro_precision": 0.75,
        "micro_recall": 0.75,
        "micro_f1": 0.75,
    }
    assert summary.micro_metrics["edits"].value == 2.0
    matrix = summary.confusion_matrices["confusion"]
    assert matrix.labels == ["a", "b", "c"]
    assert matrix.counts == [[2, 1, 0], [0, 3, 0], [0, 1, 2]]
    assert summary.micro_metrics["confusion_accuracy"].value == 7 / 9
    assert isclose(
        summary.micro_metrics["confusion_macro_f1"].value, (0.8 + 0.75 + 0.8) / 3
    )
    assert summary.pass_count == 1
    assert summary.pass_rate == 0.5
    assert [item.item_key for item in summary.worst_items] == [worst_key]
    assert [row["item_key"] for row in output.items.rows] == ["a", "b"]


def test_aggregate_and_compare_reject_mismatched_primary_metrics() -> None:
    first = _item("x", 1.0)
    second = _item("x", 1.0, primary_metric="other")
    with pytest.raises(UserFacingNodeError, match="same primary_metric"):
        aggregate_eval_results([first, second], run_label="", worst_k=1)
    baseline, _ = aggregate_eval_results([first], run_label="", worst_k=1)
    candidate, _ = aggregate_eval_results([second], run_label="", worst_k=1)
    with pytest.raises(UserFacingNodeError, match="same primary_metric"):
        compare_eval_summaries([baseline, candidate], top_k_deltas=1)


def test_comparison_primary_f1_ranks_runs_by_pooled_counts() -> None:
    def run(label: str, big: int, small: int) -> EvalSummary:
        items = [
            _item(
                key,
                tp / total,
                primary_metric="f1",
                aggregables={
                    "pr": PrCountsAggregable(tp=tp, fp=total - tp, fn=total - tp)
                },
            )
            for key, tp, total in [("big", big, 100), ("small", small, 1)]
        ]
        return aggregate_eval_results(items, run_label=label, worst_k=1)[0]

    comparison, _, _ = compare_eval_summaries(
        [run("A", 100, 0), run("B", 60, 1)], top_k_deltas=1
    )
    assert comparison.best_by_metric["f1"] == "A"
    assert comparison.candidates[0].metrics["f1"].value == 100 / 101


def test_zero_reference_characters_have_no_pooled_error_rate() -> None:
    item = _item(
        "blank",
        1.0,
        primary_metric="cer",
        aggregables={"cer": RatioAggregable(numerator=3, denominator=0)},
    )
    summary, _ = aggregate_eval_results([item], run_label="", worst_k=1)
    assert "cer" not in summary.micro_metrics
    assert summary.macro_metrics["cer"].mean == 1.0


def test_comparison_rejects_ambiguous_item_pairs() -> None:
    item = _item("repeated", 1.0)
    summary, _ = aggregate_eval_results([item, item], run_label="run", worst_k=1)
    with pytest.raises(UserFacingNodeError, match="duplicate item keys"):
        compare_eval_summaries([summary, summary], top_k_deltas=1)


async def test_compare_materializes_ordered_instance_plugs(
    values: ArtifactValues,
) -> None:
    async def summary_ref(
        data: list[tuple[str, float]], *, numerator: int | None = None
    ) -> ArtifactRef:
        items: list[EvalItemResult] = []
        for key, score in data:
            aggregables: dict[str, EvalAggregable] = {}
            if numerator is not None:
                aggregables["cer"] = RatioAggregable(
                    numerator=numerator, denominator=10, direction="lower_is_better"
                )
            items.append(
                _item(
                    key,
                    score,
                    direction="lower_is_better",
                    primary_metric="cer",
                    aggregables=aggregables,
                )
            )
        summary, _ = aggregate_eval_results(items, run_label="Model", worst_k=2)
        return await _write(values, EVAL_SUMMARY.key, summary)

    refs = [
        await summary_ref([("a", 0.4), ("b", 0.2), ("tie", 0.15)], numerator=4),
        await summary_ref(
            [("a", 0.1), ("b", 0.25), ("tie", 0.1500000001), ("extra", 0.4)],
            numerator=2,
        ),
        await summary_ref([("a", 0.9)]),
    ]
    node = CompareEvalNode()
    assert node.input_contract.ports["summaries"].instance_plugs
    assert node.input_contract.ports["summaries"].variadic
    output = await _runtime(values).run_node(
        node,
        NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="compare"),
        {"summaries": refs},
        config={"top_k_deltas": 1},
    )
    assert isinstance(output, PersistedNodeOutput)
    comparison = await _resolve(values, output["comparison"], EvalComparison)
    assert comparison.baseline_label == "Model"
    assert [candidate.label for candidate in comparison.candidates] == [
        "Model",
        "Model (2)",
        "Model (3)",
    ]
    assert [candidate.metrics["cer"].value for candidate in comparison.candidates] == [
        0.4,
        0.2,
        0.9,
    ]
    assert comparison.candidates[1].deltas_vs_baseline == {"cer": -0.2}
    assert comparison.best_by_metric == {"cer": "Model (2)"}
    assert comparison.paired_item_count == 3
    assert comparison.win_tie_loss == {
        "Model (2)": WinTieLoss(wins=1, ties=1, losses=1),
        "Model (3)": WinTieLoss(wins=0, ties=0, losses=1),
    }
    assert [
        (entry.item_key, entry.candidate_label) for entry in comparison.top_improvements
    ] == [
        ("a", "Model (2)"),
    ]
    assert [
        (entry.item_key, entry.candidate_label) for entry in comparison.top_regressions
    ] == [
        ("a", "Model (3)"),
    ]
    leaderboard = await _resolve(values, output["leaderboard"], Table)
    assert [(row["label"], row["metrics"]) for row in leaderboard.rows] == [
        ("Model", {"cer": 0.4}),
        ("Model (2)", {"cer": 0.2}),
        ("Model (3)", {"cer": 0.9}),
    ]
    deltas = await _resolve(values, output["item_deltas"], Table)
    assert [
        (row["item_key"], row["candidate_label"], row["improved"])
        for row in deltas.rows
    ] == [
        ("a", "Model (2)", True),
        ("b", "Model (2)", False),
        ("tie", "Model (2)", False),
        ("a", "Model (3)", False),
    ]


async def test_lockstep_map_persists_evaluation_results_for_aggregation(
    values: ArtifactValues,
) -> None:
    registry = build_builtin_registry()
    runtime = _runtime(values)
    execution = NodeExecutionService(runtime=runtime)
    context = NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="score")
    provider = await CerTextScorerNode().run(
        context, CerTextScorerConfig(), ScorerInput()
    )

    async def text_sequence(texts: list[str]) -> ArtifactRefSequence:
        refs = [await _write(values, TEXT_VALUE.key, text) for text in texts]
        return ArtifactRefSequence.from_key(key=TEXT_VALUE.key, item_refs=refs)

    predicted = await text_sequence(["b", "abcd", "x"])
    reference = await text_sequence(["a", "abcdef", "x"])
    evaluator = EvalTextNode()
    eval_contracts = resolve_node_contracts(evaluator, {}, {})
    invocation = NodeInvocation(
        mode=InvocationMode.MAP, map_inputs=("predicted", "reference")
    )
    validate_invocation(evaluator, invocation)
    mapped = await execution.execute(
        bound=BoundNode(
            node=evaluator,
            registration=registry.node_registration("eval.text", 1),
            resolved_contracts=eval_contracts,
            invocation=invocation,
            config={"item_key": "tile"},
            artifact_type_bindings={},
            ports=(),
            slots=(),
        ),
        inputs={
            "predicted": predicted,
            "reference": reference,
            "scorer": provider.scorer,
        },
        context=context,
        transforms={
            name: (
                EdgeTransform(
                    projection_path=None,
                    conversions=(),
                    delivered=TEXT_VALUE.key,
                    label=name,
                ),
            )
            for name in invocation.map_inputs
        },
        bound_services=_bound_text_scorer(provider.scorer),
    )
    assert set(mapped) == {"result"}
    sequence = mapped["result"]
    assert isinstance(sequence, ArtifactRefSequence)
    results = [
        await _resolve(values, ref, EvalItemResult) for ref in sequence.item_refs
    ]
    assert [result.item_key for result in results] == ["tile:0", "tile:1", "tile:2"]
    assert [result.metrics["cer"].value for result in results] == [1.0, 2 / 6, 0.0]

    output = await runtime.run_node(
        AggregateEvalNode(),
        NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="aggregate"),
        {"results": sequence},
    )
    assert isinstance(output, PersistedNodeOutput)
    summary = await _resolve(values, output["summary"], EvalSummary)
    assert summary.item_count == 3
    assert summary.micro_metrics["cer"].value == 3 / 8
    assert isclose(summary.macro_metrics["cer"].mean, 4 / 9)
    assert summary.micro_metrics["cer"].value != summary.macro_metrics["cer"].mean
