"""A service node is never planned; its fingerprint still reaches the consumer.

What feeds a provider's settings (``config.<field>``) is planned through it.
"""

from dataclasses import replace
from datetime import UTC, datetime
from typing import Literal

from grafy_core.artifacts import ArtifactRef
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.results import FailureRecord
from grafy_core.kernel.state import InstanceState, derive_instance_state
from grafy_testkit.kernel.builders import (
    ARTIFACT_ID_ONE,
    ARTIFACT_ID_TWO,
    FakeFacts,
    make_node,
    make_origin,
)
from libs.core.tests.unit.kernel.canvas_builders import (
    ExpandedGraphBuilder,
)


class FakeInFlight:
    def __init__(
        self,
        phases: dict[str, Literal["queued", "running"]] | None = None,
    ) -> None:
        self._phases: dict[str, Literal["queued", "running"]] = dict(phases or {})

    def in_flight(self, fingerprint: str) -> Literal["queued", "running"] | None:
        return self._phases.get(fingerprint)


SERVICE_OPERATOR = ("test.provider", 1)
CONSUMER_OPERATOR = ("test.consumer", 1)


def _service_graph(*, provider_label: str = "a"):
    builder = ExpandedGraphBuilder()
    provider = builder.add_instance(
        make_node(
            "provider",
            operator_id=SERVICE_OPERATOR[0],
            operator_version=SERVICE_OPERATOR[1],
            config={"label": provider_label},
        )
    )
    consumer = builder.add_instance(
        make_node(
            "consumer",
            operator_id=CONSUMER_OPERATOR[0],
            operator_version=CONSUMER_OPERATOR[1],
            config={},
        )
    )
    builder.connect(
        provider,
        consumer,
        from_port="reader",
        to_port="reader",
    )
    return builder.build(), {"provider": provider, "consumer": consumer}


async def test_a_service_node_is_never_in_the_run_plan() -> None:
    graph, keys = _service_graph()
    fingerprints = compute_fingerprints(graph, FakeFacts())
    store = InMemoryResultStore()

    plan = await plan_run(
        graph=graph,
        fingerprints=fingerprints,
        targets=[keys["consumer"]],
        store=store,
        service_operators={SERVICE_OPERATOR},
    )

    assert list(plan.computations) == [fingerprints[keys["consumer"]]]
    computation = plan.computations[fingerprints[keys["consumer"]]]
    assert computation.depends_on == frozenset()
    assert keys["provider"] in computation.upstream_fingerprints
    assert computation.service_sources[keys["provider"]].key == keys["provider"]


async def test_changing_the_provider_config_changes_the_consumer_fingerprint() -> None:
    first, keys = _service_graph(provider_label="a")
    second, _ = _service_graph(provider_label="b")
    first_prints = compute_fingerprints(first, FakeFacts())
    second_prints = compute_fingerprints(second, FakeFacts())

    assert first_prints[keys["provider"]] != second_prints[keys["provider"]]
    assert first_prints[keys["consumer"]] != second_prints[keys["consumer"]]


async def test_a_fresh_consumer_is_not_planned_so_its_provider_is_not_run() -> None:
    graph, keys = _service_graph()
    fingerprints = compute_fingerprints(graph, FakeFacts())
    store = InMemoryResultStore()
    await store.put_result(fingerprints[keys["consumer"]], {})

    plan = await plan_run(
        graph=graph,
        fingerprints=fingerprints,
        targets=[keys["consumer"]],
        store=store,
        service_operators={SERVICE_OPERATOR},
    )

    assert plan.computations == {}


async def test_a_service_node_is_not_stale_when_nothing_is_known() -> None:
    store = InMemoryResultStore()
    state = await derive_instance_state(
        instance=_service_graph()[1]["provider"],
        fingerprint="fp-provider",
        store=store,
        in_flight=FakeInFlight(),
        execution_local=True,
    )
    assert state is None


async def test_a_service_node_can_still_show_failed() -> None:
    _graph, keys = _service_graph()
    store = InMemoryResultStore()
    fingerprint = "fp-provider"
    await store.record_failure(
        keys["provider"],
        FailureRecord(
            fingerprint=fingerprint,
            message="boom",
            failed_at=datetime(2026, 7, 20, 9, 0, tzinfo=UTC),
        ),
    )

    state = await derive_instance_state(
        instance=keys["provider"],
        fingerprint=fingerprint,
        store=store,
        in_flight=FakeInFlight(),
        execution_local=True,
    )
    assert state is InstanceState.FAILED


UPSTREAM_OPERATOR = ("test.label_source", 1)


