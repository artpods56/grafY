from typing import Any, Literal, Self, cast

from grafy_core.artifacts import (
    ArtifactBundleFormat,
    ArtifactConfirmationRule,
    ArtifactPreviewKind,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    ConfirmationRule,
    MaterializedJsonType,
)
from grafy_core.config_ports import ConfigInputPort
from grafy_core.conversions import ArtifactConversionKey, Conversion
from grafy_core.nodes import (
    ArtifactTypeVariable,
    InputPortSpec,
    OutputPortSpec,
    PortShape,
    ServiceContractKey,
    TableReviewHints,
)
from grafy_core.plugins import NodeRegistration, NodeSecretInput
from grafy_core.service_contracts import ServiceContract
from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.errors import PydanticInvalidForJsonSchema

from grafy_api.features.catalog.snapshot import CatalogSnapshot
from grafy_api.features.artifacts.contracts import (
    artifact_payload_schema,
    is_artifact_authorable,
)
from grafy_api.features.catalog.packs import (
    AREAS,
    CatalogArea,
    CatalogPack,
    CatalogPolicy,
    CatalogTask,
)
from grafy_api.shared.http_models import (
    ApiResponse,
    ArtifactTypeKeyResponse,
    ArtifactTypeVariableIdentifier,
)

PortDirection = Literal["input", "output"]
PortKind = Literal["artifact", "service"]
CatalogOrigin = Literal["builtin"]
CatalogEntryKind = Literal["plugin"]


def _model_json_schema(model: type[BaseModel]) -> dict[str, object]:
    try:
        return cast(dict[str, object], model.model_json_schema())
    except PydanticInvalidForJsonSchema as exc:
        return {
            "title": model.__name__,
            "type": "object",
            "x-schema-error": str(exc),
            "properties": {
                name: {
                    "title": name,
                    "x-python-type": str(field.annotation),
                }
                for name, field in model.model_fields.items()
            },
        }


class FieldProjectionResponse(ApiResponse):
    path: list[str]
    target_artifact_type: ArtifactTypeKeyResponse
    title: str


class ArtifactExportFormatResponse(ApiResponse):
    format: str
    content_type: str
    filename: str


class ArtifactBundleContractResponse(ApiResponse):
    format: ArtifactBundleFormat
    version: int = Field(ge=1, strict=True)


class MagicSegmentResponse(ApiResponse):
    offset: int
    value: str


class ConfirmationRuleResponse(ApiResponse):
    rule: ConfirmationRule = "none"
    signatures: list[list[MagicSegmentResponse]] = Field(default_factory=list)

    @classmethod
    def from_rule(cls, rule: ArtifactConfirmationRule) -> Self:
        return cls(
            rule=rule.rule,
            signatures=[
                [
                    # Signature bytes cross the wire as lowercase hex.
                    MagicSegmentResponse(
                        offset=segment.offset, value=segment.value.hex()
                    )
                    for segment in signature.segments
                ]
                for signature in rule.signatures
            ],
        )


class ArtifactTypeSpecResponse(ApiResponse):
    key: ArtifactTypeKeyResponse
    title: str
    payload_schema: dict[str, object]
    authorable: bool = Field(default_factory=bool)
    field_projections: list[FieldProjectionResponse]
    materialized_json_type: MaterializedJsonType | None = None
    export_formats: list[ArtifactExportFormatResponse] = Field(
        default_factory=list,
    )
    extensions: list[str] = Field(default_factory=list)
    confirmation_rule: ConfirmationRuleResponse = Field(
        default_factory=ConfirmationRuleResponse,
    )
    bundle: ArtifactBundleContractResponse
    preview_kind: ArtifactPreviewKind = ArtifactPreviewKind.FILE

    @classmethod
    def from_spec(cls, spec: ArtifactTypeSpec) -> Self:
        return cls(
            key=ArtifactTypeKeyResponse(
                id=spec.key.id,
                schema_version=spec.key.schema_version,
            ),
            title=spec.title,
            payload_schema=artifact_payload_schema(spec),
            authorable=is_artifact_authorable(spec),
            field_projections=[
                FieldProjectionResponse(
                    path=list(projection.path),
                    target_artifact_type=ArtifactTypeKeyResponse(
                        id=projection.target.id,
                        schema_version=projection.target.schema_version,
                    ),
                    title=projection.title,
                )
                for projection in spec.field_projections
            ],
            materialized_json_type=spec.materialized_json_type,
            extensions=list(spec.extensions),
            confirmation_rule=ConfirmationRuleResponse.from_rule(
                spec.confirmation_rule
            ),
            export_formats=[
                ArtifactExportFormatResponse(
                    format=export_format.format,
                    content_type=export_format.content_type,
                    filename=export_format.filename,
                )
                for export_format in spec.export_formats
            ],
            bundle=ArtifactBundleContractResponse(
                format=spec.bundle.format,
                version=spec.bundle.version,
            ),
            preview_kind=spec.preview_kind,
        )


