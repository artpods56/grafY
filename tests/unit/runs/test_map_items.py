"""A mapped step runs every item to the end, reports its own count, and
remembers the items it finished.

The step under test is ``test.gate_text``: it upper-cases one text and does what
the test scripted for that text -- wait on an ``asyncio.Event``, fail with a
reason, or succeed. ``test.gate_text_indexed`` does the same and is declared
``index_sensitive``. Every wait is on an event; nothing sleeps.
"""

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import cast, final, override
from uuid import UUID

import pytest
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import StatusCode
from grafy_api import tracing
from grafy_api.runs.contract import BoundNode
from grafy_api.runs.errors import NodeComputationError
from grafy_api.runs.node_execution import MapItemStore, NodeExecutionService
from grafy_core.artifact_contracts import INTEGER_VALUE, TEXT_VALUE
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    JsonObject,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.canonical_conversions import INTEGER_TO_TEXT
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.run_failures import FailureCode
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.results import StoredItemResult
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
    resolve_node_contracts,
)
from grafy_core.plugins import Plugin, PluginRegistry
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
from grafy_core.runtime.persistence import ArtifactWriteContext, OutputPersister
from grafy_storage import LocalFileObjectStore
from grafy_workbench.text import TEXT
from grafy_workbench.value import VALUE

#: The item base the mapped step is remembered under, as ``RunService`` derives it.
BASE = "b" * 64

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000001001")
PROJECT_ID = UUID("00000000-0000-0000-0000-000000001002")


@dataclass
class Script:
    """What ``test.gate_text`` does for each text it is given."""

    held: set[str] = field(default_factory=set[str])
    failures: dict[str, tuple[FailureCode, str]] = field(
        default_factory=dict[str, tuple[FailureCode, str]]
    )
    started: list[str] = field(default_factory=list[str])
    cancelled: list[str] = field(default_factory=list[str])
    _started: dict[str, asyncio.Event] = field(default_factory=dict[str, asyncio.Event])
    _release: dict[str, asyncio.Event] = field(default_factory=dict[str, asyncio.Event])
    #: The time the clock jumps to when a text starts.
    clock_at_start: dict[str, float] = field(default_factory=dict[str, float])
    #: Each text records ``read_<text>`` in its output metadata.
    record_metadata: bool = False

    def started_event(self, text: str) -> asyncio.Event:
        return self._started.setdefault(text, asyncio.Event())

    def release(self, text: str) -> None:
        self._release.setdefault(text, asyncio.Event()).set()

    async def wait_released(self, text: str) -> None:
        await self._release.setdefault(text, asyncio.Event()).wait()


#: The one script the operator reads; ``reset_script`` empties it per test.
SCRIPTS = [Script()]


def script() -> Script:
    return SCRIPTS[0]


#: The clock ``NodeExecutionService`` reads; a test moves it by hand.
NOW = [0.0]

GATE = Plugin(slug="test.map_items", title="Mapped step fixtures")
GATE.register_artifact_type_dependency(TEXT_VALUE)


class GateConfig(NodeConfig):
    pass


class GateInput(NodeInput):
    text: str


class GateOutput(NodeOutput):
    text: str


async def _gate(context: NodeExecutionContext, text: str) -> GateOutput:
    script().started.append(text)
    await context.progress("Reading")
    if text in script().clock_at_start:
        NOW[0] = script().clock_at_start[text]
    script().started_event(text).set()
    if text in script().held:
        try:
            await script().wait_released(text)
        except asyncio.CancelledError:
            script().cancelled.append(text)
            raise
    if text in script().failures:
        code, message = script().failures[text]
        raise UserFacingNodeError(message, code=code)
    if script().record_metadata:
        context.output_metadata[f"read_{text}"] = True
    return GateOutput(text=text.upper())


@GATE.node(operator_id="test.gate_text", version=1, title="Gate text")
@final
class GateTextNode(Node[GateConfig, GateInput, GateOutput]):
    """Upper-cases its input after doing what the script says for it."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: GateConfig,
        inputs: GateInput,
        /,
    ) -> GateOutput:
        return await _gate(context, inputs.text)


@GATE.node(
    operator_id="test.gate_text_indexed",
    version=1,
    title="Gate text by position",
    index_sensitive=True,
)
@final
class IndexedGateTextNode(Node[GateConfig, GateInput, GateOutput]):
    """``test.gate_text`` for a step whose output depends on an item's position."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: GateConfig,
        inputs: GateInput,
        /,
    ) -> GateOutput:
        return await _gate(context, inputs.text)


