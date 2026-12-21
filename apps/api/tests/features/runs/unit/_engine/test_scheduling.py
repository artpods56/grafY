"""Mapped computations receive the base fingerprint for their remembered items."""

from pathlib import Path

import pytest
from grafy_core.domain.runs import RunStatus
from grafy_core.kernel.project import ProjectDocument
from grafy_testkit.api.run_harness import (
    graph,
    harness,
    never_node,
    value_node,
)
from grafy_testkit.kernel.builders import make_edge


async def test_a_mapped_step_is_handed_the_base_its_items_are_remembered_under(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``start`` derives the item base beside the fingerprints (ADR 0027)."""

    mapped = graph(
        "main",
        [value_node("value"), never_node("sink")],
        [
            make_edge(
                "value->sink", "value", "sink", from_port="value", collection_mode="map"
            )
        ],
    )
    service = harness(tmp_path, monkeypatch, project=ProjectDocument(graphs=(mapped,)))

    await service.start()
    await service.running("value")
    service.release("value")
    await service.running("sink")
    run = await service.complete("sink")

    assert run.status is RunStatus.SUCCEEDED
    bases = {
        request.instance.key.node_id: request.map_base_fingerprint
        for request in service.runner.requests
    }
    assert bases["value"] is None
    assert bases["sink"] is not None
    assert len(bases["sink"]) == 64
    assert bases["sink"] != service.runner.requests[-1].fingerprint