class ArtifactConversionKeyResponse(ApiResponse):
    id: str
    version: int

    @classmethod
    def from_key(cls, key: ArtifactConversionKey) -> Self:
        return cls(id=key.id, version=key.version)


class ArtifactConversionSpecResponse(ApiResponse):
    key: ArtifactConversionKeyResponse
    source_artifact_type: ArtifactTypeKeyResponse
    target_artifact_type: ArtifactTypeKeyResponse
    title: str

    @classmethod
    def from_conversion(cls, conversion: Conversion[Any, Any]) -> Self:
        source = conversion.source.spec.key
        target = conversion.target.spec.key
        return cls(
            key=ArtifactConversionKeyResponse(
                id=conversion.id, version=conversion.version
            ),
            source_artifact_type=ArtifactTypeKeyResponse(
                id=source.id, schema_version=source.schema_version
            ),
            target_artifact_type=ArtifactTypeKeyResponse(
                id=target.id, schema_version=target.schema_version
            ),
            title=conversion.title,
        )


class PluginSpecResponse(ApiResponse):
    slug: str
    title: str
    origin: CatalogOrigin = "builtin"
    entry_kind: CatalogEntryKind = "plugin"

    @classmethod
    def from_builtin(cls, slug: str, title: str) -> Self:
        return cls(slug=slug, title=title, origin="builtin")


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


