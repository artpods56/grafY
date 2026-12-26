"""Resolve connected providers in the provider node’s own secret context."""

from collections.abc import Mapping
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.scheduler import ComputationRequest
from grafy_core.nodes import (
    NodeExecutionContext,
    UserFacingNodeError,
    bind_node_secret_config,
    bind_node_secrets,
)
from grafy_core.ports.node_secrets import NodeSecretResolverPort
from grafy_core.runtime.execution import invalid_setting_detail
from grafy_core.contracts.services import BoundServiceProvider
from pydantic import ValidationError

from grafy_api.features.runs._engine.contract import NodeContractBinder
from grafy_api.features.runs._engine.contract_types import BoundNode, ServiceFeed
from grafy_api.features.runs._engine.edge_values import EdgeValueResolver
from grafy_api.features.runs._engine.public_config import public_config
from grafy_api.features.runs.errors import NodeComputationError


class ServiceInputBuilder:
    def __init__(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        binder: NodeContractBinder,
        edge_values: EdgeValueResolver,
        node_secrets: NodeSecretResolverPort,
    ) -> None:
        self._workspace_id = workspace_id
        self._project_id = project_id
        self._binder = binder
        self._edge_values = edge_values
        self._node_secrets = node_secrets

    async def build(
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
                    graph_id=source.node.graph_id,
                    service_revision=source.service_revision,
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
