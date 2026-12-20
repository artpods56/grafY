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
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    JsonObject,
)
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.nodes import NodeExecutionContext, PortShape
from grafy_core.runtime.edge_transform import EdgeTransform, EdgeTransformError
from grafy_core.runtime.execution import NodeRuntime
from grafy_core.runtime.invocation import InvocationMode
from grafy_core.runtime.persistence import PersistedNodeOutput
from grafy_core.contracts.services import BoundServiceProvider

from grafy_api.features.runs._engine.contract_types import BoundNode
from grafy_api.features.runs._engine.map_failures import (
    ABORT_AFTER_SAME_FAILURES,
    ItemFailure,
    MappedItemError,
    SameFailureStreak,
    items_failure,
)
from grafy_api.features.runs._engine.map_memo import ItemMemo, MapItemStore
from grafy_api.features.runs._engine.map_progress import (
    ITEMS_PROGRESS_INTERVAL_SECONDS,
    ItemsProgress,
)
from grafy_api.features.runs.errors import NodeComputationError

from grafy_api.features.runs._engine.map_sequences import (
    collect_sequences,
    single_item_sequence,
    validate_map_inputs,
)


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
        if bound.invocation.mode is InvocationMode.MAP:
            memo = (
                None
                if item_store is None or map_base_fingerprint is None
                else ItemMemo(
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
        memo: ItemMemo | None = None,
    ) -> dict[str, ArtifactOutputValue]:
        node = bound.node
        contracts = bound.resolved_contracts
        sequences, item_count = validate_map_inputs(bound, inputs, transforms)
        item_metadata: list[JsonObject] = [{} for _ in range(item_count)]
        limiter = asyncio.Semaphore(self._max_map_concurrency)
        results: list[PersistedNodeOutput | None] = [None] * item_count
        failures: list[ItemFailure] = []
        streak = SameFailureStreak(ABORT_AFTER_SAME_FAILURES)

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
        progress = ItemsProgress(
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
                        single_item_sequence(ref)
                        if input_ports[name].shape is PortShape.MANY
                        else ref
                    )
                item_context = replace(
                    context,
                    output_metadata=item_metadata[index],
                    invocation_index=index,
                    invocation_path=(*context.invocation_path, index),
                )
                failure: ItemFailure | None = None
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
                    failure = ItemFailure(
                        index=index,
                        error=NodeComputationError.caused_by(
                            str(exc), exc, extra={"item_index": index}
                        ),
                        message=str(exc),
                    )
                except Exception as exc:
                    error = MappedItemError(
                        operator_id=node.operator_id,
                        mapped_refs=mapped_refs,
                        index=index,
                        cause=exc,
                    )
                    error.__cause__ = exc
                    failure = ItemFailure(
                        index=index,
                        error=error,
                        message=error.reason or str(error),
                    )
                else:
                    if isinstance(result, PersistedNodeOutput):
                        results[index] = result
                    else:
                        failure = ItemFailure(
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
            raise items_failure(
                operator_id=node.operator_id,
                failures=failures,
                total=item_count,
                attempted=attempted,
                succeeded=sum(result is not None for result in results),
            )

        return collect_sequences(
            bound, sequences, context, results, item_metadata, metadata
        )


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


__all__ = ["NodeExecutionService"]