@dataclass(frozen=True)
class Frame:
    message: str
    current: int | None
    total: int | None
    unit: str | None
    invocation_path: tuple[int, ...]


class RecordingProgress:
    def __init__(self) -> None:
        self.frames: list[Frame] = []

    async def report_progress(
        self,
        context: NodeExecutionContext,
        message: str,
        *,
        current: int | None,
        total: int | None,
        unit: str | None = None,
    ) -> None:
        self.frames.append(
            Frame(message, current, total, unit, context.invocation_path)
        )

    def counts(self) -> list[tuple[int | None, int | None]]:
        return [
            (frame.current, frame.total)
            for frame in self.frames
            if frame.unit == "items" and frame.invocation_path == ()
        ]


@dataclass
class Harness:
    values: ArtifactValues
    registry: PluginRegistry
    runtime: NodeRuntime
    progress: RecordingProgress

    def service(
        self, *, concurrency: int = 1, interval: float = 0.0
    ) -> NodeExecutionService:
        return NodeExecutionService(
            runtime=self.runtime,
            max_map_concurrency=concurrency,
            items_progress_interval=interval,
            clock=lambda: NOW[0],
        )

    async def write(self, key: ArtifactTypeKey, value: object) -> ArtifactRef:
        return await self.values.write(
            key,
            value,
            ArtifactWriteContext(
                node_context=NodeExecutionContext(
                    workspace_id=WORKSPACE_ID, node_id="seed"
                ),
                provenance=MaterializationProvenance(refs_by_input={}),
            ),
        )

    async def sequence(
        self, key: ArtifactTypeKey, items: Sequence[object]
    ) -> ArtifactRefSequence:
        refs = [await self.write(key, item) for item in items]
        return ArtifactRefSequence.from_key(key=key, item_refs=refs)

    async def text_of(self, ref: ArtifactRef) -> str:
        value = await self.values.resolve(ref, WORKSPACE_ID)
        assert isinstance(value, str)
        return value

    async def run(
        self,
        service: NodeExecutionService,
        sequence: ArtifactRefSequence,
        *,
        transforms: Mapping[str, Sequence[EdgeTransform]] | None = None,
        item_store: MapItemStore | None = None,
        base: str | None = BASE,
        indexed: bool = False,
    ) -> Mapping[str, object]:
        node = IndexedGateTextNode() if indexed else GateTextNode()
        invocation = NodeInvocation(mode=InvocationMode.MAP, map_inputs=("text",))
        validate_invocation(node, invocation)
        return await service.execute(
            bound=BoundNode(
                node=node,
                registration=self.registry.node_registration(
                    node.operator_id, node.operator_version
                ),
                resolved_contracts=resolve_node_contracts(node, {}, {}),
                invocation=invocation,
                config={},
                artifact_type_bindings={},
                ports=(),
                slots=(),
            ),
            inputs={"text": sequence},
            context=NodeExecutionContext(
                workspace_id=WORKSPACE_ID,
                project_id=PROJECT_ID,
                graph_id="main",
                node_id="read",
                fingerprint="fingerprint-read",
                progress_reporter=self.progress,
            ),
            transforms=transforms or {"text": (AS_TEXT,)},
            item_store=item_store,
            map_base_fingerprint=base if item_store is not None else None,
        )


def listed_items(error: NodeComputationError) -> list[dict[str, object]]:
    """The per-item failures an ``items_failed`` detail lists."""

    assert error.detail is not None
    items = error.detail["items"]
    assert isinstance(items, list)
    listed: list[dict[str, object]] = []
    for item in cast(list[object], items):
        assert isinstance(item, dict)
        listed.append(cast(dict[str, object], item))
    return listed


@pytest.fixture(autouse=True)
def reset_script() -> None:
    SCRIPTS[0] = Script()
    NOW[0] = 0.0


