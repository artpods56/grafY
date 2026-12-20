"""Compose node secret lookup, selection, and runtime resolution workflows."""

import logging
from collections.abc import Callable, Mapping
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import SecretStr, ValidationError

from grafy_shared.config import ProviderSecretsConfig

from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    EncryptedCredential,
    NodeSharedCredentialBinding,
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import CollaborationHeadConflictError
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.node_secrets import (
    JsonValue,
    NodeSecretResolverPort,
    NodeSecretUnavailableError,
    NodeSecretUnitOfWorkPort,
    ResolvedNodeSecret,
)

from grafy_api.features.node_secrets.binding import (
    NodeSecretBinding,
    NodeSecretBindingLookup,
)
from grafy_api.features.node_secrets.contracts import NodeSecretCredentialVault
from grafy_api.features.node_secrets.resolution import (
    NodeSecretBundle,
    NodeSecretDeploymentDefaults,
    NodeSecretRuntimeResolution,
)
from grafy_api.features.node_secrets.selection import NodeSecretSelection
from grafy_api.features.node_secrets.state import (
    GraphNodeSecretState,
    NodeSecretResolutionReason,
    NodeSecretResolutionState,
    NodeSecretResolutionStatus,
    NodeSecretState,
)

# Keep the established logger name so moving the module does not change log routing.
logger = logging.getLogger("grafy_api.node_secrets")


class NodeSecretService(NodeSecretResolverPort):
    def __init__(
        self,
        *,
        unit_of_work_factory: Callable[[], NodeSecretUnitOfWorkPort],
        plugin_registry: PluginRegistry,
        provider_secrets: ProviderSecretsConfig | None = None,
        credentials: NodeSecretCredentialVault | None = None,
    ) -> None:
        self._uow_factory = unit_of_work_factory
        self._credentials = credentials
        self._bindings = NodeSecretBindingLookup(plugin_registry)
        self._selection = NodeSecretSelection(credentials=credentials)
        self._resolution = NodeSecretRuntimeResolution(
            unit_of_work_factory=unit_of_work_factory,
            bindings=self._bindings,
            selection=self._selection,
            defaults=NodeSecretDeploymentDefaults(provider_secrets=provider_secrets),
            credentials=credentials,
        )

    async def status(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
    ) -> GraphNodeSecretState:
        async with self._uow_factory() as uow:
            head = await self._bindings.head(uow, workspace_id, project_id)
            graph = self._bindings.graph(head, graph_id)
            shared = {}
            records: dict[UUID, EncryptedCredential] = {}
            if self._credentials is not None:
                repo = uow.node_credential_selections
                shared = {
                    (row.node_id, row.name): row
                    for row in await repo.list_shared_bindings_for_graph(
                        workspace_id, project_id, graph_id
                    )
                }
                records.update(
                    (row.id, row)
                    for row in await uow.credentials.list_shared(workspace_id)
                )

        states: list[NodeSecretState] = []
        unresolved_nodes: list[NodeSecretResolutionState] = []
        for node in graph.document.nodes:
            try:
                contract = await self._bindings.contract(node)
            except ValidationError:
                reason = NodeSecretResolutionReason.INVALID_CONFIGURATION
                logger.warning(
                    "node_secret_status_unresolved",
                    extra={"node_id": node.id, "reason": reason.value},
                )
                unresolved_nodes.append(
                    NodeSecretResolutionState(
                        node_id=node.id,
                        status=NodeSecretResolutionStatus.UNRESOLVED,
                        reason=reason,
                    )
                )
                continue
            if contract is None:
                reason = NodeSecretResolutionReason.CONTRACT_UNAVAILABLE
                logger.warning(
                    "node_secret_status_unresolved",
                    extra={"node_id": node.id, "reason": reason.value},
                )
                unresolved_nodes.append(
                    NodeSecretResolutionState(
                        node_id=node.id,
                        status=NodeSecretResolutionStatus.UNRESOLVED,
                        reason=reason,
                    )
                )
                continue
            for declaration in contract.secret_inputs:
                binding = NodeSecretBinding(
                    workspace_id,
                    project_id,
                    graph_id,
                    node.id,
                    node.operator_id,
                    declaration,
                    self._bindings.declared_dependencies(declaration, contract.config),
                )
                key = node.id, declaration.name
                states.append(
                    self._selection.state(
                        binding,
                        shared.get(key),
                        records,
                        default_available=self._resolution.default_available(binding),
                    )
                )
        return GraphNodeSecretState(
            project_id=project_id,
            graph_id=graph_id,
            head_sequence=head.collaboration_sequence,
            secrets=tuple(states),
            unresolved_nodes=tuple(unresolved_nodes),
        )

    async def set_shared_binding(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
        mode: SharedCredentialBindingMode | Literal["none"],
        credential_id: UUID | None,
        actor_user_id: UUID,
        expected_head_sequence: int,
    ) -> NodeSecretState:
        async with self._uow_factory() as uow:
            head = await self._bindings.head(uow, workspace_id, project_id, lock=True)
            if head.collaboration_sequence != expected_head_sequence:
                raise CollaborationHeadConflictError(
                    workspace_id=workspace_id,
                    graph_id=project_id,
                    expected_sequence=expected_head_sequence,
                    actual_sequence=head.collaboration_sequence,
                    room_epoch=head.room_epoch,
                )
            binding = await self._bindings.binding(head, graph_id, node_id, name)
            await self._selection.validate(uow, binding, mode, credential_id)
            if mode == "none":
                await uow.node_credential_selections.delete_shared_binding(*binding.key)
            else:
                now = datetime.now(UTC)
                await uow.node_credential_selections.upsert_shared_binding(
                    NodeSharedCredentialBinding(
                        *binding.key, mode, credential_id, actor_user_id, now, now
                    )
                )
            await uow.commit()
        return await self._selection_status(binding)

    async def _selection_status(self, binding: NodeSecretBinding) -> NodeSecretState:
        async with self._uow_factory() as uow:
            shared, records = await self._selection.load(uow, binding)
            return self._selection.state(
                binding,
                shared,
                records,
                default_available=self._resolution.default_available(binding),
            )

    async def verify(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        name: str,
        actor_user_id: UUID,
        value: SecretStr | None,
    ) -> CredentialVerificationResult:
        credentials = self._credential_service()
        credentials.check_verify_rate(actor_user_id)
        async with self._uow_factory() as uow:
            head = await self._bindings.head(uow, workspace_id, project_id)
            binding = await self._bindings.binding(head, graph_id, node_id, name)
            verify_config: dict[str, JsonValue] = dict(binding.dependencies)
            if value is None:
                resolved = await self._resolution.resolve_binding(uow, binding)
                value = resolved.value
                verify_config.update(resolved.config)
        return await credentials.verify_candidate(
            provider_kind=binding.declaration.provider_kind,
            value=value,
            config=verify_config,
        )

    async def resolve_node_secrets(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
    ) -> NodeSecretBundle:
        return await self._resolution.resolve_node_secrets(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
        )

    async def resolve_secret(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> SecretStr:
        return await self._resolution.resolve_secret(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            dependencies=dependencies,
            actor_user_id=actor_user_id,
        )

    async def resolve_secret_with_config(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> ResolvedNodeSecret:
        return await self._resolution.resolve_secret_with_config(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            dependencies=dependencies,
            actor_user_id=actor_user_id,
        )

    async def cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> str:
        return await self._resolution.cache_revision(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            dependencies=dependencies,
        )

    def _credential_service(self) -> NodeSecretCredentialVault:
        if self._credentials is None:
            raise NodeSecretUnavailableError("The credential vault is unavailable")
        return self._credentials
