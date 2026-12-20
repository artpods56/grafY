"""Locate node secret declarations and validate their Graph binding context."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import cast
from uuid import UUID

from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.graph_documents import GraphNode
from grafy_core.domain.node_secrets import (
    InvalidNodeSecretDependenciesError,
    JsonValue,
    canonical_node_secret_dependencies,
)
from grafy_core.kernel.project import GraphDefinition, ProjectDocumentError
from grafy_core.plugins import NodeRegistration, NodeSecretInput, PluginRegistry
from grafy_core.ports.node_secrets import (
    NodeSecretUnavailableError,
    NodeSecretUnitOfWorkPort,
)

from grafy_api.features.node_secrets.errors import NodeSecretDeclarationError


@dataclass(frozen=True, slots=True)
class NodeSecretBinding:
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
class ResolvedNodeSecretContract:
    secret_inputs: tuple[NodeSecretInput, ...]
    config: Mapping[str, JsonValue]


class NodeSecretBindingLookup:
    """Resolve installed operator contracts into explicit secret bindings."""

    def __init__(self, plugin_registry: PluginRegistry) -> None:
        self._plugin_registry = plugin_registry

    @staticmethod
    async def head(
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
    def graph(head: ProjectHead, graph_id: str) -> GraphDefinition:
        try:
            return head.document.get_graph(graph_id)
        except ProjectDocumentError as exc:
            raise NotFoundError("Graph", graph_id) from exc

    async def binding(
        self,
        head: ProjectHead,
        graph_id: str,
        node_id: str,
        name: str,
    ) -> NodeSecretBinding:
        graph = self.graph(head, graph_id)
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
        contract = await self.contract(node)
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
        return NodeSecretBinding(
            workspace_id=head.workspace_id,
            project_id=head.project_id,
            graph_id=graph.id,
            node_id=node.id,
            operator_id=node.operator_id,
            declaration=declaration,
            dependencies=self.declared_dependencies(
                declaration,
                contract.config,
            ),
        )

    async def contract(
        self,
        node: GraphNode,
    ) -> ResolvedNodeSecretContract | None:
        registration = self.registration(node.operator_id, node.operator_version)
        if registration is None:
            return None
        config = registration.node_class.config_contract.model.model_validate(
            node.config_dict()
        ).model_dump(mode="json")
        return ResolvedNodeSecretContract(
            secret_inputs=registration.secret_inputs,
            config=config,
        )

    def registration(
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
    def declared_dependencies(
        declaration: NodeSecretInput,
        config: Mapping[str, object],
    ) -> dict[str, JsonValue]:
        return {
            dependency: cast(JsonValue, config[dependency])
            for dependency in declaration.config_dependencies
        }

    async def validated_binding(
        self,
        uow: NodeSecretUnitOfWorkPort,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> NodeSecretBinding:
        if project_id is None or graph_id is None or node_id is None:
            raise NodeSecretUnavailableError(
                "A Project and Graph context is required to resolve a node secret"
            )
        head = await self.head(uow, workspace_id, project_id)
        binding = await self.binding(head, graph_id, node_id, name)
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
