"""Compute one node instance from the results its upstream instances stored.

The scheduler hands over a ``ComputationRequest``: the fingerprint to store under,
the expanded instance to compute, and the fingerprint of every upstream instance
this one reads from. Artifact upstreams are read from the Workspace-bound result
store. A service upstream is not stored: the runner builds that object from the
connected provider instance, with that instance's config and a context bound to
its address, and passes the object into the consumer. The object is built once
for the computation. A connection or origin aimed at a setting
(``config.<field>``), on the step or on a provider it builds, is resolved here and
laid over the typed config before the config model validates it. The runner
never writes a result: the scheduler appends the returned outputs under the
fingerprint it asked for (ADR 0020). A mapped step does write to the store, one
remembered item at a time (ADR 0027), when the computation carries an item base
and remembering items is switched on.

One call is independent of every other: the runner holds no state a computation
can disturb, so a scheduler may run any number of them concurrently.
"""

import asyncio
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from typing import cast
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import GRAPH_BOUNDARY_PORT
from grafy_core.kernel.results import ResultStore
from grafy_core.kernel.scheduler import ComputationRequest, ComputationRunner
from grafy_core.nodes import (
    NodeExecutionContext,
    NodePreviewReporter,
    NodeProgressReporter,
    UserFacingNodeError,
    bind_node_secret_config,
    bind_node_secrets,
)
from grafy_core.plugins import PluginRegistry, PluginRuntimeContext
from grafy_core.ports.node_secrets import NodeSecretResolverPort
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.execution import NodeRuntime, invalid_setting_detail
from grafy_core.service_contracts import BoundServiceProvider
from pydantic import ValidationError

from grafy_api.features.runs._engine.contract import NodeContractBinder, is_boundary
from grafy_api.features.runs._engine.contract_types import BoundNode, ServiceFeed
from grafy_api.features.runs._engine.edge_values import EdgeValueResolver
from grafy_api.features.runs._engine.node_execution import NodeExecutionService
from grafy_api.features.runs._engine.public_config import public_config
from grafy_api.features.runs.errors import NodeComputationError


