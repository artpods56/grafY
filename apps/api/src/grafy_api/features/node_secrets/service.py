import json
import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from hashlib import sha256
from typing import Literal, TypeGuard, cast
from uuid import UUID

from pydantic import SecretStr, ValidationError

from grafy_shared.config import ProviderSecretsConfig

from grafy_api.features.credentials.errors import CredentialValueError
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    CredentialVerificationStatus,
    EncryptedCredential,
    NodeSharedCredentialBinding,
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import CollaborationHeadConflictError, NotFoundError
from grafy_core.domain.graph_documents import GraphNode
from grafy_core.domain.node_secrets import (
    InvalidNodeSecretDependenciesError,
    canonical_node_secret_dependencies,
)
from grafy_core.kernel.project import GraphDefinition, ProjectDocumentError
from grafy_core.plugins import NodeRegistration, NodeSecretInput, PluginRegistry
from grafy_core.ports.node_secrets import (
    JsonValue,
    NodeSecretResolverPort,
    NodeSecretUnavailableError,
    NodeSecretUnitOfWorkPort,
    ResolvedNodeSecret,
)

from .contracts import NodeSecretCredentialVault
from .errors import NodeSecretDeclarationError

# Keep the established logger name so moving the module does not change log routing.
logger = logging.getLogger("grafy_api.node_secrets")


class NodeSecretResolutionStatus(StrEnum):
    UNRESOLVED = "unresolved"


class NodeSecretResolutionReason(StrEnum):
    CONTRACT_UNAVAILABLE = "contract_unavailable"
    INVALID_CONFIGURATION = "invalid_configuration"


type NodeSecretSource = Literal[
    "shared_credential",
    "deployment_default",
    "none",
]


@dataclass(frozen=True, slots=True)
class NodeSecretState:
    node_id: str
    name: str
    configured: bool
    provider_kind: str = "generic"
    effective_source: NodeSecretSource = "none"
    effective_credential_id: UUID | None = None
    effective_credential_label: str | None = None
    effective_verification_status: CredentialVerificationStatus | None = None
    shared_binding_mode: SharedCredentialBindingMode | Literal["none"] = "none"
    shared_credential_id: UUID | None = None
    shared_credential_label: str | None = None
    shared_credential_missing: bool = False
    deployment_default_available: bool = False
    supports_verification: bool = False


@dataclass(frozen=True, slots=True)
class NodeSecretResolutionState:
    node_id: str
    status: NodeSecretResolutionStatus
    reason: NodeSecretResolutionReason


@dataclass(frozen=True, slots=True)
class GraphNodeSecretState:
    project_id: UUID
    graph_id: str
    head_sequence: int
    secrets: tuple[NodeSecretState, ...]
    unresolved_nodes: tuple[NodeSecretResolutionState, ...]


@dataclass(frozen=True, slots=True)
class _NodeSecretBinding:
    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str
    operator_id: str
    declaration: NodeSecretInput
    dependencies: dict[str, JsonValue]

    @property
    def name(self) -> str:
        return self.declaration.name

    @property
    def key(self) -> tuple[UUID, UUID, str, str, str]:
        return (
            self.workspace_id,
            self.project_id,
            self.graph_id,
            self.node_id,
            self.name,
        )


