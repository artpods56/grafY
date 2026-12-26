"""Every Run uses the registered implementation and honors the execution epoch."""

from pathlib import Path

from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.runs.facts import ApplicationFacts
from grafy_core.domain.graph_documents import (
    CanvasNode,
    GraphPoint,
)
from grafy_workbench.implementation_identity import RegistryImplementationDigests

UV_LOCK = next(
    root / "uv.lock"
    for root in Path(__file__).resolve().parents
    if (root / "uv.lock").is_file()
)


def test_run_keys_follow_the_registry_and_execution_epoch() -> None:
    registry = build_application_registry()
    current = RegistryImplementationDigests.from_registry(registry, uv_lock=UV_LOCK)
    bumped = RegistryImplementationDigests.from_registry(
        registry, uv_lock=UV_LOCK, execution_epoch="different"
    )
    facts = ApplicationFacts(registry, current, {})
    fresh = ApplicationFacts(registry, bumped, {})
    assert registry.nodes
    for registration in registry.nodes:
        operator, version = registration.key
        node = CanvasNode(
            kind="builtin",
            id="n",
            operator_id=operator,
            operator_version=version,
            position=GraphPoint(x=0, y=0),
        )
        expected = current.implementation_digest(node)
        assert facts.implementation_digest(node) == expected, registration.key
        assert fresh.implementation_digest(node) == bumped.implementation_digest(node)
        assert fresh.implementation_digest(node) != expected, registration.key