@pytest.fixture
def harness(tmp_path: Path) -> Harness:
    registry = PluginRegistry()
    for family in (VALUE, TEXT, GATE):
        registry.install(family)
    registry.freeze()
    values = ArtifactValues(
        registry.artifacts,
        uow=InMemoryUnitOfWork(),
        storage=LocalFileObjectStore(tmp_path / "objects"),
        bucket="artifacts",
        storage_backend="local",
    )
    return Harness(
        values=values,
        registry=registry,
        runtime=NodeRuntime(
            materializer=InputMaterializer(values),
            persister=OutputPersister(values),
        ),
        progress=RecordingProgress(),
    )


#: The plain connection a text list takes into the step: no projection, no conversion.
AS_TEXT = EdgeTransform(
    projection_path=None,
    conversions=(),
    delivered=TEXT_VALUE.key,
    label="pages",
)
PAGES = ["p0", "p1", "p2", "p3", "p4"]


async def test_a_mapped_step_counts_its_finished_items(harness: Harness) -> None:
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)

    outputs = await harness.run(harness.service(), sequence)

    mapped = outputs["text"]
    assert isinstance(mapped, ArtifactRefSequence)
    assert [await harness.text_of(ref) for ref in mapped.item_refs] == [
        "P0",
        "P1",
        "P2",
        "P3",
        "P4",
    ]
    assert harness.progress.counts() == [(0, 5), (1, 5), (2, 5), (3, 5), (4, 5), (5, 5)]
    count_frames = [frame for frame in harness.progress.frames if frame.unit]
    assert {frame.message for frame in count_frames} == {"items"}
    inner = [frame for frame in harness.progress.frames if frame.unit is None]
    assert [frame.invocation_path for frame in inner] == [(0,), (1,), (2,), (3,), (4,)]


async def test_the_count_is_coalesced_and_the_last_one_always_goes_out(
    harness: Harness,
) -> None:
    """At most one count per interval; a held-back count waits for the next."""

    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    # The clock stands still until p2 starts, then jumps a whole interval.
    script().clock_at_start["p2"] = 10.0

    await harness.run(harness.service(interval=10.0), sequence)

    assert harness.progress.counts() == [(0, 5), (3, 5), (5, 5)]


async def test_every_item_runs_to_the_end_and_the_step_names_the_failed_ones(
    harness: Harness,
) -> None:
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    long_reason = "The page is unreadable. " * 25
    script().failures["p1"] = ("step_reported", "Page p1 is blank")
    script().failures["p3"] = ("key_rejected", long_reason.strip())

    with pytest.raises(NodeComputationError) as failure:
        await harness.run(harness.service(concurrency=2), sequence)

    assert script().started == PAGES
    assert failure.value.code == "items_failed"
    detail = failure.value.detail
    assert detail is not None
    assert detail["count"] == 2
    assert detail["total"] == 5
    assert detail["attempted"] == 5
    assert detail["first"] == 1
    items = listed_items(failure.value)
    assert [(item["index"], item["code"]) for item in items] == [
        (1, "step_reported"),
        (3, "key_rejected"),
    ]
    assert items[0]["message"] == "Page p1 is blank"
    bounded = items[1]["message"]
    assert isinstance(bounded, str)
    assert len(bounded) == 300
    assert bounded.endswith("…")
    assert "failed at 2 of 5 items, starting with item 1" in str(failure.value)
    # The finished items count too, failed or not.
    assert harness.progress.counts()[-1] == (5, 5)


async def test_five_failures_in_a_row_stop_the_step_while_others_finish(
    harness: Harness,
) -> None:
    """The streak is counted in the order items finish, not by index.

    p1 is still being read when p0, p2, p3, p4 and p5 fail with the same reason,
    so the step stops starting new items; p1 finishes, and p6 to p9 never start.
    """

    pages = [f"p{index}" for index in range(10)]
    sequence = await harness.sequence(TEXT_VALUE.key, pages)
    script().held.add("p1")
    for page in pages:
        if page != "p1":
            script().failures[page] = (
                "key_rejected",
                f"The key was refused for {page}",
            )

    step = asyncio.create_task(harness.run(harness.service(concurrency=2), sequence))
    await script().started_event("p5").wait()
    script().release("p1")
    with pytest.raises(NodeComputationError) as failure:
        await step

    assert script().started == ["p0", "p1", "p2", "p3", "p4", "p5"]
    assert script().cancelled == []
    assert failure.value.code == "items_failed"
    detail = failure.value.detail
    assert detail is not None
    assert (detail["count"], detail["total"], detail["attempted"]) == (5, 10, 6)
    items = listed_items(failure.value)
    assert [item["index"] for item in items] == [0, 2, 3, 4, 5]
    assert "stopped after 6 of 10 items" in str(failure.value)
    assert harness.progress.counts()[-1] == (6, 10)


