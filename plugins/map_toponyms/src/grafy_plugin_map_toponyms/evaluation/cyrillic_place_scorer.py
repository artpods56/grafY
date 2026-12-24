from difflib import SequenceMatcher
from typing import ClassVar, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.eval import TextScorer, TextScoreResult, TextScorerFeature
from grafy_core.contracts.metrics import EvalAggregable, MetricValue, RatioAggregable
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from grafy_workbench.eval.metrics import levenshtein_distance
from pydantic import Field

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.places.place_names import (
    normalize_place_tokens,
    strip_glued_prefix,
)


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
    Node[CyrillicPlaceConfig, NodeInput, CyrillicPlaceOutput]
):
    """Supply a text scorer for historical Cyrillic place names."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: CyrillicPlaceConfig,
        _inputs: NodeInput,
        /,
    ) -> CyrillicPlaceOutput:
        return CyrillicPlaceOutput(scorer=CyrillicPlaceTextScorer(config))
