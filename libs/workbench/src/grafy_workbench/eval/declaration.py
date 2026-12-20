from grafy_core.contracts.artifacts import MARKDOWN, TEXT_VALUE
from grafy_core.contracts.eval import (
    GeoPointScorer,
    RegionDetectionScorer,
    TableScorer,
    TextScorer,
)
from grafy_core.contracts.metrics import (
    EVAL_COMPARISON,
    EVAL_ITEM_RESULT,
    EVAL_SUMMARY,
    EvalComparison,
    EvalItemResult,
    EvalSummary,
)
from grafy_core.plugins import Plugin
from grafy_core.runtime.artifact_values import inline_model_artifact
from grafy_core.contracts.table import TABLE_DATA

EVAL = Plugin(slug="eval", title="Evaluation")
EVAL.register(inline_model_artifact(EVAL_ITEM_RESULT, EvalItemResult))
EVAL.register(inline_model_artifact(EVAL_SUMMARY, EvalSummary))
EVAL.register(inline_model_artifact(EVAL_COMPARISON, EvalComparison))
EVAL.register_service_contract(TextScorer)
EVAL.register_service_contract(TableScorer)
EVAL.register_service_contract(RegionDetectionScorer)
EVAL.register_service_contract(GeoPointScorer)
EVAL.register_artifact_type_dependency(TEXT_VALUE)
EVAL.register_artifact_type_dependency(MARKDOWN)
EVAL.register_artifact_type_dependency(TABLE_DATA)