async def test_a_success_between_failures_starts_the_count_again(
    harness: Harness,
) -> None:
    pages = [f"p{index}" for index in range(9)]
    sequence = await harness.sequence(TEXT_VALUE.key, pages)
    for page in pages:
        if page != "p4":
            script().failures[page] = (
                "key_rejected",
                f"The key was refused for {page}",
            )

    with pytest.raises(NodeComputationError) as failure:
        await harness.run(harness.service(), sequence)

    assert script().started == pages
    detail = failure.value.detail
    assert detail is not None
    assert (detail["count"], detail["attempted"]) == (8, 9)


async def test_failures_for_different_reasons_never_stop_the_step(
    harness: Harness,
) -> None:
    """Alternating reasons is a run of bad pages, not a refusing provider.

    The detail lists at most 200 items and counts them all.
    """

    pages = [f"p{index}" for index in range(206)]
    sequence = await harness.sequence(TEXT_VALUE.key, pages)
    for index, page in enumerate(pages[1:], start=1):
        code: FailureCode = "key_rejected" if index % 2 else "step_reported"
        script().failures[page] = (code, f"Cannot read {page}")

    with pytest.raises(NodeComputationError) as failure:
        await harness.run(harness.service(concurrency=4), sequence)

    detail = failure.value.detail
    assert detail is not None
    assert (detail["count"], detail["total"], detail["attempted"]) == (205, 206, 206)
    items = listed_items(failure.value)
    assert len(items) == 200
    assert [item["index"] for item in items] == list(range(1, 201))


async def test_items_that_all_fail_for_one_reason_fail_the_step_for_it(
    harness: Harness,
) -> None:
    """No page was read and every page says the same: that is the step's reason."""

    sequence = await harness.sequence(TEXT_VALUE.key, ["p0", "p1"])
    for page in ("p0", "p1"):
        script().failures[page] = ("key_rejected", "The provider refused the key")

    with pytest.raises(NodeComputationError) as failure:
        await harness.run(harness.service(), sequence)

    assert failure.value.code == "key_rejected"
    assert failure.value.detail == {"item_index": 0}


async def test_a_conversion_failure_is_recorded_for_its_item(
    harness: Harness,
) -> None:
    async def integer_to_text_except_13(value: int) -> str:
        if value == 13:
            raise ValueError("unlucky")
        return f"n{value}"

    picky = replace(
        INTEGER_TO_TEXT, id="test.integer_to_text", convert=integer_to_text_except_13
    )
    sequence = await harness.sequence(INTEGER_VALUE.key, [1, 2, 13, 4, 5])

    with pytest.raises(NodeComputationError) as failure:
        await harness.run(
            harness.service(concurrency=2),
            sequence,
            transforms={
                "text": (
                    EdgeTransform(
                        projection_path=None,
                        conversions=(picky,),
                        delivered=TEXT_VALUE.key,
                        label="numbers",
                    ),
                )
            },
        )

    assert script().started == ["n1", "n2", "n4", "n5"]
    assert failure.value.code == "items_failed"
    detail = failure.value.detail
    assert detail is not None
    items = listed_items(failure.value)
    assert [(item["index"], item["code"]) for item in items] == [
        (2, "conversion_failed")
    ]
    assert "test.integer_to_text" in str(items[0]["message"])


async def test_cancelling_the_step_cancels_the_items_in_flight_and_starts_no_more(
    harness: Harness,
) -> None:
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    script().held.update({"p0", "p1"})

    step = asyncio.create_task(harness.run(harness.service(concurrency=2), sequence))
    await script().started_event("p0").wait()
    await script().started_event("p1").wait()
    _ = step.cancel()
    with pytest.raises(asyncio.CancelledError):
        await step

    assert script().started == ["p0", "p1"]
    assert sorted(script().cancelled) == ["p0", "p1"]
    assert harness.progress.counts() == [(0, 5)]


