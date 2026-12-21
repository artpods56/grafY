"""Shared graph identifier and fingerprint lookup for Run service tests."""

from grafy_testkit.api.run_harness import RunServiceHarness

GRAPH = "main"


def fingerprint_of(service: RunServiceHarness, node_id: str) -> str:
    """The fingerprint the last computation of ``node_id`` was run for."""
    for request in reversed(service.runner.requests):
        if request.instance.key.node_id == node_id:
            return request.fingerprint
    raise AssertionError(f"no computation for node {node_id!r} was run")
