from typing import Literal, Self

from grafy_core.artifacts import (
    ArtifactTypeKey,
)
from grafy_core.nodes.config_ports import ConfigInputPort
from grafy_core.nodes import (
    ArtifactTypeVariable,
    InputPortSpec,
    OutputPortSpec,
    PortShape,
    ServiceContractKey,
    TableReviewHints,
)
from grafy_core.plugins import NodeSecretInput
from grafy_core.contracts.services import ServiceContract
from pydantic import Field, model_validator

from grafy_api.shared.http_models import (
    ApiResponse,
    ArtifactTypeKeyResponse,
    ArtifactTypeVariableIdentifier,
)

PortDirection = Literal["input", "output"]
PortKind = Literal["artifact", "service"]


class ServiceContractKeyResponse(ApiResponse):
    id: str
    version: int = Field(ge=1, strict=True)

    @classmethod
    def from_key(cls, key: ServiceContractKey) -> Self:
        return cls(id=key.id, version=key.version)


class ServiceContractResponse(ApiResponse):
    id: str
    version: int = Field(ge=1, strict=True)
    title: str

    @classmethod
    def from_contract(cls, contract: ServiceContract) -> Self:
        return cls(id=contract.id, version=contract.version, title=contract.title)


class ServiceContractFeaturesResponse(ApiResponse):
    contract: ServiceContractKeyResponse
    features: list[str]


class RequiresServiceFeatureResponse(ApiResponse):
    input_port: str
    feature: str


