"""Execution semantics for one bound node: run it once, or once per item.

The connections that feed a node decide which: a connection in ``map`` collection
mode carries a sequence and the node runs once per item of it, every map-driven
input advancing together. Everything else about the node is already resolved by
the binder -- operator, contracts, artifact type bindings, input values -- and the
result is a plain ``port -> artifact`` mapping the scheduler stores under the
instance's fingerprint. Nothing here caches or remembers a result: reuse is the
result store's job (ADR 0020).

A mapped step runs every item to the end. One failed item does not stop the
others, so a list of 200 pages with two bad ones still reads the other 198, and
the step then fails with ``items_failed`` naming each failed item. It stops early
only after ``ABORT_AFTER_SAME_FAILURES`` items in a row (in the order they
finished) failed for the same reason, which is a provider refusing every request
rather than a bad page; the items already started finish, and the rest are not
attempted. While it runs, the step reports how many items have finished in a
progress frame of its own (``unit: "items"``).

Each finished item is remembered under its item key (ADR 0027) the moment it
succeeds, when the caller hands over a store and the step's item base. Before
any item is scheduled every item is looked up, and a remembered one is not run
again: a step that stopped or failed part way reads only what it has not
finished. Its count starts at the remembered items.
"""

import asyncio
import copy
import json
import logging
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Final, Protocol
from uuid import NAMESPACE_URL, uuid5

from grafy_api import tracing
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    JsonObject,
)
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.run_failures import (
    FailureCode,
    failure_code_of,
    failure_detail_of,
)
from grafy_core.kernel.fingerprints import map_item_fingerprint
from grafy_core.kernel.results import StoredItemResult
from grafy_core.node_context import MAP_ITEMS_PROGRESS_UNIT
from grafy_core.nodes import NodeExecutionContext, PortShape, UserFacingNodeError
from grafy_core.runtime.edge_transform import EdgeTransform, EdgeTransformError
from grafy_core.runtime.execution import NodeRunError, NodeRuntime
from grafy_core.runtime.invocation import InvocationMode
from grafy_core.runtime.persistence import PersistedNodeOutput
from grafy_core.service_contracts import BoundServiceProvider

from grafy_api.runs.contract import BoundNode
from grafy_api.runs.errors import NodeComputationError


logger = logging.getLogger(__name__)

#: Items in a row, in the order they finished, that fail for the same reason
#: before a mapped step stops starting new ones.
ABORT_AFTER_SAME_FAILURES: Final = 5
#: The most failed items an ``items_failed`` detail lists, and the longest
#: sentence it keeps for one.
MAX_LISTED_ITEM_FAILURES: Final = 200
MAX_ITEM_FAILURE_MESSAGE_LENGTH: Final = 300
#: The shortest gap between two items counts of one mapped step: at most four
#: frames a second.
ITEMS_PROGRESS_INTERVAL_SECONDS: Final = 0.25


class MapItemStore(Protocol):
    """Where a mapped step's finished items are remembered (the result store)."""

    async def get_item_result(
        self, item_fingerprint: str
    ) -> StoredItemResult | None: ...

    async def put_item_result(
        self,
        item_fingerprint: str,
        outputs: Mapping[str, ArtifactOutputValue],
        output_metadata: JsonObject,
    ) -> StoredItemResult: ...


@dataclass(frozen=True, slots=True)
class _ItemMemo:
    """The item keys of one mapped step, and the store they are remembered in."""

    store: MapItemStore
    base: str
    index_sensitive: bool

    def key(self, mapped_refs: Mapping[str, ArtifactRef], index: int) -> str:
        return map_item_fingerprint(
            self.base,
            [str(ref.artifact_id) for ref in mapped_refs.values()],
            index=index if self.index_sensitive else None,
        )

    async def remember(
        self,
        key: str,
        result: PersistedNodeOutput,
        output_metadata: JsonObject,
    ) -> None:
        """Keep a finished item; a store that cannot keep it costs a re-read only."""

        outputs: dict[str, ArtifactOutputValue] = {}
        for name, value in result.values.items():
            if not isinstance(value, ArtifactRef):
                # The step fails on this output anyway; nothing worth keeping.
                return
            outputs[name] = value
        try:
            _ = await self.store.put_item_result(
                key, outputs, copy.deepcopy(output_metadata)
            )
        except Exception:
            logger.warning(
                "A finished map item could not be remembered; it will be read "
                "again next time",
                exc_info=True,
            )


