"""Guard the result addresses published by origin/main before the refactor."""

import json
from pathlib import Path

from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.runs.facts import ApplicationFacts
from grafy_core.domain.graph_documents import GraphNode, GraphPoint
from grafy_workbench.implementation_identity import RegistryImplementationDigests

UV_LOCK = next(
    root / "uv.lock"
    for root in Path(__file__).resolve().parents
    if (root / "uv.lock").is_file()
)


def test_deploy_preserves_published_result_keys_but_respects_epoch() -> None:
    registry = build_application_registry()
    current = RegistryImplementationDigests.from_registry(registry, uv_lock=UV_LOCK)
    bumped = RegistryImplementationDigests.from_registry(
        registry, uv_lock=UV_LOCK, execution_epoch="different"
    )
    facts = ApplicationFacts(registry, current, {})
    fresh = ApplicationFacts(registry, bumped, {})
    # This fixture came from the old registry and its own lock, not this build.
    # Retire the corresponding entry when deliberately changing an operator.
    published: dict[str, str] = json.loads(
        Path(__file__).with_name("published_results_cff90f823.json").read_text()
    )
    for key, expected in published.items():
        operator, version = key.rsplit("@", 1)
        node = GraphNode(
            kind="builtin",
            id="n",
            operator_id=operator,
            operator_version=int(version),
            position=GraphPoint(x=0, y=0),
        )
        assert facts.implementation_digest(node) == expected, key
        assert fresh.implementation_digest(node) == bumped.implementation_digest(node)
        assert fresh.implementation_digest(node) != expected, key