class NodeComputationRunner:
    """The kernel's ``ComputationRunner`` for one Project and one result store."""

    def __init__(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        store: ResultStore,
        binder: NodeContractBinder,
        edge_values: EdgeValueResolver,
        node_execution: NodeExecutionService,
        node_secrets: NodeSecretResolverPort,
        progress_reporter_factory: Callable[[], NodeProgressReporter] | None = None,
        preview_reporter_factory: Callable[[], NodePreviewReporter] | None = None,
        map_item_memo: bool = True,
    ) -> None:
        self._workspace_id = workspace_id
        self._project_id = project_id
        self._store = store
        self._map_item_memo = map_item_memo
        self._binder = binder
        self._edge_values = edge_values
        self._node_execution = node_execution
        self._node_secrets = node_secrets
        self._progress_reporter_factory = progress_reporter_factory
        self._preview_reporter_factory = preview_reporter_factory

    async def __call__(
        self,
        request: ComputationRequest,
    ) -> Mapping[str, ArtifactOutputValue]:
        instance = request.instance
        upstream = await self._read_upstream(request)
        context = NodeExecutionContext(
            actor_user_id=request.actor_user_id,
            workspace_id=self._workspace_id,
            project_id=self._project_id,
            graph_id=instance.key.graph_id,
            node_id=instance.key.node_id,
            call_path=instance.key.call_path,
            fingerprint=request.fingerprint,
            progress_reporter=(
                self._progress_reporter_factory()
                if self._progress_reporter_factory
                else None
            ),
            preview_reporter=(
                self._preview_reporter_factory()
                if self._preview_reporter_factory
                else None
            ),
        )
        if is_boundary(instance):
            # A Graph's own input or output is no operator: the one value that
            # reaches it is what the interface port carries. A projection or
            # conversion on that edge still writes, because the next graph
            # reads a stored ref.
            slot = self._binder.boundary_input(instance, upstream)
            if slot is None:
                return {}
            value, transform = self._edge_values.describe(slot)
            if transform.rewrites:
                value = await self._edge_values.store(
                    value,
                    transform,
                    context,
                    port_name=slot.to_port,
                )
            return {GRAPH_BOUNDARY_PORT: value}

        unsupported, gated = await self._omitted_outputs(upstream)
        bound = self._binder.bind(
            instance,
            upstream,
            request.service_sources,
            unsupported,
            gated,
        )
        if bound.config_slots:
            # The settings a connection feeds replace the typed ones; the node's
            # config model still validates the result when the node runs.
            bound = replace(
                bound,
                config=await self._edge_values.resolve_config(
                    config=bound.config,
                    slots=bound.config_slots,
                    workspace_id=self._workspace_id,
                ),
            )
        # Secrets belong to the node that is about to run, so they are bound here,
        # once, to this Project's identity and to the operator's own declaration:
        # a node names a credential, it never names where one lives.
        context = bind_node_secrets(
            context,
            self._node_secrets,
            bound.registration.secret_inputs,
        )
        (
            service_inputs,
            bound_services,
            provider_records,
        ) = await self._build_service_inputs(request, bound, upstream)
        assembled = await self._edge_values.assemble_inputs(
            slots=bound.slots,
            ports=bound.ports,
            context=context,
        )
        inputs = dict(assembled.values)
        inputs.update(service_inputs)
        metadata: JsonObject | None = None
        if provider_records:
            # JsonObject values are ``object``; a list of records is one value.
            providers: object = list(provider_records)
            metadata = {"service_providers": providers}
        return await self._node_execution.execute(
            bound=bound,
            inputs=inputs,
            transforms=assembled.transforms,
            context=context,
            metadata=metadata,
            bound_services=bound_services,
            item_store=self._store if self._map_item_memo else None,
            map_base_fingerprint=request.map_base_fingerprint,
        )

    async def _omitted_outputs(
        self,
        upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
    ) -> tuple[dict[InstanceKey, dict[str, str]], dict[InstanceKey, dict[str, str]]]:
        """Read ``unsupported_outputs`` and ``gated_outputs`` from sibling artifacts.

        An optional output left empty by a service provider or an unconnected
        input is omitted from the stored result and named in metadata, so a
        downstream binder can explain why the port is empty.
        """

        from grafy_core.artifacts import ArtifactRefSequence

        unsupported: dict[InstanceKey, dict[str, str]] = {}
        gated: dict[InstanceKey, dict[str, str]] = {}
        for key, outputs in upstream.items():
            for value in outputs.values():
                if isinstance(value, ArtifactRefSequence):
                    metadata = value.metadata
                else:
                    stored = await self._edge_values.values.open(
                        value, self._workspace_id
                    )
                    metadata = stored.row.metadata
                raw_unsupported = metadata.get("unsupported_outputs")
                raw_gated = metadata.get("gated_outputs")
                found_any = False
                if isinstance(raw_unsupported, dict):
                    mapping = {
                        str(port): str(provider)
                        for port, provider in cast(
                            dict[object, object], raw_unsupported
                        ).items()
                        if isinstance(port, str) and isinstance(provider, str)
                    }
                    if mapping:
                        unsupported[key] = mapping
                        found_any = True
                if isinstance(raw_gated, dict):
                    mapping = {
                        str(port): str(input_label)
                        for port, input_label in cast(
                            dict[object, object], raw_gated
                        ).items()
                        if isinstance(port, str) and isinstance(input_label, str)
                    }
                    if mapping:
                        gated[key] = mapping
                        found_any = True
                if found_any:
                    break
        return unsupported, gated

    async def _read_upstream(
        self, request: ComputationRequest
    ) -> dict[InstanceKey, Mapping[str, ArtifactOutputValue]]:
        instance = request.instance
        service_keys = set(request.service_sources)
        # A provider's settings may read stored outputs too; its consumer builds
        # it, so those are read here with the consumer's own.
        connections = [
            *instance.connections,
            *(
                connection
                for provider in request.service_sources.values()
                for connection in provider.connections
            ),
        ]
        sources = sorted(
            {
                connection.source
                for connection in connections
                if connection.source not in service_keys
            },
            key=lambda key: key.sort_key,
        )
        results = await asyncio.gather(
            *(self._stored_output(request, source) for source in sources)
        )
        return dict(zip(sources, results, strict=True))

    async def _stored_output(
        self,
        request: ComputationRequest,
        source: InstanceKey,
    ) -> Mapping[str, ArtifactOutputValue]:
        fingerprint = request.upstream_fingerprints.get(source)
        if fingerprint is None:
            raise NodeComputationError(
                f"Node {request.instance.key.node_id!r} is fed by an instance the "
                "computation was given no fingerprint for"
            )
        stored = await self._store.get_result(fingerprint)
        if stored is None:
            raise NodeComputationError(
                f"Node {request.instance.key.node_id!r} reads the result stored "
                f"under fingerprint {fingerprint}, which the result store does not "
                "hold"
            )
        return stored.outputs

    async def _build_service_inputs(
        self,
        request: ComputationRequest,
        bound: BoundNode,
        upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
    ) -> tuple[dict[str, object], dict[str, BoundServiceProvider], list[JsonObject]]:
        """Build each connected service once, and the credential-free record of it.

        The provider does not go through ``NodeRuntime.run_node``. That path
        persists outputs, and a service output is not stored. The context is
        bound to the provider's address, so ``context.secrets`` reads the
        provider's key rather than the consumer's.
        """

        consumer_id = request.instance.key.node_id
        values: dict[str, object] = {}
        providers: dict[str, BoundServiceProvider] = {}
        records: list[JsonObject] = []
        for feed in bound.service_feeds:
            value, provider, record = await self._build_service(
                consumer_id, request, feed, upstream
            )
            values[feed.to_port] = value
            providers[feed.to_port] = provider
            records.append(record)
        return values, providers, records

    async def _build_service(
        self,
        consumer_id: str,
        request: ComputationRequest,
        feed: ServiceFeed,
        upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
    ) -> tuple[object, BoundServiceProvider, JsonObject]:
        source = feed.source
        provider_id = source.key.node_id
        node, registration = self._binder.build_node(source.node)
        # Every failure below is the engine's, so each one names it.
        engine: dict[str, object] = {"provider_node_id": provider_id}
        try:
            config = await self._edge_values.resolve_config(
                config=source.node.config_dict(),
                slots=self._binder.bind_service_config(source, registration, upstream),
                workspace_id=self._workspace_id,
            )
        except NodeComputationError as exc:
            raise NodeComputationError.caused_by(
                f"Node {consumer_id!r} could not build the service from node "
                f"{provider_id!r}: {exc}",
                exc,
                extra=engine,
            ) from exc
        try:
            validated_config = node.config_contract.model.model_validate(config)
        except ValidationError as exc:
            raise NodeComputationError(
                f"Node {consumer_id!r} could not build the service from node "
                f"{provider_id!r} ({type(exc).__name__})",
                code="invalid_setting",
                detail={**invalid_setting_detail(exc), **engine},
            ) from exc
        try:
            empty_inputs = node.input_contract.model.model_validate({})
        except ValidationError as exc:
            raise _service_build_error(consumer_id, provider_id, exc) from exc
        context = bind_node_secret_config(
            bind_node_secrets(
                NodeExecutionContext(
                    actor_user_id=request.actor_user_id,
                    workspace_id=self._workspace_id,
                    project_id=self._project_id,
                    graph_id=source.key.graph_id,
                    node_id=source.key.node_id,
                    call_path=source.key.call_path,
                    fingerprint=request.upstream_fingerprints.get(source.key),
                ),
                self._node_secrets,
                registration.secret_inputs,
            ),
            validated_config,
        )
        try:
            produced = await node.run(context, validated_config, empty_inputs)
        except UserFacingNodeError as exc:
            # A missing or refused key surfaces here for an engine that reads it
            # while it is built; its code survives, and names the engine.
            raise NodeComputationError.caused_by(
                f"Node {consumer_id!r} could not build the service from node "
                f"{provider_id!r}: {exc}",
                exc,
                extra=engine,
            ) from exc
        except Exception as exc:
            raise _service_build_error(consumer_id, provider_id, exc) from exc
        try:
            validated_output = node.output_contract.model.model_validate(produced)
        except ValidationError as exc:
            raise _service_build_error(consumer_id, provider_id, exc) from exc
        output_port = node.output_contract.ports[feed.from_port]
        (contract,) = output_port.service_contracts
        provider = BoundServiceProvider(
            title=registration.title,
            contract=contract,
            features=frozenset(
                feature
                for entry in output_port.service_features
                if entry.contract == contract
                for feature in entry.features
            ),
        )
        return (
            getattr(validated_output, feed.from_port),
            provider,
            {
                "input": feed.to_port,
                "operator_id": node.operator_id,
                "operator_version": node.operator_version,
                "config": public_config(config),
            },
        )


