"""Shared documents and fingerprint lookup for Run service tests."""

from grafy_core.kernel.project import ProjectDocument
from grafy_testkit.api.run_harness import (
    RunServiceHarness,
    call_node,
    edge,
    graph,
    never_node,
    secret_node,
    value_node,
)

GRAPH = "main"


def lost_input_project(*, enabled: bool = True) -> ProjectDocument:
    """``src`` still wired to ``k.value`` after ``child`` got a second ``value``.

    ``child`` held one step ``v`` when the edge was drawn. With ``w`` beside it the
    ports are ``value@v`` and ``value@w``, and the edge names neither. ``after``
    reads the call, and ``alone`` has nothing to do with it.
    """
    return ProjectDocument(
        graphs=(
            graph(
                GRAPH,
                [
                    value_node("src"),
                    call_node("k", "child"),
                    never_node("after"),
                    value_node("alone", value=9),
                ],
                [
                    edge("src", "k", enabled=enabled),
                    edge("k", "after", from_port="value@v"),
                ],
            ),
            graph(
                "child",
                [secret_node("v"), secret_node("w", credential="other")],
            ),
        )
    )


def lost_output_project() -> ProjectDocument:
    """``reader`` still wired to ``k.gone``, and ``alone`` beside it."""
    return ProjectDocument(
        graphs=(
            graph(
                GRAPH,
                [
                    call_node("k", "child"),
                    never_node("reader"),
                    never_node("after"),
                    value_node("alone", value=9),
                ],
                [edge("k", "reader", from_port="gone"), edge("reader", "after")],
            ),
            graph("child", [value_node("v")]),
        )
    )


def fingerprint_of(service: RunServiceHarness, node_id: str) -> str:
    """The fingerprint the last computation of ``node_id`` was run for."""
    for request in reversed(service.runner.requests):
        if request.instance.key.node_id == node_id:
            return request.fingerprint
    raise AssertionError(f"no computation for node {node_id!r} was run")