@dataclass(frozen=True, slots=True)
class _ResolvedNodeSecretContract:
    secret_inputs: tuple[NodeSecretInput, ...]
    config: Mapping[str, JsonValue]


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
        self._plugin_registry = plugin_registry
        self._provider_secrets = provider_secrets or ProviderSecretsConfig()
        self._credentials = credentials

    async def status(
        self,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
    ) -> GraphNodeSecretState:
        async with self._uow_factory() as uow:
            head = await self._head(uow, workspace_id, project_id)
            graph = self._graph(head, graph_id)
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
                contract = await self._resolved_node_secret_contract(node)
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
                binding = _NodeSecretBinding(
                    workspace_id,
                    project_id,
                    graph_id,
                    node.id,
                    node.operator_id,
                    declaration,
                    self._declared_dependencies(declaration, contract.config),
                )
                key = node.id, declaration.name
                states.append(
                    self._state(
                        binding,
                        shared.get(key),
                        records,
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
            head = await self._head(uow, workspace_id, project_id, lock=True)
            if head.collaboration_sequence != expected_head_sequence:
                raise CollaborationHeadConflictError(
                    workspace_id=workspace_id,
                    graph_id=project_id,
                    expected_sequence=expected_head_sequence,
                    actual_sequence=head.collaboration_sequence,
                    room_epoch=head.room_epoch,
                )
            binding = await self._binding(head, graph_id, node_id, name)
            await self._validate_selection(uow, binding, mode, credential_id)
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

    async def _selection_status(self, binding: _NodeSecretBinding) -> NodeSecretState:
        async with self._uow_factory() as uow:
            shared, records = await self._load_selection(uow, binding)
            return self._state(binding, shared, records)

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
            head = await self._head(uow, workspace_id, project_id)
            binding = await self._binding(head, graph_id, node_id, name)
            verify_config: dict[str, JsonValue] = dict(binding.dependencies)
            if value is None:
                resolved = await self._resolve_binding(uow, binding)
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
        """Read one node as its operator sees it, secrets included.

        Unlike a Run, an unconfigured secret is not an error here: the caller
        asks what the node could offer, and "no key yet" is one answer.
        """

        async with self._uow_factory() as uow:
            head = await self._head(uow, workspace_id, project_id)
            graph = self._graph(head, graph_id)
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
            registration = self._registration(node.operator_id, node.operator_version)
            if registration is None:
                return NodeSecretBundle(registration=None)
            try:
                contract = await self._resolved_node_secret_contract(node)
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
                binding = _NodeSecretBinding(
                    head.workspace_id,
                    head.project_id,
                    graph.id,
                    node.id,
                    node.operator_id,
                    declaration,
                    self._declared_dependencies(declaration, contract.config),
                )
                try:
                    shared, records = await self._load_selection(uow, binding)
                    selected = self._selected_record(binding, shared, records)
                    secrets[declaration.name] = self._resolve_selected(
                        binding, selected
                    )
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

    async def _validate_selection(
        self,
        uow: NodeSecretUnitOfWorkPort,
        binding: _NodeSecretBinding,
        mode: SharedCredentialBindingMode | Literal["none"],
        credential_id: UUID | None,
    ) -> None:
        if (mode == "credential") != (credential_id is not None):
            raise CredentialValueError("Credential mode requires a credential ID")
        if credential_id is not None:
            row = await uow.credentials.get_by_id(credential_id)
            if not self._can_select(row, binding):
                raise NotFoundError("Credential", str(credential_id))

    @staticmethod
    def _can_select(
        row: EncryptedCredential | None,
        binding: _NodeSecretBinding,
    ) -> TypeGuard[EncryptedCredential]:
        if row is None or row.provider_kind != binding.declaration.provider_kind:
            return False
        return row.workspace_id == binding.workspace_id

    def _credential_service(self) -> NodeSecretCredentialVault:
        if self._credentials is None:
            raise NodeSecretUnavailableError("The credential vault is unavailable")
        return self._credentials

    async def _load_selection(
        self,
        uow: NodeSecretUnitOfWorkPort,
        binding: _NodeSecretBinding,
    ) -> tuple[NodeSharedCredentialBinding | None, dict[UUID, EncryptedCredential]]:
        if self._credentials is None:
            return None, {}
        shared = await uow.node_credential_selections.get_shared_binding(*binding.key)
        records: dict[UUID, EncryptedCredential] = {}
        if shared is not None and shared.credential_id is not None:
            row = await uow.credentials.get_by_id(shared.credential_id)
            if row is not None:
                records[row.id] = row
        return shared, records

    def _selected_record(
        self,
        binding: _NodeSecretBinding,
        shared: NodeSharedCredentialBinding | None,
        records: Mapping[UUID, EncryptedCredential],
    ) -> EncryptedCredential | Literal["deployment_default"] | None:
        if shared is None:
            return None
        if shared.mode == SharedCredentialBindingMode.DEPLOYMENT_DEFAULT:
            return "deployment_default"
        record = records.get(shared.credential_id) if shared.credential_id else None
        if self._can_select(record, binding):
            return record
        raise NodeSecretUnavailableError("The shared credential is unavailable")

    def _state(
        self,
        binding: _NodeSecretBinding,
        shared: NodeSharedCredentialBinding | None,
        records: Mapping[UUID, EncryptedCredential],
    ) -> NodeSecretState:
        default_available = (
            self._deployment_default(
                binding.operator_id,
                binding.name,
                binding.dependencies,
            )
            is not None
        )
        shared_record = (
            records.get(shared.credential_id)
            if shared and shared.credential_id
            else None
        )
        if not self._can_select(shared_record, binding):
            shared_record = None
        source: NodeSecretSource = "none"
        effective: EncryptedCredential | None = None
        try:
            choice = self._selected_record(binding, shared, records)
            if isinstance(choice, EncryptedCredential):
                self._credential_service().unseal_record(
                    choice, dependencies=binding.dependencies
                )
                effective = choice
                source = "shared_credential"
            elif choice == "deployment_default" and default_available:
                source = "deployment_default"
        except NodeSecretUnavailableError:
            pass
        return NodeSecretState(
            node_id=binding.node_id,
            name=binding.name,
            configured=source != "none",
            provider_kind=binding.declaration.provider_kind,
            effective_source=source,
            effective_credential_id=effective.id if effective else None,
            effective_credential_label=effective.label if effective else None,
            effective_verification_status=effective.verification_status
            if effective
            else None,
            shared_binding_mode=shared.mode if shared else "none",
            shared_credential_id=shared_record.id if shared_record else None,
            shared_credential_label=shared_record.label if shared_record else None,
            shared_credential_missing=shared is not None
            and shared.mode == "credential"
            and shared_record is None,
            deployment_default_available=default_available,
            supports_verification=binding.declaration.verifier is not None,
        )

    async def _resolve_binding(
        self,
        uow: NodeSecretUnitOfWorkPort,
        binding: _NodeSecretBinding,
    ) -> ResolvedNodeSecret:
        shared, records = await self._load_selection(uow, binding)
        selected = self._selected_record(binding, shared, records)
        return self._resolve_selected(binding, selected)

    def _resolve_selected(
        self,
        binding: _NodeSecretBinding,
        selected: EncryptedCredential | Literal["deployment_default"] | None,
    ) -> ResolvedNodeSecret:
        if isinstance(selected, EncryptedCredential):
            value, saved_config = self._credential_service().unseal_record_with_config(
                selected, dependencies=binding.dependencies
            )
            return ResolvedNodeSecret(value=value, config=saved_config)
        if selected == "deployment_default":
            return self._required_default(binding)
        raise NodeSecretUnavailableError("Required node secret is not configured")

    def _required_default(self, binding: _NodeSecretBinding) -> ResolvedNodeSecret:
        default = self._deployment_default(
            binding.operator_id, binding.name, binding.dependencies
        )
        if default is None:
            raise NodeSecretUnavailableError("Required node secret is not configured")
        return default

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
            binding = await self._validated_binding(
                uow, workspace_id, project_id, graph_id, node_id, name, dependencies
            )
            return await self._resolve_binding(uow, binding)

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
            binding = await self._validated_binding(
                uow, workspace_id, project_id, graph_id, node_id, name, dependencies
            )
            shared, records = await self._load_selection(uow, binding)
            selected = self._selected_record(binding, shared, records)
            if isinstance(selected, EncryptedCredential):
                self._credential_service().unseal_record(
                    selected, dependencies=binding.dependencies
                )
                return f"shared:{selected.cache_revision()}"
            if selected == "deployment_default":
                return self._default_revision(binding)
            raise NodeSecretUnavailableError("Required node secret is not configured")

    def _default_revision(self, binding: _NodeSecretBinding) -> str:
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

    async def _validated_binding(
        self,
        uow: NodeSecretUnitOfWorkPort,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> _NodeSecretBinding:
        if project_id is None or graph_id is None or node_id is None:
            raise NodeSecretUnavailableError(
                "A Project and Graph context is required to resolve a node secret"
            )
        head = await self._head(uow, workspace_id, project_id)
        binding = await self._binding(head, graph_id, node_id, name)
        try:
            matches = canonical_node_secret_dependencies(
                dependencies
            ) == canonical_node_secret_dependencies(binding.dependencies)
        except InvalidNodeSecretDependenciesError as exc:
            raise NodeSecretUnavailableError(
                "Node secret dependencies must be canonical JSON values"
            ) from exc
        if not matches:
            raise NodeSecretUnavailableError(
                "Configured node secret does not match the saved node configuration"
            )
        return binding

    def _deployment_default(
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

    @staticmethod
    async def _head(
        unit_of_work: NodeSecretUnitOfWorkPort,
        workspace_id: UUID,
        project_id: UUID,
        *,
        lock: bool = False,
    ) -> ProjectHead:
        repository = unit_of_work.collaboration
        head = await (
            repository.lock_head(workspace_id, project_id)
            if lock
            else repository.get_head(workspace_id, project_id)
        )
        if head is None:
            raise NotFoundError("Project", str(project_id))
        return head

    @staticmethod
    def _graph(head: ProjectHead, graph_id: str) -> GraphDefinition:
        try:
            return head.document.get_graph(graph_id)
        except ProjectDocumentError as exc:
            raise NotFoundError("Graph", graph_id) from exc

    async def _binding(
        self,
        head: ProjectHead,
        graph_id: str,
        node_id: str,
        name: str,
    ) -> _NodeSecretBinding:
        graph = self._graph(head, graph_id)
        node = next(
            (
                candidate
                for candidate in graph.document.nodes
                if candidate.id == node_id
            ),
            None,
        )
        if node is None:
            raise NodeSecretDeclarationError(
                f"Node {node_id!r} does not exist in graph {graph.id}"
            )
        contract = await self._resolved_node_secret_contract(node)
        if contract is None:
            raise NodeSecretDeclarationError(
                f"Node {node_id!r} uses an unavailable operator"
            )
        declaration = next(
            (
                candidate
                for candidate in contract.secret_inputs
                if candidate.name == name
            ),
            None,
        )
        if declaration is None:
            raise NodeSecretDeclarationError(
                f"Node {node_id!r} does not declare secret input {name!r}"
            )
        return _NodeSecretBinding(
            workspace_id=head.workspace_id,
            project_id=head.project_id,
            graph_id=graph.id,
            node_id=node.id,
            operator_id=node.operator_id,
            declaration=declaration,
            dependencies=self._declared_dependencies(
                declaration,
                contract.config,
            ),
        )

    async def _resolved_node_secret_contract(
        self,
        node: GraphNode,
    ) -> _ResolvedNodeSecretContract | None:
        registration = self._registration(node.operator_id, node.operator_version)
        if registration is None:
            return None
        config = registration.node_class.config_contract.model.model_validate(
            node.config_dict()
        ).model_dump(mode="json")
        return _ResolvedNodeSecretContract(
            secret_inputs=registration.secret_inputs,
            config=config,
        )

    def _registration(
        self,
        operator_id: str,
        operator_version: int,
    ) -> NodeRegistration | None:
        return next(
            (
                registration
                for registration in self._plugin_registry.nodes
                if registration.key == (operator_id, operator_version)
            ),
            None,
        )

    @staticmethod
    def _declared_dependencies(
        declaration: NodeSecretInput,
        config: Mapping[str, object],
    ) -> dict[str, JsonValue]:
        return {
            dependency: cast(JsonValue, config[dependency])
            for dependency in declaration.config_dependencies
        }