def _wired_service_graph(*, upstream_value: str = "a"):
    """A provider whose ``label`` setting is fed by a stored output upstream."""

    builder = ExpandedGraphBuilder()
    upstream = builder.add_instance(
        make_node(
            "upstream",
            operator_id=UPSTREAM_OPERATOR[0],
            operator_version=UPSTREAM_OPERATOR[1],
            config={"value": upstream_value},
        )
    )
    provider = builder.add_instance(
        make_node(
            "provider",
            operator_id=SERVICE_OPERATOR[0],
            operator_version=SERVICE_OPERATOR[1],
            config={"label": "typed"},
        )
    )
    consumer = builder.add_instance(
        make_node(
            "consumer",
            operator_id=CONSUMER_OPERATOR[0],
            operator_version=CONSUMER_OPERATOR[1],
            config={},
        )
    )
    builder.connect(upstream, provider, from_port="value", to_port="config.label")
    builder.connect(provider, consumer, from_port="reader", to_port="reader")
    return builder.build(), {
        "upstream": upstream,
        "provider": provider,
        "consumer": consumer,
    }


async def test_a_stale_node_feeding_a_provider_setting_is_planned_first() -> None:
    graph, keys = _wired_service_graph()
    fingerprints = compute_fingerprints(graph, FakeFacts())
    store = InMemoryResultStore()

    plan = await plan_run(
        graph=graph,
        fingerprints=fingerprints,
        targets=[keys["consumer"]],
        store=store,
        service_operators={SERVICE_OPERATOR},
    )

    upstream_print = fingerprints[keys["upstream"]]
    consumer_print = fingerprints[keys["consumer"]]
    assert set(plan.computations) == {upstream_print, consumer_print}
    assert fingerprints[keys["provider"]] not in plan.computations
    consumer = plan.computations[consumer_print]
    # The consumer builds the provider, so it waits for what the provider reads
    # and is handed that fingerprint to read it by.
    assert consumer.depends_on == frozenset({upstream_print})
    assert consumer.upstream_fingerprints[keys["upstream"]] == upstream_print
    assert keys["provider"] in consumer.upstream_fingerprints
    assert set(consumer.service_sources) == {keys["provider"]}
    assert plan.computations[upstream_print].depends_on == frozenset()


async def test_a_fresh_node_feeding_a_provider_setting_is_only_read() -> None:
    graph, keys = _wired_service_graph()
    fingerprints = compute_fingerprints(graph, FakeFacts())
    store = InMemoryResultStore()
    await store.put_result(fingerprints[keys["upstream"]], {})

    plan = await plan_run(
        graph=graph,
        fingerprints=fingerprints,
        targets=[keys["consumer"]],
        store=store,
        service_operators={SERVICE_OPERATOR},
    )

    consumer_print = fingerprints[keys["consumer"]]
    assert list(plan.computations) == [consumer_print]
    consumer = plan.computations[consumer_print]
    assert consumer.depends_on == frozenset()
    assert (
        consumer.upstream_fingerprints[keys["upstream"]]
        == fingerprints[keys["upstream"]]
    )


async def test_what_feeds_a_provider_setting_moves_provider_and_consumer() -> None:
    first, keys = _wired_service_graph(upstream_value="a")
    second, _ = _wired_service_graph(upstream_value="b")
    first_prints = compute_fingerprints(first, FakeFacts())
    second_prints = compute_fingerprints(second, FakeFacts())

    for name in ("upstream", "provider", "consumer"):
        assert first_prints[keys[name]] != second_prints[keys[name]], name


async def test_an_origin_on_a_provider_setting_moves_provider_and_consumer() -> None:
    prints: list[dict[str, str]] = []
    for artifact_id in (ARTIFACT_ID_ONE, ARTIFACT_ID_TWO):
        builder_graph, keys = _service_graph()
        provider = builder_graph.instances[keys["provider"]]
        origin = make_origin(
            "label-origin",
            "provider",
            to_port="config.label",
            value=ArtifactRef(
                artifact_id=artifact_id, artifact_type="scalar.text", schema_version=1
            ),
        )
        instances = dict(builder_graph.instances)
        instances[keys["provider"]] = replace(provider, origins=(origin,))
        graph = replace(builder_graph, instances=instances)
        fingerprints = compute_fingerprints(graph, FakeFacts())
        prints.append({name: fingerprints[key] for name, key in keys.items()})

    assert prints[0]["provider"] != prints[1]["provider"]
    assert prints[0]["consumer"] != prints[1]["consumer"]