def _service_build_error(
    consumer_id: str,
    provider_id: str,
    exc: Exception,
) -> NodeComputationError:
    """Name the provider without copying an exception that might carry a secret."""

    return NodeComputationError(
        f"Node {consumer_id!r} could not build the service from node "
        f"{provider_id!r} ({type(exc).__name__})",
        code="internal",
        detail={"provider_node_id": provider_id},
    )


class NodeComputationRunnerFactory:
    """Builds the kernel ``ComputationRunner`` for one Project.

    The adapters are the same ones the rest of the workbench runs nodes with, and
    every ``for_project`` call returns a fresh runner over the caller's result
    store: nothing is shared between Projects and nothing a runner mutates
    outlives one computation.

    ``plugin_context`` is what an operator needing runtime services -- storage,
    a workbench workspace -- is built with; an operator that needs none is built
    from its class and the runner works without one. ``node_secrets`` is what a
    node reads its own credential through: the runner binds it to the executing
    node on that node's execution context, while the secret revisions that make a
    node stale enter its fingerprint outside the runner. ``map_item_memo`` off
    makes every mapped step read every item, remembering none (the rollback of
    ADR 0027).
    """

    def __init__(
        self,
        *,
        registry: PluginRegistry,
        runtime: NodeRuntime,
        node_secrets: NodeSecretResolverPort,
        values: ArtifactValues,
        max_map_concurrency: int = 1,
        plugin_context: PluginRuntimeContext | None = None,
        progress_reporter_factory: Callable[[], NodeProgressReporter] | None = None,
        preview_reporter_factory: Callable[[], NodePreviewReporter] | None = None,
        map_item_memo: bool = True,
    ) -> None:
        self._map_item_memo = map_item_memo
        self._binder = NodeContractBinder(
            registry=registry,
            plugin_context=plugin_context,
        )
        self._edge_values = EdgeValueResolver(values=values)
        self._node_execution = NodeExecutionService(
            runtime=runtime,
            max_map_concurrency=max_map_concurrency,
        )
        self._node_secrets = node_secrets
        self._progress_reporter_factory = progress_reporter_factory
        self._preview_reporter_factory = preview_reporter_factory

    def for_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        store: ResultStore,
    ) -> ComputationRunner:
        return NodeComputationRunner(
            workspace_id=workspace_id,
            project_id=project_id,
            store=store,
            binder=self._binder,
            edge_values=self._edge_values,
            node_execution=self._node_execution,
            node_secrets=self._node_secrets,
            progress_reporter_factory=self._progress_reporter_factory,
            preview_reporter_factory=self._preview_reporter_factory,
            map_item_memo=self._map_item_memo,
        )


__all__: Sequence[str] = ["NodeComputationRunner", "NodeComputationRunnerFactory"]
