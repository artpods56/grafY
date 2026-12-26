from typing import Literal, Self, cast

from grafy_core.plugins import NodeRegistration
from pydantic import BaseModel, ConfigDict, Field
from pydantic.errors import PydanticInvalidForJsonSchema

from grafy_api.features.catalog.definitions import AREAS, CatalogArea
from grafy_api.features.catalog.packs import CatalogPack, CatalogPolicy, CatalogTask
from grafy_api.features.catalog.snapshot import CatalogSnapshot
from grafy_api.shared.http_models import (
    ApiResponse,
)

from grafy_api.features.catalog.artifact_schemas import (
    ArtifactConversionSpecResponse,
    ArtifactTypeSpecResponse,
)
from grafy_api.features.catalog.port_schemas import (
    NodeSecretInputResponse,
    PortResponse,
    ServiceContractKeyResponse,
    ServiceContractResponse,
)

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


class PluginSpecResponse(ApiResponse):
    slug: str
    title: str
    origin: CatalogOrigin = "builtin"
    entry_kind: CatalogEntryKind = "plugin"

    @classmethod
    def from_builtin(cls, slug: str, title: str) -> Self:
        return cls(slug=slug, title=title, origin="builtin")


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
    dynamic_ports_config_field: str | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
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
            dynamic_ports_config_field=registration.dynamic_ports_config_field,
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