class PortResponse(ApiResponse):
    name: str
    title: str | None = None
    description: str | None = None
    direction: PortDirection
    kind: PortKind = "artifact"
    artifact_type: ArtifactTypeKeyResponse | None = None
    artifact_type_variable: ArtifactTypeVariableIdentifier | None = None
    also_accepts: list[ArtifactTypeKeyResponse] = Field(default_factory=list)
    service_contracts: list[ServiceContractKeyResponse] = Field(default_factory=list)
    service_features: list[ServiceContractFeaturesResponse] = Field(
        default_factory=lambda: list[ServiceContractFeaturesResponse]()
    )
    requires_service_feature: RequiresServiceFeatureResponse | None = None
    requires_input: str | None = None
    review: TableReviewHints | None = None
    exclusive_group: str | None = None
    shape: PortShape
    accepted_shapes: list[PortShape]
    instance_plugs: bool = False
    variadic: bool = False
    required: bool = True
    shape_field: str | None = Field(
        default=None,
        description=(
            "Config field that chooses this port's shape for one node instance. "
            "Its value, 'one' or 'many', replaces shape and accepted_shapes."
        ),
    )
    agent_default: Literal["hidden"] | None = Field(
        default=None,
        description=(
            "'hidden' when an Agent tool link leaves this input to the Graph unless told "
            "otherwise. Absent means the input is offered to the model as a parameter. "
            "A service input is always hidden."
        ),
    )
    config_field: str | None = Field(
        default=None,
        description=(
            "The config field this input sets, for a config-backed input "
            "('config.<field>'). A value that arrives replaces the typed setting."
        ),
    )

    @model_validator(mode="after")
    def validate_port_contract(self) -> Self:
        if self.kind == "service":
            if (
                self.artifact_type is not None
                or self.artifact_type_variable is not None
                or self.also_accepts
            ):
                raise ValueError(
                    "Service port cannot declare an artifact type or variable"
                )
            if not self.service_contracts:
                raise ValueError("Service port must name at least one service contract")
            return self
        if self.service_contracts:
            raise ValueError("Artifact port cannot declare a service contract")
        if (self.artifact_type is None) == (self.artifact_type_variable is None):
            raise ValueError(
                "Port must declare exactly one of artifact_type or "
                "artifact_type_variable"
            )
        if self.also_accepts and self.artifact_type is None:
            raise ValueError(
                "Port additional accepted artifact types require an artifact_type"
            )
        return self

    @classmethod
    def from_input_port(cls, port: InputPortSpec) -> Self:
        if port.kind == "service":
            return cls(
                name=port.name,
                title=port.title,
                description=port.description,
                direction="input",
                kind="service",
                artifact_type=None,
                artifact_type_variable=None,
                also_accepts=[],
                service_contracts=[
                    ServiceContractKeyResponse.from_key(key)
                    for key in port.service_contracts
                ],
                shape=port.shape,
                accepted_shapes=list(port.accepted_shapes),
                instance_plugs=port.instance_plugs,
                variadic=port.variadic,
                required=port.required,
                shape_field=port.shape_field,
                agent_default="hidden",
            )
        artifact_type: ArtifactTypeKeyResponse | None
        artifact_type_variable: str | None
        if isinstance(port.accepts, ArtifactTypeVariable):
            artifact_type = None
            artifact_type_variable = port.accepts.name
        else:
            if not isinstance(port.accepts, ArtifactTypeKey):
                raise ValueError(
                    f"Artifact input port {port.name!r} must declare an artifact type"
                )
            artifact_type = ArtifactTypeKeyResponse.from_key(port.accepts)
            artifact_type_variable = None
        return cls(
            name=port.name,
            title=port.title,
            description=port.description,
            direction="input",
            kind="artifact",
            artifact_type=artifact_type,
            artifact_type_variable=artifact_type_variable,
            also_accepts=[
                ArtifactTypeKeyResponse.from_key(key) for key in port.also_accepts
            ],
            service_contracts=[],
            exclusive_group=port.exclusive_group,
            shape=port.shape,
            accepted_shapes=list(port.accepted_shapes),
            instance_plugs=port.instance_plugs,
            variadic=port.variadic,
            required=port.required,
            shape_field=port.shape_field,
            agent_default=None if port.agent_default == "fill" else port.agent_default,
        )

    @classmethod
    def from_config_input_port(cls, port: ConfigInputPort) -> Self:
        response = cls.from_input_port(port.port)
        return response.model_copy(update={"config_field": port.config_field})

    @classmethod
    def from_output_port(cls, port: OutputPortSpec) -> Self:
        if port.kind == "service":
            return cls(
                name=port.name,
                title=port.title,
                description=port.description,
                direction="output",
                kind="service",
                artifact_type=None,
                artifact_type_variable=None,
                also_accepts=[],
                service_contracts=[
                    ServiceContractKeyResponse.from_key(key)
                    for key in port.service_contracts
                ],
                service_features=[
                    ServiceContractFeaturesResponse(
                        contract=ServiceContractKeyResponse.from_key(entry.contract),
                        features=list(entry.features),
                    )
                    for entry in port.service_features
                ],
                shape=port.shape,
                accepted_shapes=[port.shape],
                instance_plugs=False,
                variadic=False,
                required=port.required,
                shape_field=port.shape_field,
            )
        artifact_type: ArtifactTypeKeyResponse | None
        artifact_type_variable: str | None
        if isinstance(port.produces, ArtifactTypeVariable):
            artifact_type = None
            artifact_type_variable = port.produces.name
        else:
            if not isinstance(port.produces, ArtifactTypeKey):
                raise ValueError(
                    f"Artifact output port {port.name!r} must declare an artifact type"
                )
            artifact_type = ArtifactTypeKeyResponse.from_key(port.produces)
            artifact_type_variable = None
        requirement = port.requires_service_feature
        return cls(
            name=port.name,
            title=port.title,
            description=port.description,
            direction="output",
            kind="artifact",
            artifact_type=artifact_type,
            artifact_type_variable=artifact_type_variable,
            service_contracts=[],
            requires_service_feature=(
                RequiresServiceFeatureResponse(
                    input_port=requirement.input_port, feature=requirement.feature
                )
                if requirement is not None
                else None
            ),
            requires_input=port.requires_input,
            review=port.review,
            shape=port.shape,
            accepted_shapes=[port.shape],
            instance_plugs=False,
            variadic=False,
            required=port.required,
            shape_field=port.shape_field,
        )


class NodeSecretInputResponse(ApiResponse):
    name: str
    config_dependencies: list[str]
    provider_kind: str
    supports_verification: bool
    curatable_fields: list[str] = Field(default_factory=list)
    title: str
    description: str | None = None

    @classmethod
    def from_spec(cls, spec: NodeSecretInput) -> Self:
        return cls(
            name=spec.name,
            config_dependencies=list(spec.config_dependencies),
            provider_kind=spec.provider_kind,
            supports_verification=spec.verifier is not None,
            curatable_fields=list(spec.curatable_fields),
            title=spec.title,
            description=spec.description,
        )
