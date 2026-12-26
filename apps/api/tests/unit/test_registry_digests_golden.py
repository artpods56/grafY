"""The implementation digest of every operator the API serves (ADR 0020, ADR 0041).

A digest is part of every fingerprint, so a digest that moves recomputes all
results of that operator in every Project. The committed snapshot makes such a
move visible in review: a change that should not touch operators, such as the
single-canvas refactor, has to leave this file alone. After a deliberate change
to an operator, its imports or its locked dependencies, record the new digests:

    GRAFY_UPDATE_REGISTRY_DIGESTS=1 uv run pytest -c pytest.ini apps/api/tests/unit/test_registry_digests_golden.py
"""

import json
import os
import re
from pathlib import Path

import pytest
from grafy_api.bootstrap.families import (
    APPLICATION_FAMILIES,
    build_application_registry,
)
from grafy_core.domain.graph_documents import GraphNode, GraphPoint
from grafy_core.plugins import PluginRegistry
from grafy_workbench.implementation_identity import RegistryImplementationDigests
from pydantic import TypeAdapter

UPDATE_VARIABLE = "GRAFY_UPDATE_REGISTRY_DIGESTS"
SNAPSHOT = Path(__file__).parent / "fixtures" / "registry_digests.json"
UV_LOCK = Path(__file__).resolve().parents[4] / "uv.lock"

DIGESTS = TypeAdapter(dict[str, str])
SHA256 = re.compile(r"[0-9a-f]{64}")


def registry_digests(registry: PluginRegistry) -> dict[str, str]:
    """``operator@version`` to its digest, read the way a Run reads it."""
    digests = RegistryImplementationDigests.from_registry(registry, uv_lock=UV_LOCK)
    return {
        f"{operator_id}@{version}": digests.implementation_digest(
            GraphNode(
                kind="builtin",
                id="node",
                operator_id=operator_id,
                operator_version=version,
                position=GraphPoint(x=0, y=0),
            )
        )
        for operator_id, version in sorted(node.key for node in registry.nodes)
    }


def test_every_operator_of_every_family_has_a_digest() -> None:
    registry = build_application_registry()

    digests = registry_digests(registry)

    assert len(digests) == len(registry.nodes)
    assert all(SHA256.fullmatch(digest) for digest in digests.values())
    assert {plugin.slug for plugin in registry.plugins} >= {
        family.slug for family in APPLICATION_FAMILIES
    }


def test_two_builds_of_the_registry_agree() -> None:
    first = registry_digests(build_application_registry())

    second = registry_digests(build_application_registry())

    assert first == second


def test_the_digests_match_the_committed_snapshot() -> None:
    current = registry_digests(build_application_registry())
    if os.environ.get(UPDATE_VARIABLE) == "1":
        SNAPSHOT.write_text(json.dumps(current, indent=2) + "\n", encoding="utf-8")
        pytest.skip(f"Recorded {len(current)} digests in {SNAPSHOT.name}")

    recorded = DIGESTS.validate_json(SNAPSHOT.read_bytes())

    moved = sorted(
        operator
        for operator in recorded.keys() | current.keys()
        if recorded.get(operator) != current.get(operator)
    )
    assert moved == [], (
        "Stored results of these operators will be recomputed. If that is meant, "
        f"record the new digests with {UPDATE_VARIABLE}=1"
    )