async def test_a_mapped_output_names_the_item_each_result_came_from(
    harness: Harness,
) -> None:
    """The ids are the refs the step was mapped over, before their conversion."""

    numbers = await harness.sequence(INTEGER_VALUE.key, [1, 2, 3])

    outputs = await harness.run(
        harness.service(),
        numbers,
        transforms={
            "text": (
                EdgeTransform(
                    projection_path=None,
                    conversions=(INTEGER_TO_TEXT,),
                    delivered=TEXT_VALUE.key,
                    label="numbers",
                ),
            )
        },
    )

    mapped = outputs["text"]
    assert isinstance(mapped, ArtifactRefSequence)
    assert [await harness.text_of(ref) for ref in mapped.item_refs] == [
        "1",
        "2",
        "3",
    ]
    assert mapped.metadata["map_input"] == "text"
    assert mapped.metadata["source_sequence_id"] == str(numbers.sequence_id)
    assert mapped.metadata["source_item_ids"] == [
        str(ref.artifact_id) for ref in numbers.item_refs
    ]


# --- Remembered items (ADR 0027) ----------------------------------------------


class CountingItemStore(InMemoryResultStore):
    """The in-memory result store, counting what a mapped step asks of it."""

    def __init__(self) -> None:
        super().__init__()
        self.reads = 0
        self.writes = 0

    @override
    async def get_item_result(self, item_fingerprint: str) -> StoredItemResult | None:
        self.reads += 1
        return await super().get_item_result(item_fingerprint)

    @override
    async def put_item_result(
        self,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
    ) -> StoredItemResult:
        self.writes += 1
        return await super().put_item_result(item_fingerprint, outputs, output_metadata)


async def _texts(harness: Harness, outputs: Mapping[str, object]) -> list[str]:
    mapped = outputs["text"]
    assert isinstance(mapped, ArtifactRefSequence)
    return [await harness.text_of(ref) for ref in mapped.item_refs]


async def test_after_a_stop_only_the_unfinished_items_are_read(
    harness: Harness,
) -> None:
    store = CountingItemStore()
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    script().held.add("p2")
    stopped = asyncio.create_task(
        harness.run(harness.service(), sequence, item_store=store)
    )
    await script().started_event("p2").wait()
    _ = stopped.cancel()
    with pytest.raises(asyncio.CancelledError):
        await stopped
    assert script().started == ["p0", "p1", "p2"]

    SCRIPTS[0] = Script()
    harness.progress.frames.clear()
    outputs = await harness.run(harness.service(), sequence, item_store=store)

    assert script().started == ["p2", "p3", "p4"]
    assert await _texts(harness, outputs) == ["P0", "P1", "P2", "P3", "P4"]
    # The count starts at the two items the stopped run finished.
    assert harness.progress.counts() == [(2, 5), (3, 5), (4, 5), (5, 5)]


async def test_retrying_reads_only_the_failed_and_the_not_attempted_items(
    harness: Harness,
) -> None:
    store = CountingItemStore()
    pages = [f"p{index}" for index in range(8)]
    sequence = await harness.sequence(TEXT_VALUE.key, pages)
    # p0 succeeds, p1..p5 fail alike and stop the step; p6 and p7 are never tried.
    script().failures.update(
        {page: ("key_rejected", "The key was refused.") for page in pages[1:6]}
    )
    with pytest.raises(NodeComputationError) as stopped:
        await harness.run(harness.service(), sequence, item_store=store)
    assert stopped.value.code == "items_failed"
    assert script().started == pages[:6]

    SCRIPTS[0] = Script()
    outputs = await harness.run(harness.service(), sequence, item_store=store)

    assert script().started == pages[1:]
    assert await _texts(harness, outputs) == [page.upper() for page in pages]


async def test_a_finished_run_is_not_read_again(harness: Harness) -> None:
    store = CountingItemStore()
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    first = await harness.run(harness.service(), sequence, item_store=store)

    SCRIPTS[0] = Script()
    harness.progress.frames.clear()
    again = await harness.run(harness.service(), sequence, item_store=store)

    assert script().started == []
    assert again == first
    assert harness.progress.counts() == [(5, 5)]


async def test_removing_an_item_reads_nothing_for_a_step_that_ignores_position(
    harness: Harness,
) -> None:
    store = CountingItemStore()
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    await harness.run(harness.service(), sequence, item_store=store)
    shorter = ArtifactRefSequence.from_key(
        key=TEXT_VALUE.key,
        item_refs=[ref for index, ref in enumerate(sequence.item_refs) if index != 2],
    )

    SCRIPTS[0] = Script()
    outputs = await harness.run(harness.service(), shorter, item_store=store)

    assert script().started == []
    assert await _texts(harness, outputs) == ["P0", "P1", "P3", "P4"]


