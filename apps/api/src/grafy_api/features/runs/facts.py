"""Deployment facts for one Project document (ADR 0020).

The fingerprint function needs three things the document cannot say: what the
node's implementation is, whether its output may be reused, and which secret
state it runs under. This module answers all three for one document at one
moment: :meth:`ApplicationFactsFactory.for_project` does the asynchronous part
(reading secret revisions and resolving approved image IDs) once and hands back a frozen, synchronous
``FingerprintFacts`` the kernel can call for every instance.

One rule from ADR 0020 shapes the answers: **a node this build cannot describe is
an error, never a default.** A missing implementation digest or registration raises
:class:`~grafy_api.features.runs.contracts.RunRejectedError` with code
``unknown_operator``. A placeholder digest or a silent ``NEVER`` would hand a wrong
result back as fresh, which is the one failure this design cannot take back.

Secret revisions are resolved by ``(project, node)``, never by call path:
a secret belongs to the node, and a Graph called twice runs under one
credential, so both calls must fingerprint the same way.
"""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field, replace
from hashlib import sha256
from types import MappingProxyType
from typing import Protocol
from uuid import UUID

from grafy_core.contracts.code_execution import CodeExecutionPolicy
from grafy_core.nodes import UserFacingNodeError
from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.kernel.facts import FingerprintFacts
from grafy_core.kernel.implementation_digests import ImplementationDigests
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.project import CanvasDocument, is_call_node
from grafy_core.plugins import (
    NodeCachePolicy,
    NodeRegistration,
    NodeSecretInput,
    PluginRegistry,
    UnknownOperatorError,
)
from grafy_core.ports.node_secrets import NodeSecretUnavailableError
from pydantic import ValidationError

from grafy_api.features.runs.contracts import RunRejectedError

#: The revision a node runs under while its secret has never been set. Setting
#: one moves the fingerprint without any secret value entering it.
UNAVAILABLE_SECRET_REVISION = "unavailable"

_NO_SECRETS: Mapping[str, str] = MappingProxyType({})


def _operator_named(node: CanvasNode) -> str:
    return f"{node.operator_id}@{node.operator_version}"


def _catalog_registration(
    registry: PluginRegistry,
    node: CanvasNode,
) -> NodeRegistration:
    """The catalog entry a node runs, or the rejection that it has none."""
    try:
        return registry.node_registration(
            node.operator_id,
            node.operator_version,
        )
    except UnknownOperatorError:
        raise RunRejectedError(
            "unknown_operator",
            f"No registration for operator {_operator_named(node)}",
            node_id=node.id,
        ) from None


def _config_validation_summary(exc: ValidationError) -> tuple[str | None, str]:
    """Return ``(top_level_field, summary)`` for a Pydantic ``ValidationError``."""
    errors = exc.errors(include_url=False)
    if not errors:
        return None, "invalid configuration"
    first = errors[0]
    loc = first.get("loc", ())
    field = str(loc[0]) if loc else None
    err_type = first.get("type")
    ctx = first.get("ctx") or {}
    if err_type == "string_too_short" and ctx.get("min_length") == 1:
        reason = "cannot be empty"
    else:
        reason = str(first.get("msg") or "invalid value")
    if field is not None:
        return field, f"{field}: {reason}"
    return None, reason


def _effective_config(
    registration: NodeRegistration,
    node: CanvasNode,
) -> Mapping[str, JsonValue]:
    """The node's configuration as its own contract sees it.

    A secret may name any configuration field as a dependency, including one the
    document omits and the contract supplies a default for, so the validated
    model is the only place those dependencies can be read from.
    """
    model = registration.node_class.config_contract.model
    try:
        validated = model.model_validate(node.config)
    except ValidationError as exc:
        field, summary = _config_validation_summary(exc)
        raise RunRejectedError(
            "invalid_document",
            f"Node {node.id!r} config does not satisfy operator "
            f"{_operator_named(node)}: {summary}",
            node_id=node.id,
            field=field,
        ) from exc
    dumped: dict[str, JsonValue] = validated.model_dump(mode="json")
    return dumped


class SecretRevisionResolver(Protocol):
    """The revision one node secret is currently at.

    The identity carries project and node — never a call path — because the secret
    belongs to the node, not to the route taken to reach it. ``graph_id`` is part of
    the resolver port only for compatibility (ADR 0041), so it is always ``None``.
    """

    async def cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str | None,
        node_id: str,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> str: ...


@dataclass(frozen=True, slots=True)
class ApplicationFacts:
    """``FingerprintFacts`` for one document: catalog, digests, secret revisions."""

    registry: PluginRegistry
    digests: ImplementationDigests
    secrets: Mapping[str, Mapping[str, str]]
    service_revisions: Mapping[str, str] = field(default_factory=dict[str, str])
    code_execution: CodeExecutionPolicy | None = None

    def implementation_digest(self, node: CanvasNode) -> str:
        try:
            digest = self.digests.implementation_digest(node)
            if (node.operator_id, node.operator_version) != ("code.docker", 1):
                return digest
            revision = self.service_revisions.get(node.id, "unavailable")
            policy = self.code_execution
            slug = node.config_dict().get("environment", "data-science")
            spec = (
                policy.environments.get(slug)
                if policy and isinstance(slug, str)
                else None
            )
            # A ceiling change must also invalidate results admitted under the old policy.
            return sha256(f"{digest}:{revision}:{spec!r}".encode()).hexdigest()
        except KeyError:
            raise RunRejectedError(
                "unknown_operator",
                f"No implementation digest for operator {_operator_named(node)}",
                node_id=node.id,
            ) from None

    def cache_policy(self, node: CanvasNode) -> NodeCachePolicy:
        registration = _catalog_registration(self.registry, node)
        if (
            registration.key == ("python.execute", 1)
            and node.config_dict().get("deterministic_cache") is True
        ):
            return NodeCachePolicy.EXACT
        return registration.cache_policy

    def secret_revisions(self, key: InstanceKey) -> Mapping[str, str]:
        return self.secrets.get(key.node_id, _NO_SECRETS)


