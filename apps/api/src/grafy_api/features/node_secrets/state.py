"""State projected from node secret bindings and runtime availability."""

from dataclasses import dataclass
from enum import StrEnum
from typing import Literal
from uuid import UUID

from grafy_core.domain.credentials import (
    CredentialVerificationStatus,
    SharedCredentialBindingMode,
)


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