async def test_removing_an_item_rereads_the_items_after_it_for_an_index_sensitive_step(
    harness: Harness,
) -> None:
    store = CountingItemStore()
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    await harness.run(harness.service(), sequence, item_store=store, indexed=True)
    shorter = ArtifactRefSequence.from_key(
        key=TEXT_VALUE.key,
        item_refs=[ref for index, ref in enumerate(sequence.item_refs) if index != 2],
    )

    SCRIPTS[0] = Script()
    outputs = await harness.run(
        harness.service(), shorter, item_store=store, indexed=True
    )

    assert script().started == ["p3", "p4"]
    assert await _texts(harness, outputs) == ["P0", "P1", "P3", "P4"]


async def test_a_step_whose_base_moved_reads_every_item_again(
    harness: Harness,
) -> None:
    """A refresh, a setting or an engine change moves the base (ADR 0027)."""

    store = CountingItemStore()
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    await harness.run(harness.service(), sequence, item_store=store)

    SCRIPTS[0] = Script()
    await harness.run(harness.service(), sequence, item_store=store, base="c" * 64)

    assert script().started == PAGES


async def test_a_remembered_item_brings_back_the_metadata_it_recorded(
    harness: Harness,
) -> None:
    store = CountingItemStore()
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    script().record_metadata = True
    first = await harness.run(harness.service(), sequence, item_store=store)

    SCRIPTS[0] = Script()
    again = await harness.run(harness.service(), sequence, item_store=store)

    assert script().started == []
    mapped = again["text"]
    assert isinstance(mapped, ArtifactRefSequence)
    for page in PAGES:
        assert mapped.metadata[f"read_{page}"] is True
    assert mapped == first["text"]


async def test_without_a_store_no_item_is_remembered_and_every_item_is_read(
    harness: Harness,
) -> None:
    """``map_item_memo`` off hands the step no store; nothing else changes."""

    store = CountingItemStore()
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    await harness.run(harness.service(), sequence, item_store=store)
    reads, writes = store.reads, store.writes

    SCRIPTS[0] = Script()
    harness.progress.frames.clear()
    await harness.run(harness.service(), sequence, item_store=None)

    assert script().started == PAGES
    assert (store.reads, store.writes) == (reads, writes)
    assert harness.progress.counts() == [(0, 5), (1, 5), (2, 5), (3, 5), (4, 5), (5, 5)]


async def test_a_store_that_cannot_keep_an_item_still_lets_the_step_succeed(
    harness: Harness,
) -> None:
    class FailingWrites(CountingItemStore):
        @override
        async def put_item_result(
            self,
            item_fingerprint: str,
            outputs: Mapping[str, ArtifactOutputValue],
            output_metadata: JsonObject,
        ) -> StoredItemResult:
            raise RuntimeError("the database went away")

    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)

    outputs = await harness.run(harness.service(), sequence, item_store=FailingWrites())

    assert await _texts(harness, outputs) == ["P0", "P1", "P2", "P3", "P4"]


async def test_a_failed_mapped_step_is_one_span_that_never_quotes_the_failure(
    harness: Harness,
) -> None:
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    sequence = await harness.sequence(TEXT_VALUE.key, PAGES)
    script().failures["p1"] = ("step_reported", "Page p1 is blank")
    tracing.install_tracer_provider(provider)
    try:
        with pytest.raises(NodeComputationError):
            await harness.run(harness.service(concurrency=2), sequence)
    finally:
        tracing.install_tracer_provider(None)

    spans = [s for s in exporter.get_finished_spans() if s.name == "node.execute"]
    assert len(spans) == 1
    span = spans[0]
    assert span.attributes is not None
    assert span.attributes["grafy.node.mode"] == "map"
    assert span.attributes["grafy.node.id"] == "read"
    assert span.attributes["error.type"] == "NodeComputationError"
    assert span.status.status_code is StatusCode.ERROR
    # The message names a page of the document; only its type reaches the span.
    assert span.status.description == "NodeComputationError"
    assert span.events == ()
    assert "blank" not in " ".join(str(v) for v in span.attributes.values())