class CatalogPackResponse(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    slug: str
    title: str
    description: str
    always_on: bool
    subscribed: bool
    operator_count: int
    provider_count: int
    includes_project_graphs: bool

    @classmethod
    def from_pack(cls, pack: CatalogPack, subscribed: bool) -> Self:
        definition = pack.definition
        return cls(
            slug=definition.slug,
            title=definition.title,
            description=definition.description,
            always_on=definition.always_on,
            subscribed=subscribed,
            operator_count=pack.operator_count,
            provider_count=pack.provider_count,
            includes_project_graphs=pack.includes_project_graphs,
        )


class CatalogAreaResponse(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    slug: CatalogArea
    title: str


class CatalogTaskLinkResponse(ApiResponse):
    """One wire of a Task's assembly: an output port into an input port."""

    model_config = ConfigDict(extra="forbid")

    source: str
    source_port: str
    target: str
    target_port: str


class CatalogTaskResponse(ApiResponse):
    """Something a user sets out to do: its nodes, in order, and its engines."""

    model_config = ConfigDict(extra="forbid")

    slug: str
    title: str
    description: str
    area: CatalogArea
    operator_ids: list[str]
    engine_contracts: list[ServiceContractKeyResponse]
    pack_slugs: list[str]
    includes_project_graphs: bool
    catalog_visible: bool
    assembly: list[str]
    """The Task put together, top to bottom; empty for a Task of separate tools."""
    links: list[CatalogTaskLinkResponse]

    @classmethod
    def from_task(cls, task: CatalogTask, *, catalog_visible: bool) -> Self:
        definition = task.definition
        return cls(
            slug=definition.slug,
            title=definition.title,
            description=definition.description,
            area=definition.area,
            operator_ids=list(definition.operators),
            engine_contracts=[
                ServiceContractKeyResponse.from_key(key) for key in definition.engines
            ],
            pack_slugs=list(task.pack_slugs),
            includes_project_graphs=definition.includes_project_graphs,
            catalog_visible=catalog_visible,
            assembly=list(definition.assembly),
            links=[
                CatalogTaskLinkResponse(
                    source=link.source,
                    source_port=link.source_port,
                    target=link.target,
                    target_port=link.target_port,
                )
                for link in definition.links
            ],
        )


class SetPackSubscriptionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subscribed: bool = Field(strict=True)


class NodeSpecResponse(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    origin: CatalogOrigin = "builtin"
    role: Literal["operator", "provider"] = "operator"
    operator_id: str
    operator_version: int
    plugin_slug: str
    pack_slugs: list[str]
    task_slugs: list[str]
    title: str
    description: str
    config_schema: dict[str, object]
    input_schema: dict[str, object]
    output_schema: dict[str, object]
    inputs: list[PortResponse]
    outputs: list[PortResponse]
    config_input_ports: list[PortResponse] = Field(
        default_factory=lambda: list[PortResponse](),
        description=(
            "Config settings an edge or an origin may set instead of a typed value. "
            "Each one is optional, takes a single value, never maps, and is targeted "
            "as 'config.<field>'."
        ),
    )
    secret_inputs: list[NodeSecretInputResponse] = Field(default_factory=list)
    catalog_visible: bool = True
    runnable: bool = True
    has_http_egress: bool = Field(default_factory=bool)

    @classmethod
    def from_registration(
        cls,
        registration: NodeRegistration,
        *,
        origin: CatalogOrigin = "builtin",
        pack_slugs: tuple[str, ...],
        task_slugs: tuple[str, ...] = (),
        catalog_visible: bool,
    ) -> Self:
        node_class = registration.node_class
        return cls(
            origin=origin,
            role=registration.role,
            has_http_egress=registration.http_egress is not None,
            operator_id=node_class.operator_id,
            operator_version=node_class.operator_version,
            plugin_slug=registration.plugin_slug,
            pack_slugs=list(pack_slugs),
            task_slugs=list(task_slugs),
            title=registration.title,
            description=registration.description,
            config_schema=_model_json_schema(node_class.config_contract.model),
            input_schema=_model_json_schema(node_class.input_contract.model),
            output_schema=_model_json_schema(node_class.output_contract.model),
            inputs=[
                PortResponse.from_input_port(port)
                for port in node_class.input_contract.ports.values()
            ],
            outputs=[
                PortResponse.from_output_port(port)
                for port in node_class.output_contract.ports.values()
            ],
            config_input_ports=[
                PortResponse.from_config_input_port(port)
                for port in registration.config_input_ports
            ],
            secret_inputs=[
                NodeSecretInputResponse.from_spec(spec)
                for spec in registration.secret_inputs
            ],
            catalog_visible=catalog_visible,
        )


class NodeRegistryResponse(ApiResponse):
    model_config = ConfigDict(extra="forbid")

    packs: list[CatalogPackResponse]
    areas: list[CatalogAreaResponse]
    tasks: list[CatalogTaskResponse]
    plugins: list[PluginSpecResponse]
    artifact_types: list[ArtifactTypeSpecResponse]
    artifact_conversions: list[ArtifactConversionSpecResponse]
    service_contracts: list[ServiceContractResponse] = Field(default_factory=list)
    nodes: list[NodeSpecResponse]

    @classmethod
    def from_snapshot(
        cls,
        snapshot: CatalogSnapshot,
        policy: CatalogPolicy,
        subscribed: frozenset[str],
    ) -> Self:
        return cls(
            packs=[
                CatalogPackResponse.from_pack(pack, pack.definition.slug in subscribed)
                for pack in policy.packs
            ],
            areas=[
                CatalogAreaResponse(slug=slug, title=title) for slug, title in AREAS
            ],
            tasks=[
                CatalogTaskResponse.from_task(
                    task, catalog_visible=policy.is_task_visible(task, subscribed)
                )
                for task in policy.tasks
            ],
            plugins=[
                PluginSpecResponse.from_builtin(plugin.slug, plugin.title)
                for plugin in snapshot.builtin_plugins
            ],
            artifact_types=[
                ArtifactTypeSpecResponse.from_spec(spec)
                for spec in snapshot.artifact_types
            ],
            artifact_conversions=[
                ArtifactConversionSpecResponse.from_conversion(conversion)
                for conversion in snapshot.conversions
            ],
            service_contracts=[
                ServiceContractResponse.from_contract(contract)
                for contract in snapshot.service_contracts
            ],
            nodes=[
                NodeSpecResponse.from_registration(
                    registration,
                    pack_slugs=policy.pack_slugs_for(registration),
                    task_slugs=policy.task_slugs_for(registration),
                    catalog_visible=policy.is_visible(registration, subscribed),
                )
                for registration in snapshot.builtin_nodes
            ],
        )


__all__ = [
    "ArtifactBundleContractResponse",
    "ArtifactConversionKeyResponse",
    "ArtifactConversionSpecResponse",
    "ArtifactExportFormatResponse",
    "ArtifactTypeSpecResponse",
    "CatalogAreaResponse",
    "CatalogEntryKind",
    "CatalogOrigin",
    "CatalogTaskResponse",
    "ConfirmationRuleResponse",
    "FieldProjectionResponse",
    "MagicSegmentResponse",
    "NodeRegistryResponse",
    "NodeSecretInputResponse",
    "NodeSpecResponse",
    "PluginSpecResponse",
    "PortDirection",
    "PortKind",
    "PortResponse",
    "ServiceContractKeyResponse",
    "ServiceContractResponse",
]