def pin_service_revisions(
    graph: ExpandedGraph, facts: FingerprintFacts
) -> ExpandedGraph:
    """Pass the exact snapshot used to fingerprint a provider to its live factory."""
    if not isinstance(facts, ApplicationFacts) or not facts.service_revisions:
        return graph
    return replace(
        graph,
        instances={
            key: replace(
                instance, service_revision=facts.service_revisions.get(key.node_id)
            )
            for key, instance in graph.instances.items()
        },
    )


class ApplicationFactsFactory:
    """Builds :class:`ApplicationFacts` for one Project document.

    The catalog and its implementation digests are deployment-wide and built at
    startup. Secret revisions and Docker image IDs are snapshotted for each document.
    """

    def __init__(
        self,
        *,
        registry: PluginRegistry,
        digests: ImplementationDigests,
        secrets: SecretRevisionResolver,
        code_execution: CodeExecutionPolicy | None = None,
        resolve_image: Callable[[str, str], Awaitable[str]] | None = None,
    ) -> None:
        self._registry = registry
        self._digests = digests
        self._secrets = secrets
        self._code_execution = code_execution
        self._resolve_image = resolve_image

    async def for_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        document: CanvasDocument,
    ) -> FingerprintFacts:
        secrets = await self._secret_revisions(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        return ApplicationFacts(
            registry=self._registry,
            digests=self._digests,
            secrets=secrets,
            code_execution=self._code_execution,
            service_revisions=await self._service_revisions(document),
        )

    async def _service_revisions(self, document: CanvasDocument) -> Mapping[str, str]:
        policy = self._code_execution
        resolve = self._resolve_image
        if not policy or not policy.enabled or resolve is None:
            return {}
        images: dict[str, str] = {}
        revisions: dict[str, str] = {}
        for node in document.nodes:
            if (node.operator_id, node.operator_version) != ("code.docker", 1):
                continue
            slug = node.config_dict().get("environment", "data-science")
            if not isinstance(slug, str) or slug not in policy.environments:
                continue
            image = policy.environments[slug].image
            if image not in images:
                try:
                    images[image] = await resolve(policy.docker_binary, image)
                except UserFacingNodeError:
                    # An unavailable provider fails only consumers that actually run.
                    images[image] = "unavailable"
            revisions[node.id] = images[image]
        return MappingProxyType(revisions)

    async def _secret_revisions(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        document: CanvasDocument,
    ) -> Mapping[str, Mapping[str, str]]:
        """Every declared secret of every node, resolved once per node.

        A node with no declared secret inputs contributes nothing. A node this
        build does not register stops the whole document, rather than only the
        steps someone happened to run: the catalog cannot describe any node of
        this Project well enough for its fingerprints to be trusted.

        Unlike per-invocation execution, nothing here waits for cache policy
        ``EXACT``: a secret revision is part of what the node runs, so it enters
        the fingerprint of a node that never reuses its result too.
        """
        resolved: dict[str, Mapping[str, str]] = {}
        for node in document.nodes:
            if is_call_node(node):
                continue
            registration = _catalog_registration(self._registry, node)
            if not registration.secret_inputs:
                continue
            effective = _effective_config(registration, node)
            resolved[node.id] = MappingProxyType(
                {
                    secret_input.name: await self._cache_revision(
                        workspace_id=workspace_id,
                        project_id=project_id,
                        node_id=node.id,
                        secret_input=secret_input,
                        effective_config=effective,
                    )
                    for secret_input in registration.secret_inputs
                }
            )
        return MappingProxyType(resolved)

    async def _cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        node_id: str,
        secret_input: NodeSecretInput,
        effective_config: Mapping[str, JsonValue],
    ) -> str:
        missing = sorted(set(secret_input.config_dependencies) - set(effective_config))
        if missing:
            raise RunRejectedError(
                "invalid_document",
                f"Node {node_id!r} cannot resolve the "
                f"dependencies of secret {secret_input.name!r}: " + ", ".join(missing),
                node_id=node_id,
                field=missing[0],
            )
        dependencies = {
            dependency: effective_config[dependency]
            for dependency in secret_input.config_dependencies
        }
        try:
            return await self._secrets.cache_revision(
                workspace_id=workspace_id,
                project_id=project_id,
                graph_id=None,
                node_id=node_id,
                name=secret_input.name,
                dependencies=dependencies,
            )
        except NodeSecretUnavailableError:
            # No credential yet is a state of its own, not an absence of one:
            # recorded as a revision, so setting the secret moves the fingerprint.
            return UNAVAILABLE_SECRET_REVISION


__all__ = [
    "UNAVAILABLE_SECRET_REVISION",
    "ApplicationFacts",
    "ApplicationFactsFactory",
    "pin_service_revisions",
    "SecretRevisionResolver",
]
