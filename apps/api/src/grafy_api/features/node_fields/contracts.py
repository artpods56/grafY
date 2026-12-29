"""Response and service contracts for dynamic node field options."""

from collections.abc import Mapping
from typing import ClassVar, Protocol
from uuid import UUID

from grafy_core.domain.credentials import EncryptedCredential
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.nodes.field_options import (
    FieldOptionsResult,
    FieldOptionsStatus,
    NodeFieldOptionsProvider,
)
from grafy_core.plugins import NodeRegistration
from grafy_core.ports.node_secrets import ResolvedNodeSecret
from pydantic import BaseModel, ConfigDict, Field


class NodeFieldApiModel(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(extra="forbid")


class DependentChoicesResponse(NodeFieldApiModel):
    field: str
    values: list[str]
    default_label: str | None = None


class NodeFieldOptionResponse(NodeFieldApiModel):
    value: str
    label: str | None = None
    dependent_choices: list[DependentChoicesResponse] = Field(
        default_factory=list, exclude_if=lambda choices: not choices
    )


class NodeFieldOptionsResponse(NodeFieldApiModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(from_attributes=True)

    status: FieldOptionsStatus
    options: list[NodeFieldOptionResponse]
    total_count: int
    truncated: bool
    message: str | None = None
    curated: bool = False

    @classmethod
    def from_result(cls, result: FieldOptionsResult) -> "NodeFieldOptionsResponse":
        return cls(
            status=result.status,
            options=[
                NodeFieldOptionResponse.model_validate(option, from_attributes=True)
                for option in result.options
            ],
            total_count=result.total_count,
            truncated=result.truncated,
            message=result.message,
            curated=result.curated,
        )


class NodeFieldSecretBundle(Protocol):
    @property
    def registration(self) -> NodeRegistration | None: ...

    @property
    def config(self) -> Mapping[str, JsonValue]: ...

    @property
    def secrets(self) -> Mapping[str, ResolvedNodeSecret]: ...

    @property
    def shared_credentials(self) -> Mapping[str, EncryptedCredential]: ...


class NodeFieldSecretResolver(Protocol):
    async def resolve_node_secrets(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        node_id: str,
    ) -> NodeFieldSecretBundle: ...


class NodeFieldCredentialProvider(Protocol):
    def field_option_filters(
        self, record: EncryptedCredential
    ) -> dict[str, list[str]]: ...

    async def list_provider_field_options(
        self,
        *,
        provider: NodeFieldOptionsProvider,
        config: Mapping[str, JsonValue],
        secrets: Mapping[str, ResolvedNodeSecret],
        actor_user_id: UUID,
    ) -> FieldOptionsResult: ...