class _MappedItemError(NodeComputationError):
    """One MAP item failed.

    It keeps the code and detail of what failed the item, and names the item.
    ``reason`` is the cause's own sentence when it is safe to show, else ``None``.
    """

    def __init__(
        self,
        *,
        operator_id: str,
        mapped_refs: Mapping[str, ArtifactRef],
        index: int,
        cause: Exception,
    ) -> None:
        self.index = index
        if len(mapped_refs) == 1:
            map_input, ref = next(iter(mapped_refs.items()))
            message = (
                f"Node {operator_id!r} MAP input {map_input!r} failed at "
                f"item {index} ({ref.artifact_id})"
            )
        else:
            refs = ", ".join(
                f"{name}={ref.artifact_id}" for name, ref in mapped_refs.items()
            )
            message = f"Node {operator_id!r} MAP inputs failed at item {index} ({refs})"
        self.reason: str | None = None
        if isinstance(cause, NodeRunError | UserFacingNodeError):
            self.reason = _own_sentence(cause)
            message = f"{message}: {cause}"
        super().__init__(
            message,
            code=failure_code_of(cause),
            detail={**(failure_detail_of(cause) or {}), "item_index": index},
        )


@dataclass(frozen=True, slots=True)
class _ItemFailure:
    """Why one item of a mapped step failed."""

    index: int
    error: NodeComputationError
    message: str

    @property
    def code(self) -> FailureCode:
        return failure_code_of(self.error)


class _SameFailureStreak:
    """The abort rule: stop after a run of items failing for the same reason.

    Items are recorded in the order they finish. A success, or a failure for a
    different reason, starts the count again.
    """

    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._code: FailureCode | None = None
        self._count = 0
        self.tripped = False

    def succeeded(self) -> None:
        self._code = None
        self._count = 0

    def failed(self, code: FailureCode) -> None:
        if code == self._code:
            self._count += 1
        else:
            self._code = code
            self._count = 1
        if self._count >= self._limit:
            self.tripped = True


class _ItemsProgress:
    """A mapped step's own count of finished items, at most one frame per interval.

    A frame held back by the interval goes out when the interval ends, so the
    count a client shows is never more than one interval behind.
    """

    def __init__(
        self,
        context: NodeExecutionContext,
        *,
        total: int,
        interval: float,
        clock: Callable[[], float],
        already_finished: int = 0,
    ) -> None:
        self._context = context
        self._total = total
        self._interval = interval
        self._clock = clock
        self._finished = already_finished
        self._sent: int | None = None
        self._sent_at: float | None = None
        self._pending: asyncio.Task[None] | None = None

    async def start(self) -> None:
        await self._send()

    async def finished_one(self) -> None:
        self._finished += 1
        if self._sent_at is None:
            await self._send()
            return
        wait = self._sent_at + self._interval - self._clock()
        if wait <= 0:
            await self._send()
            return
        if self._pending is None:
            self._pending = asyncio.create_task(
                self._send_after(wait),
                name="grafy-map-items-progress",
            )

    async def finish(self) -> None:
        """Send the last count now, whatever the interval says."""

        self.stop()
        await self._send()

    def stop(self) -> None:
        if self._pending is not None:
            _ = self._pending.cancel()
            self._pending = None

    async def _send_after(self, wait: float) -> None:
        await asyncio.sleep(wait)
        self._pending = None
        await self._send()

    async def _send(self) -> None:
        if self._sent == self._finished:
            return
        self._sent = self._finished
        self._sent_at = self._clock()
        await self._context.progress(
            MAP_ITEMS_PROGRESS_UNIT,
            current=self._finished,
            total=self._total,
            unit=MAP_ITEMS_PROGRESS_UNIT,
        )


