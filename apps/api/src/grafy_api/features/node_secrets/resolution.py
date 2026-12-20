"""Resolve selected node secrets and deployment defaults at runtime."""

import json
import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from hashlib import sha256
from typing import Literal
from uuid import UUID

from pydantic import SecretStr, ValidationError

from grafy_shared.config import ProviderSecretsConfig

from grafy_api.features.credentials.errors import CredentialValueError
from grafy_core.domain.credentials import EncryptedCredential
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.plugins import NodeRegistration
from grafy_core.ports.node_secrets import (
    NodeSecretUnavailableError,
    NodeSecretUnitOfWorkPort,
    ResolvedNodeSecret,
)

from grafy_api.features.node_secrets.binding import (
    NodeSecretBinding,
    NodeSecretBindingLookup,
)
from grafy_api.features.node_secrets.contracts import NodeSecretCredentialVault
from grafy_api.features.node_secrets.selection import NodeSecretSelection

# Keep the established logger name so moving the module does not change log routing.
logger = logging.getLogger("grafy_api.node_secrets")


@dataclass(frozen=True, slots=True)
class NodeSecretBundle:
    """One node's validated config and the secrets of it that are configured.

    ``registration`` is None when the operator is not installed, and a secret
    stays out of ``secrets`` when nobody has bound one: an offer of choices is
    answerable without either, and says so rather than failing.
    """

    registration: NodeRegistration | None
    config: dict[str, JsonValue] = field(default_factory=dict)
    secrets: dict[str, ResolvedNodeSecret] = field(default_factory=dict)
    shared_credentials: dict[str, EncryptedCredential] = field(default_factory=dict)


class NodeSecretDeploymentDefaults:
    """Read the deployment-owned defaults available to node secret bindings."""

    def __init__(
        self, *, provider_secrets: ProviderSecretsConfig | None = None
    ) -> None:
        self._provider_secrets = provider_secrets or ProviderSecretsConfig()

    def get(
        self, operator_id: str, name: str, dependencies: Mapping[str, JsonValue]
    ) -> ResolvedNodeSecret | None:
        del dependencies
        if name != "api_key":
            return None
        config = self._provider_secrets
        bound_config: dict[str, JsonValue] = {}
        if operator_id == "reducto.ocr.provider":
            key = config.reducto_api_key
        elif operator_id == "mistral.ocr.provider":
            key = config.mistral_api_key
        elif operator_id in {
            "llm.structured_extractor.provider",
            "llm.ocr.provider",
            "llm.crop_reader.provider",
        }:
            if config.openai_base_url is None:
                return None
            key = config.openai_api_key
            bound_config = {"base_url": str(config.openai_base_url).rstrip("/")}
        else:
            return None
        if key is None or not key.get_secret_value().strip():
            return None
        return ResolvedNodeSecret(value=key, config=bound_config)