def _own_sentence(error: BaseException) -> str:
    """What the step itself said, without the runtime's prefix when it said it."""

    current: BaseException | None = error
    while current is not None:
        if isinstance(current, UserFacingNodeError):
            return str(current)
        current = current.__cause__
    return str(error)


class NodeExecutionService:
    """Run the ONCE or MAP semantics of one node instance."""

    def __init__(
        self,
        *,
        runtime: NodeRuntime,
        max_map_concurrency: int = 1,
        items_progress_interval: float = ITEMS_PROGRESS_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if max_map_concurrency < 1:
            raise ValueError("MAP max concurrency must be at least one")
        if items_progress_interval < 0:
            raise ValueError("MAP progress interval must not be negative")
        self._runtime = runtime
        self._max_map_concurrency = max_map_concurrency
        self._items_progress_interval = items_progress_interval
        self._clock = clock

    async def execute(
        self,
        *,
        bound: BoundNode,
        inputs: Mapping[str, object],
        context: NodeExecutionContext,
        transforms: Mapping[str, Sequence[EdgeTransform]] | None = None,
        metadata: JsonObject | None = None,
        bound_services: Mapping[str, BoundServiceProvider] | None = None,
        item_store: MapItemStore | None = None,
        map_base_fingerprint: str | None = None,
    ) -> dict[str, ArtifactOutputValue]:
        """Run the node once, or once per item of its map-mode inputs.

        A mapped step remembers its finished items in ``item_store`` under keys
        derived from ``map_base_fingerprint``; without both it remembers nothing
        and reads every item.
        """
        attributes = {
            "grafy.workspace_id": str(context.workspace_id),
            "grafy.node.class": bound.registration.node_class.__name__,
            "grafy.node.mode": bound.invocation.mode.value,
        }
        if context.project_id is not None:
            attributes["grafy.project_id"] = str(context.project_id)
        if context.graph_id is not None:
            attributes["grafy.graph_id"] = context.graph_id
        if context.node_id is not None:
            attributes["grafy.node.id"] = context.node_id
        with tracing.span("node.execute", scope=__name__, attributes=attributes):
            if bound.invocation.mode is InvocationMode.MAP:
                memo = (
                    None
                    if item_store is None or map_base_fingerprint is None
                    else _ItemMemo(
                        store=item_store,
                        base=map_base_fingerprint,
                        index_sensitive=bound.registration.index_sensitive,
                    )
                )
                return await self._run_mapped(
                    bound=bound,
                    inputs=inputs,
                    transforms=transforms or {},
                    context=context,
                    metadata=metadata,
                    bound_services=bound_services,
                    memo=memo,
                )
            result = await self._runtime.run_node(
                bound.node,
                context,
                inputs,
                config=bound.config,
                artifact_type_bindings=bound.artifact_type_bindings,
                transforms=transforms,
                metadata=metadata,
                bound_services=bound_services,
            )
            return _persisted_outputs(bound, result)

    async def _run_mapped(
        self,
        *,
        bound: BoundNode,
        inputs: Mapping[str, object],
        transforms: Mapping[str, Sequence[EdgeTransform]],
        context: NodeExecutionContext,
        metadata: JsonObject | None = None,
        bound_services: Mapping[str, BoundServiceProvider] | None = None,
        memo: _ItemMemo | None = None,
    ) -> dict[str, ArtifactOutputValue]:
        node = bound.node
        map_inputs = bound.invocation.map_inputs
        contracts = bound.resolved_contracts
        output_contract = contracts.output_contract

        sequences: dict[str, ArtifactRefSequence] = {}
        for map_input in map_inputs:
            raw_sequence = inputs.get(map_input)
            if not isinstance(raw_sequence, ArtifactRefSequence):
                raise NodeComputationError(
                    f"Node {node.operator_id!r} MAP input {map_input!r} expected an "
                    f"ArtifactRefSequence, got {type(raw_sequence).__name__}"
                )
            if not raw_sequence.item_refs:
                # The list this step runs once per item is empty: nothing to read
                # yet, which the author fixes by giving it something.
                raise NodeComputationError(
                    f"Node {node.operator_id!r} MAP input {map_input!r} must not be "
                    "empty",
                    code="missing_input",
                    detail={"port": map_input},
                )
            input_port = contracts.input_contract.ports[map_input]
            accepted_types = input_port.accepted_types
            if not accepted_types:
                raise NodeComputationError(
                    f"Node {node.operator_id!r} MAP input {map_input!r} has an "
                    "unresolved artifact type contract"
                )
            sequence_key = _mapped_delivered_type(
                raw_sequence,
                transforms.get(map_input, ()),
            )
            if sequence_key not in accepted_types:
                expected = ", ".join(
                    f"{key.id}@{key.schema_version}" for key in accepted_types
                )
                raise NodeComputationError(
                    f"Node {node.operator_id!r} MAP input {map_input!r} expected "
                    f"{expected}, got "
                    f"{sequence_key.id}@{sequence_key.schema_version}"
                )
            if len(map_inputs) > 1 and not raw_sequence.ordered:
                raise NodeComputationError(
                    f"Node {node.operator_id!r} MAP inputs cannot pair unordered "
                    f"sequence {map_input!r}"
                )
            sequences[map_input] = raw_sequence

        first_sequence = next(iter(sequences.values()))
        item_count = len(first_sequence.item_refs)
        if any(
            len(sequence.item_refs) != item_count for sequence in sequences.values()
        ):
            lengths = ", ".join(
                f"{name}={len(sequence.item_refs)}"
                for name, sequence in sequences.items()
            )
            raise NodeComputationError(
                f"Node {node.operator_id!r} MAP inputs have different lengths: "
                f"{lengths}"
            )

        refs_by_output: dict[str, list[ArtifactRef]] = {
            name: []
            for name, port in output_contract.ports.items()
            if port.kind != "service"
        }
        item_metadata: list[JsonObject] = [{} for _ in range(item_count)]
        limiter = asyncio.Semaphore(self._max_map_concurrency)
        results: list[PersistedNodeOutput | None] = [None] * item_count
        failures: list[_ItemFailure] = []
        streak = _SameFailureStreak(ABORT_AFTER_SAME_FAILURES)

        def refs_at(index: int) -> dict[str, ArtifactRef]:
            return {
                name: sequence.item_refs[index] for name, sequence in sequences.items()
            }

        # Every item is looked up before any is scheduled: a remembered item is
        # finished already and is never run again.
        remembered: set[int] = set()
        if memo is not None:
            for index in range(item_count):
                stored = await memo.store.get_item_result(
                    memo.key(refs_at(index), index)
                )
                if stored is None:
                    continue
                results[index] = PersistedNodeOutput(values=dict(stored.outputs))
                item_metadata[index] = copy.deepcopy(stored.output_metadata)
                remembered.add(index)
        attempted = len(remembered)
        progress = _ItemsProgress(
            context,
            total=item_count,
            interval=self._items_progress_interval,
            clock=self._clock,
            already_finished=len(remembered),
        )

        async def run_item(index: int) -> None:
            nonlocal attempted
            mapped_refs = refs_at(index)
            async with limiter:
                if streak.tripped:
                    return
                attempted += 1
                item_inputs = dict(inputs)
                input_ports = contracts.input_contract.ports
                for name, ref in mapped_refs.items():
                    item_inputs[name] = (
                        _single_item_sequence(ref)
                        if input_ports[name].shape is PortShape.MANY
                        else ref
                    )
                item_context = replace(
                    context,
                    output_metadata=item_metadata[index],
                    invocation_index=index,
                    invocation_path=(*context.invocation_path, index),
                )
                failure: _ItemFailure | None = None
                try:
                    result = await self._runtime.run_node(
                        bound.node,
                        item_context,
                        item_inputs,
                        config=bound.config,
                        artifact_type_bindings=bound.artifact_type_bindings,
                        transforms=transforms,
                        metadata=metadata,
                        bound_services=bound_services,
                    )
                except EdgeTransformError as exc:
                    # The item's own value could not be converted for this
                    # step: a conversion failure of that item, not of the step.
                    failure = _ItemFailure(
                        index=index,
                        error=NodeComputationError.caused_by(
                            str(exc), exc, extra={"item_index": index}
                        ),
                        message=str(exc),
                    )
                except Exception as exc:
                    error = _MappedItemError(
                        operator_id=node.operator_id,
                        mapped_refs=mapped_refs,
                        index=index,
                        cause=exc,
                    )
                    error.__cause__ = exc
                    failure = _ItemFailure(
                        index=index,
                        error=error,
                        message=error.reason or str(error),
                    )
                else:
                    if isinstance(result, PersistedNodeOutput):
                        results[index] = result
                    else:
                        failure = _ItemFailure(
                            index=index,
                            error=NodeComputationError(
                                f"Node {node.operator_id!r} MAP output at item "
                                f"{index} was not persisted"
                            ),
                            message="The step's output was not stored",
                        )
                if failure is None:
                    streak.succeeded()
                    item_result = results[index]
                    if memo is not None and item_result is not None:
                        await memo.remember(
                            memo.key(mapped_refs, index),
                            item_result,
                            item_metadata[index],
                        )
                else:
                    failures.append(failure)
                    streak.failed(failure.code)
            await progress.finished_one()

        await progress.start()
        try:
            async with asyncio.TaskGroup() as task_group:
                for index in range(item_count):
                    if index in remembered:
                        continue
                    _ = task_group.create_task(
                        run_item(index),
                        name=f"grafy-map-{context.node_id}-{index}",
                    )
        finally:
            progress.stop()
        await progress.finish()

        if failures:
            raise _items_failure(
                operator_id=node.operator_id,
                failures=failures,
                total=item_count,
                attempted=attempted,
                succeeded=sum(result is not None for result in results),
            )

        item_results = [result for result in results if result is not None]
        for index, item_result in enumerate(item_results):
            for name, output_port in output_contract.ports.items():
                if output_port.kind == "service":
                    continue
                value = item_result.values.get(name)
                if value is None and not output_port.required:
                    continue
                if not isinstance(value, ArtifactRef):
                    raise NodeComputationError(
                        f"Node {node.operator_id!r} MAP output {name!r} at item "
                        f"{index} expected an ArtifactRef, got "
                        f"{type(value).__name__}"
                    )
                refs_by_output[name].append(value)

        values: dict[str, ArtifactOutputValue] = {}
        for name, output_port in output_contract.ports.items():
            if item_count and not output_port.required:
                if not refs_by_output[name]:
                    continue
                if len(refs_by_output[name]) != item_count:
                    raise NodeComputationError(
                        f"Node {node.operator_id!r} MAP output {name!r} was only "
                        "produced for some items; cannot preserve sequence alignment"
                    )
            if not isinstance(output_port.produces, ArtifactTypeKey):
                raise NodeComputationError(
                    f"Node {node.operator_id!r} MAP output {name!r} has an "
                    "unresolved artifact type contract"
                )
            identity: dict[str, object] = {
                "node_id": context.node_id,
                "call_path": list(context.call_path),
                "output": name,
                "items": [str(ref.artifact_id) for ref in refs_by_output[name]],
            }
            sequence_metadata: dict[str, object] = {
                "invocation_mode": InvocationMode.MAP.value
            }
            if metadata:
                sequence_metadata.update(metadata)
            for recorded in item_metadata:
                sequence_metadata.update(recorded)
            if len(sequences) == 1:
                identity["source"] = str(first_sequence.sequence_id)
                sequence_metadata["map_input"] = next(iter(sequences))
                sequence_metadata["source_sequence_id"] = str(
                    first_sequence.sequence_id
                )
                # The refs the step was mapped over, before any conversion: item
                # k of the output came from source item k.
                sequence_metadata["source_item_ids"] = [
                    str(ref.artifact_id) for ref in first_sequence.item_refs
                ]
            else:
                source_ids = [
                    str(sequence.sequence_id) for sequence in sequences.values()
                ]
                identity["sources"] = source_ids
                sequence_metadata["map_inputs"] = list(map_inputs)
                sequence_metadata["source_sequence_ids"] = source_ids
            values[name] = ArtifactRefSequence(
                sequence_id=uuid5(NAMESPACE_URL, _canonical(identity)),
                artifact_type=output_port.produces.id,
                schema_version=output_port.produces.schema_version,
                item_refs=refs_by_output[name],
                ordered=first_sequence.ordered,
                index_key=first_sequence.index_key,
                metadata=sequence_metadata,
            )
        return values


def _items_failure(
    *,
    operator_id: str,
    failures: Sequence[_ItemFailure],
    total: int,
    attempted: int,
    succeeded: int,
) -> NodeComputationError:
    """The one failure a mapped step ends with when any of its items failed.

    When no item succeeded and every failure has the same reason, that reason
    is the step's: a key nobody added fails every page alike, and the client
    offers to add the key rather than to retry pages. Otherwise the step failed
    ``items_failed``, listing each failed item by index.
    """

    ordered = sorted(failures, key=lambda failure: failure.index)
    first = ordered[0]
    if succeeded == 0 and len({failure.code for failure in ordered}) == 1:
        uniform = NodeComputationError.caused_by(str(first.error), first.error)
        uniform.__cause__ = first.error.__cause__
        return uniform
    message = (
        f"Node {operator_id!r} MAP failed at {len(ordered)} of {total} items, "
        f"starting with item {first.index}: {first.message}"
    )
    if attempted < total:
        message = f"{message} (stopped after {attempted} of {total} items)"
    failed = NodeComputationError(
        message,
        code="items_failed",
        detail={
            "items": [
                {
                    "index": failure.index,
                    "code": failure.code,
                    "message": _bounded(failure.message),
                }
                for failure in ordered[:MAX_LISTED_ITEM_FAILURES]
            ],
            "count": len(ordered),
            "total": total,
            "attempted": attempted,
            "first": first.index,
        },
    )
    failed.__cause__ = first.error
    return failed


def _bounded(message: str) -> str:
    if len(message) <= MAX_ITEM_FAILURE_MESSAGE_LENGTH:
        return message
    return f"{message[: MAX_ITEM_FAILURE_MESSAGE_LENGTH - 1]}…"


def _persisted_outputs(
    bound: BoundNode,
    result: PersistedNodeOutput | object,
) -> dict[str, ArtifactOutputValue]:
    if not isinstance(result, PersistedNodeOutput):
        return {}
    outputs: dict[str, ArtifactOutputValue] = {}
    for name in bound.resolved_contracts.output_contract.ports:
        value = result.values.get(name)
        if isinstance(value, ArtifactRef | ArtifactRefSequence):
            outputs[name] = value
    return outputs


def _canonical(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _mapped_delivered_type(
    sequence: ArtifactRefSequence,
    transforms: Sequence[EdgeTransform],
) -> ArtifactTypeKey:
    """The type a mapped sequence delivers after its edge transform.

    The sequence object keeps the source artifact type. The port was checked
    against the type the conversion delivers.
    """

    if transforms:
        return transforms[0].delivered
    return ArtifactTypeKey(sequence.artifact_type, sequence.schema_version)


def _single_item_sequence(ref: ArtifactRef) -> ArtifactRefSequence:
    """Hand one mapped item to a sequence input as a sequence of one."""
    identity = _canonical({"item": str(ref.artifact_id)})
    return ArtifactRefSequence(
        sequence_id=uuid5(NAMESPACE_URL, identity),
        artifact_type=ref.artifact_type,
        schema_version=ref.schema_version,
        item_refs=[ref],
    )


__all__ = ["MapItemStore", "NodeExecutionService"]