class NodeSecretRuntimeResolution:
    """Resolve binding selections without owning selection writes or HTTP."""

    def __init__(
        self,
        *,
        unit_of_work_factory: Callable[[], NodeSecretUnitOfWorkPort],
        bindings: NodeSecretBindingLookup,
        selection: NodeSecretSelection,
        defaults: NodeSecretDeploymentDefaults,
        credentials: NodeSecretCredentialVault | None,
    ) -> None:
        self._uow_factory = unit_of_work_factory
        self._bindings = bindings
        self._selection = selection
        self._defaults = defaults
        self._credentials = credentials

    def credential_service(self) -> NodeSecretCredentialVault:
        if self._credentials is None:
            raise NodeSecretUnavailableError("The credential vault is unavailable")
        return self._credentials

    def default_available(self, binding: NodeSecretBinding) -> bool:
        return (
            self._defaults.get(
                binding.operator_id,
                binding.name,
                binding.dependencies,
            )
            is not None
        )

    async def resolve_binding(
        self,
        uow: NodeSecretUnitOfWorkPort,
        binding: NodeSecretBinding,
    ) -> ResolvedNodeSecret:
        shared, records = await self._selection.load(uow, binding)
        selected = self._selection.selected_record(binding, shared, records)
        return self.resolve_selected(binding, selected)

    def resolve_selected(
        self,
        binding: NodeSecretBinding,
        selected: EncryptedCredential | Literal["deployment_default"] | None,
    ) -> ResolvedNodeSecret:
        if isinstance(selected, EncryptedCredential):
            value, saved_config = self.credential_service().unseal_record_with_config(
                selected, dependencies=binding.dependencies
            )
            return ResolvedNodeSecret(value=value, config=saved_config)
        if selected == "deployment_default":
            return self._required_default(binding)
        raise NodeSecretUnavailableError("Required node secret is not configured")

    def _required_default(self, binding: NodeSecretBinding) -> ResolvedNodeSecret:
        default = self._defaults.get(
            binding.operator_id, binding.name, binding.dependencies
        )
        if default is None:
            raise NodeSecretUnavailableError("Required node secret is not configured")
        return default

    async def resolve_node_secrets(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
    ) -> NodeSecretBundle:
        """Read one node as its operator sees it, secrets included.

        Unlike a Run, an unconfigured secret is not an error here: the caller
        asks what the node could offer, and "no key yet" is one answer.
        """

        async with self._uow_factory() as uow:
            head = await self._bindings.head(uow, workspace_id, project_id)
            graph = self._bindings.graph(head, graph_id)
            node = next(
                (
                    candidate
                    for candidate in graph.document.nodes
                    if candidate.id == node_id
                ),
                None,
            )
            if node is None:
                raise NotFoundError("Node", node_id)
            registration = self._bindings.registration(
                node.operator_id, node.operator_version
            )
            if registration is None:
                return NodeSecretBundle(registration=None)
            try:
                contract = await self._bindings.contract(node)
            except ValidationError:
                logger.warning(
                    "node_secret_bundle_unresolved",
                    extra={"node_id": node_id, "reason": "invalid_configuration"},
                )
                return NodeSecretBundle(registration=registration)
            if contract is None:
                return NodeSecretBundle(registration=registration)
            secrets: dict[str, ResolvedNodeSecret] = {}
            shared_credentials: dict[str, EncryptedCredential] = {}
            for declaration in contract.secret_inputs:
                binding = NodeSecretBinding(
                    head.workspace_id,
                    head.project_id,
                    graph.id,
                    node.id,
                    node.operator_id,
                    declaration,
                    self._bindings.declared_dependencies(declaration, contract.config),
                )
                try:
                    shared, records = await self._selection.load(uow, binding)
                    selected = self._selection.selected_record(binding, shared, records)
                    secrets[declaration.name] = self.resolve_selected(binding, selected)
                    if isinstance(selected, EncryptedCredential):
                        shared_credentials[declaration.name] = selected
                except (NodeSecretUnavailableError, CredentialValueError):
                    continue
            return NodeSecretBundle(
                registration=registration,
                config=dict(contract.config),
                secrets=secrets,
                shared_credentials=shared_credentials,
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
        resolved = await self.resolve_secret_with_config(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            dependencies=dependencies,
            actor_user_id=actor_user_id,
        )
        return resolved.value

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
        del actor_user_id
        async with self._uow_factory() as uow:
            binding = await self._bindings.validated_binding(
                uow, workspace_id, project_id, graph_id, node_id, name, dependencies
            )
            return await self.resolve_binding(uow, binding)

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
        async with self._uow_factory() as uow:
            binding = await self._bindings.validated_binding(
                uow, workspace_id, project_id, graph_id, node_id, name, dependencies
            )
            shared, records = await self._selection.load(uow, binding)
            selected = self._selection.selected_record(binding, shared, records)
            if isinstance(selected, EncryptedCredential):
                self.credential_service().unseal_record(
                    selected, dependencies=binding.dependencies
                )
                return f"shared:{selected.cache_revision()}"
            if selected == "deployment_default":
                return self._default_revision(binding)
            raise NodeSecretUnavailableError("Required node secret is not configured")

    def _default_revision(self, binding: NodeSecretBinding) -> str:
        default = self._required_default(binding)
        identity = json.dumps(
            [
                binding.operator_id,
                binding.name,
                binding.dependencies,
                dict(default.config),
                default.value.get_secret_value(),
            ],
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
        return f"default:{sha256(identity).hexdigest()}"
