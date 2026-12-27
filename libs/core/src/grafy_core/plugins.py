import re
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field, replace
from enum import StrEnum
from inspect import (
    Parameter,
    cleandoc,
    iscoroutinefunction,
    isfunction,
    ismethod,
    signature,
)
from pathlib import Path
from types import MappingProxyType, ModuleType
from typing import (
    Any,
    Final,
    Literal,
    Protocol,
    Self,
    TypeAlias,
    cast,
    get_type_hints,
    override,
)

from httpx import AsyncClient
from pydantic import SecretStr

from grafy_core.artifacts import (
    ArtifactFieldProjection,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
    MaterializedJsonType,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.contracts.code_execution import CodeExecutionPolicy
from grafy_core.contracts.ocr import TiffPageOpener
from grafy_core.contracts.services import (
    ServiceContract,
    ServiceContractKey,
    marked_contract,
)
from grafy_core.domain.credentials import (
    PROVIDER_KIND_PATTERN,
    CredentialVerificationResult,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.nodes import (
    ArtifactTypeContract,
    ArtifactTypeVariable,
    ConfigContract,
    Node,
    NodeContractError,
    NodeExecutionContext,
    derive_input_contract,
    derive_output_contract,
    validate_service_node,
)
from grafy_core.nodes.config_ports import ConfigInputPort, config_input_ports
from grafy_core.artifacts.declared_values import note_declaration
from grafy_core.nodes.field_options import NodeFieldOptionsProvider
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.node_secrets import (
    NodeSecretResolverPort,
    UnavailableNodeSecretResolver,
)
from grafy_core.ports.storage import FileStoragePort
from grafy_core.ports.uploads import UploadRepositoryPort
from grafy_core.providers.cache import ProviderCache
from grafy_core.raster.masks import RasterMaskCompiler
from grafy_core.raster.transforms import RasterTransform
from grafy_core.runtime.artifact_values import Artifact, ArtifactValues

_MAX_PROJECTION_SCHEMA_DEPTH: Final = 32
_MAX_FIELD_PROJECTIONS: Final = 1024


class NodeCachePolicy(StrEnum):
    NEVER = "never"
    EXACT = "exact"


class PluginUnitOfWorkPort(UnitOfWorkPort, Protocol):
    """Workbench UoW surface available to plugin factories at runtime."""

    @property
    def uploads(self) -> UploadRepositoryPort: ...


@dataclass(frozen=True, slots=True)
class PluginRuntimeContext:
    workspace: Path
    storage: FileStoragePort
    uow: PluginUnitOfWorkPort
    bucket: str
    storage_backend: str = "local"
    artifact_types: tuple[ArtifactTypeSpec, ...] = ()
    node_secrets: NodeSecretResolverPort = field(
        default_factory=UnavailableNodeSecretResolver
    )
    values: ArtifactValues | None = None
    open_tiff_page: TiffPageOpener | None = None
    provider_cache: ProviderCache | None = None
    provider_cache_ttl_seconds: int = 30 * 24 * 60 * 60
    code_execution: CodeExecutionPolicy | None = None


type CredentialVerifier = Callable[
    [SecretStr, Mapping[str, JsonValue], AsyncClient],
    Awaitable[CredentialVerificationResult],
]


@dataclass(frozen=True, slots=True)
class NodeSecretInput:
    name: str
    title: str
    config_dependencies: tuple[str, ...] = ()
    description: str | None = None
    provider_kind: str = "generic"
    verifier: CredentialVerifier | None = field(default=None, repr=False, compare=False)
    curatable_fields: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if re.fullmatch(PROVIDER_KIND_PATTERN, self.provider_kind) is None:
            raise ValueError("Invalid credential provider kind")
        if re.fullmatch(r"[a-z][a-z0-9_]*", self.name) is None:
            raise ValueError(
                "Node secret input name must start with a lowercase letter and "
                "contain only lowercase letters, digits, and underscores"
            )
        if len(self.name) > 255:
            raise ValueError("Node secret input name must be at most 255 characters")
        if self.title.strip() == "":
            raise ValueError("Node secret input title must not be blank")
        if len(self.config_dependencies) != len(set(self.config_dependencies)):
            raise ValueError(
                f"Node secret input {self.name!r} dependencies must be unique"
            )
        for dependency in self.config_dependencies:
            if dependency.strip() == "" or dependency != dependency.strip():
                raise ValueError(
                    f"Node secret input {self.name!r} dependency names must be "
                    "non-empty without surrounding whitespace"
                )


MAX_NODE_HTTP_EGRESS_CONFIGURED_FIELDS: Final = 8


@dataclass(frozen=True, slots=True)
class NodeHttpEgressInput:
    """One config field whose value may become a broker-mediated HTTP origin."""

    config_field: str

    def __post_init__(self) -> None:
        if re.fullmatch(r"[a-z][a-z0-9_]*", self.config_field) is None:
            raise ValueError(
                "Node HTTP egress config field must start with a lowercase letter "
                "and contain only lowercase letters, digits, and underscores"
            )
        if len(self.config_field) > 255:
            raise ValueError(
                "Node HTTP egress config field must be at most 255 characters"
            )


@dataclass(frozen=True, slots=True)
class NodeHttpEgressContract:
    """The destination sources one node declares for ``network.egress``.

    Declaring authority is not granting authority: the deployment's assigned
    network access profile still bounds every origin before a sandbox starts.
    """

    configured_inputs: tuple[NodeHttpEgressInput, ...] = ()
    fixed_destinations: tuple[str, ...] = ()
    dynamic_destinations: bool = False


NodeFactory: TypeAlias = Callable[
    [PluginRuntimeContext],
    Node[Any, Any, Any],
]
type PureNodeFunction[
    ConfigT: NodeConfig,
    InputT: NodeInput,
    OutputT: NodeOutput,
] = Callable[[ConfigT, InputT], Awaitable[OutputT]]
type ContextNodeFunction[
    ConfigT: NodeConfig,
    InputT: NodeInput,
    OutputT: NodeOutput,
] = Callable[[NodeExecutionContext, ConfigT, InputT], Awaitable[OutputT]]
type NodeFunction[ConfigT: NodeConfig, InputT: NodeInput, OutputT: NodeOutput] = (
    PureNodeFunction[ConfigT, InputT, OutputT]
    | ContextNodeFunction[ConfigT, InputT, OutputT]
)


@dataclass(frozen=True, slots=True)
class NodeRegistration:
    """One registered operator.

    An unlisted node stays registered, so saved graphs that use it keep
    opening and running, but the node library does not offer it for insertion.
    """

    node_class: type[Node[Any, Any, Any]]
    factory: NodeFactory | None
    secret_inputs: tuple[NodeSecretInput, ...] = ()
    http_egress: NodeHttpEgressContract | None = None
    required_capabilities: tuple[PluginRuntimeCapability, ...] = ()
    cache_policy: NodeCachePolicy = NodeCachePolicy.NEVER
    listed: bool = True
    # The operator's output depends on where an item sits in a mapped list (it
    # reads ``invocation_index``), so a remembered item counts only at its own
    # index (ADR 0027).
    index_sensitive: bool = False
    field_options: Mapping[str, NodeFieldOptionsProvider] = field(
        default_factory=dict[str, NodeFieldOptionsProvider], repr=False, compare=False
    )
    dynamic_ports_config_field: str | None = field(default=None, init=False)

    def __post_init__(self) -> None:
        field_name = self.node_class.dynamic_ports_config_field
        if field_name is None:
            return
        if field_name not in self.node_class.config_contract.model.model_fields:
            raise NodeContractError(
                f"Node {self.node_class.operator_id!r} dynamic ports config field "
                f"{field_name!r} does not exist"
            )
        if self.role == "provider":
            raise NodeContractError(
                "A service provider cannot have dynamic artifact ports"
            )
        # Catalog clients must be able to reserve every static model key from
        # the listed ports, even when a model has no usable JSON schema.
        for direction, contract in (
            ("input", self.node_class.input_contract),
            ("output", self.node_class.output_contract),
        ):
            for name, info in contract.model.model_fields.items():
                if name not in contract.ports:
                    raise NodeContractError(
                        f"Node {self.node_class.operator_id!r} with dynamic ports "
                        f"declares {direction} model non-port field {name!r}"
                    )
                aliases = (info.alias, info.validation_alias, info.serialization_alias)
                if any(alias is not None and alias != name for alias in aliases):
                    raise NodeContractError(
                        f"Node {self.node_class.operator_id!r} with dynamic ports "
                        f"has {direction} field {name!r} with an alias that differs "
                        "from its port name"
                    )
        object.__setattr__(self, "dynamic_ports_config_field", field_name)

    @property
    def plugin_slug(self) -> str:
        return self.node_class.plugin_slug

    @property
    def title(self) -> str:
        return self.node_class.title

    @property
    def role(self) -> Literal["operator", "provider"]:
        outputs = self.node_class.output_contract.ports
        return (
            "provider"
            if outputs and all(port.kind == "service" for port in outputs.values())
            else "operator"
        )

    @property
    def description(self) -> str:
        return self.node_class.description

    @property
    def key(self) -> tuple[str, int]:
        return (
            self.node_class.operator_id,
            self.node_class.operator_version,
        )

    @property
    def config_input_ports(self) -> tuple[ConfigInputPort, ...]:
        """The config settings an edge or an origin may set (``config.<field>``).

        A field that chooses credentials, egress, port shapes or instance ports stays
        typed in: each decides what the node may reach or how it is wired before
        any value arrives.
        """

        excluded = set(self.node_class.planning_config_fields)
        if self.dynamic_ports_config_field is not None:
            excluded.add(self.dynamic_ports_config_field)
        for secret in self.secret_inputs:
            excluded.update(secret.config_dependencies)
        if self.http_egress is not None:
            excluded.update(
                configured.config_field
                for configured in self.http_egress.configured_inputs
            )
        for port in (
            *self.node_class.input_contract.ports.values(),
            *self.node_class.output_contract.ports.values(),
        ):
            if port.shape_field is not None:
                excluded.add(port.shape_field)
        return config_input_ports(
            self.node_class.config_contract.model,
            excluded_fields=excluded,
        )


class PluginRegistrationError(RuntimeError):
    pass


def _require_service_contract(slug: str, protocol: type[object]) -> ServiceContract:
    spec = marked_contract(protocol)
    if spec is None or spec.protocol is not protocol:
        raise PluginRegistrationError(
            f"Plugin {slug!r} cannot register "
            f"{getattr(protocol, '__name__', repr(protocol))} as a service "
            "contract; decorate the class with service_contract"
        )
    return spec


def own_callable_doc(function: Callable[..., object]) -> str | None:
    """Return a callable's own docstring without inheriting method documentation."""
    target = function.__func__ if ismethod(function) else function
    if isfunction(target):
        doc = target.__doc__
    else:
        doc = getattr(target, "__dict__", {}).get("__doc__")
        if doc is None:
            doc = type(target).__dict__.get("__doc__")
    if not isinstance(doc, str):
        return None
    return cleandoc(doc).strip() or None


class UnknownOperatorError(LookupError):
    pass


class Plugin:
    def __init__(
        self,
        *,
        slug: str,
        title: str,
        capabilities: tuple[PluginRuntimeCapability, ...] = (),
    ) -> None:
        if slug.strip() == "":
            raise PluginRegistrationError("Plugin slug must not be empty")
        if title.strip() == "":
            raise PluginRegistrationError(f"Plugin {slug!r} title must not be empty")
        self.slug = slug
        self.title = title
        self.capabilities = tuple(
            PluginRuntimeCapability(value) for value in capabilities
        )
        self._nodes: dict[tuple[str, int], NodeRegistration] = {}
        self._artifact_types: dict[tuple[str, int], ArtifactTypeSpec] = {}
        self._artifact_type_dependencies: dict[tuple[str, int], ArtifactTypeSpec] = {}
        self._service_contracts: dict[tuple[str, int], ServiceContract] = {}
        self._service_contract_dependencies: dict[tuple[str, int], ServiceContract] = {}
        self._raster_transforms: dict[tuple[str, int], RasterTransform[Any]] = {}
        self._raster_mask_compiler: RasterMaskCompiler | None = None
        self._artifacts: list[Artifact[Any]] = []

    def node[NodeT: Node[Any, Any, Any]](
        self,
        *,
        operator_id: str,
        version: int,
        title: str,
        factory: NodeFactory | None = None,
        secret_inputs: tuple[NodeSecretInput, ...] = (),
        http_egress: NodeHttpEgressContract | None = None,
        required_capabilities: tuple[PluginRuntimeCapability, ...] = (),
        cache_policy: NodeCachePolicy = NodeCachePolicy.NEVER,
        listed: bool = True,
        index_sensitive: bool = False,
        field_options: Mapping[str, NodeFieldOptionsProvider] | None = None,
    ) -> Callable[[type[NodeT]], type[NodeT]]:
        if operator_id.strip() == "":
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} node operator_id must not be empty"
            )
        if version < 1:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} node {operator_id!r} version must be positive"
            )
        if title.strip() == "":
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} node {operator_id!r} title must not be empty"
            )

        def decorate(node_class: type[NodeT]) -> type[NodeT]:
            key = (operator_id, version)
            if key in self._nodes:
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} already declares operator "
                    f"{operator_id}@{version}"
                )
            node_class.operator_id = operator_id
            node_class.operator_version = version
            node_class.plugin_slug = self.slug
            node_class.title = title
            own_doc = node_class.__dict__.get("__doc__")
            if own_doc is None or not cleandoc(own_doc).strip():
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} node {operator_id!r} class {node_class.__name__!r} requires its own docstring"
                )
            node_class.description = cleandoc(own_doc)
            secret_names = [secret_input.name for secret_input in secret_inputs]
            if len(secret_names) != len(set(secret_names)):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} node {operator_id!r} declares duplicate "
                    "secret input names"
                )
            config_fields = node_class.config_contract.model.model_fields
            for secret_input in secret_inputs:
                missing_dependencies = sorted(
                    set(secret_input.config_dependencies) - set(config_fields)
                )
                if not missing_dependencies:
                    continue
                rendered = ", ".join(missing_dependencies)
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} node {operator_id!r} secret input "
                    f"{secret_input.name!r} references missing config fields: "
                    f"{rendered}"
                )
            if http_egress is not None:
                http_egress_fields = [
                    configured_input.config_field
                    for configured_input in http_egress.configured_inputs
                ]
                if len(http_egress_fields) != len(set(http_egress_fields)):
                    raise PluginRegistrationError(
                        f"Plugin {self.slug!r} node {operator_id!r} declares "
                        "duplicate HTTP egress config fields"
                    )
                if len(http_egress_fields) > MAX_NODE_HTTP_EGRESS_CONFIGURED_FIELDS:
                    raise PluginRegistrationError(
                        f"Plugin {self.slug!r} node {operator_id!r} declares more "
                        f"than {MAX_NODE_HTTP_EGRESS_CONFIGURED_FIELDS} HTTP egress "
                        "config fields"
                    )
                missing_http_egress_fields = sorted(
                    set(http_egress_fields) - set(config_fields)
                )
                if missing_http_egress_fields:
                    rendered = ", ".join(missing_http_egress_fields)
                    raise PluginRegistrationError(
                        f"Plugin {self.slug!r} node {operator_id!r} HTTP egress "
                        f"inputs reference missing config fields: {rendered}"
                    )
            declared_field_options = dict(field_options or {})
            unknown_option_fields = sorted(
                set(declared_field_options) - set(config_fields)
            )
            if unknown_option_fields:
                rendered = ", ".join(unknown_option_fields)
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} node {operator_id!r} field options "
                    f"reference missing config fields: {rendered}"
                )
            for secret in secret_inputs:
                if set(secret.curatable_fields) - declared_field_options.keys():
                    raise PluginRegistrationError(
                        f"Plugin {self.slug!r} node {operator_id!r} declares "
                        "credential curation without a matching field options callback"
                    )
            normalized_capabilities = tuple(
                sorted(
                    {
                        PluginRuntimeCapability(capability)
                        for capability in required_capabilities
                    },
                    key=lambda capability: capability.value,
                )
            )
            if (
                secret_inputs
                and PluginRuntimeCapability.NODE_SECRETS not in normalized_capabilities
            ):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} node {operator_id!r} declares secret "
                    "inputs without requiring node.secrets"
                )
            if (
                http_egress is not None
                and PluginRuntimeCapability.NETWORK_EGRESS
                not in normalized_capabilities
            ):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} node {operator_id!r} declares HTTP "
                    "egress without requiring network.egress"
                )
            validate_service_node(
                f"{operator_id}@{version}",
                node_class.input_contract,
                node_class.output_contract,
            )
            registered_class: type[Node[Any, Any, Any]] = node_class
            registration = NodeRegistration(
                node_class=registered_class,
                factory=factory,
                secret_inputs=secret_inputs,
                http_egress=http_egress,
                required_capabilities=normalized_capabilities,
                cache_policy=cache_policy,
                listed=listed,
                index_sensitive=index_sensitive,
                field_options=MappingProxyType(declared_field_options),
            )
            self._nodes[key] = registration
            return node_class

        return decorate

    def function_node[
        ConfigT: NodeConfig,
        InputT: NodeInput,
        OutputT: NodeOutput,
    ](
        self,
        *,
        operator_id: str,
        version: int,
        title: str,
        secret_inputs: tuple[NodeSecretInput, ...] = (),
        http_egress: NodeHttpEgressContract | None = None,
        required_capabilities: tuple[PluginRuntimeCapability, ...] = (),
        cache_policy: NodeCachePolicy = NodeCachePolicy.NEVER,
        listed: bool = True,
    ) -> Callable[
        [NodeFunction[ConfigT, InputT, OutputT]],
        NodeFunction[ConfigT, InputT, OutputT],
    ]:
        """Register one stateless async function as a node."""

        def decorate(
            function: NodeFunction[ConfigT, InputT, OutputT],
        ) -> NodeFunction[ConfigT, InputT, OutputT]:
            if not iscoroutinefunction(function):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} function node {operator_id!r} must be async"
                )
            doc = own_callable_doc(function)
            if not doc:
                name = getattr(function, "__name__", type(function).__name__)
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} node {operator_id!r} function {name!r} requires a docstring"
                )
            function_signature = signature(function)
            parameters = list(function_signature.parameters.values())
            if len(parameters) not in {2, 3} or any(
                parameter.kind
                not in {Parameter.POSITIONAL_ONLY, Parameter.POSITIONAL_OR_KEYWORD}
                for parameter in parameters
            ):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} function node {operator_id!r} must declare "
                    "either (config, inputs) or (context, config, inputs) "
                    "positional parameters"
                )
            try:
                hints = get_type_hints(function)
            except Exception as exc:
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} function node {operator_id!r} has "
                    "unresolvable type annotations"
                ) from exc
            accepts_context = len(parameters) == 3
            config_parameter_index = 1 if accepts_context else 0
            input_parameter_index = 2 if accepts_context else 1
            if (
                accepts_context
                and hints.get(parameters[0].name) is not NodeExecutionContext
            ):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} function node {operator_id!r} context "
                    "parameter must be annotated with NodeExecutionContext"
                )
            config_model = hints.get(parameters[config_parameter_index].name)
            input_model = hints.get(parameters[input_parameter_index].name)
            output_model = hints.get("return")
            if not isinstance(config_model, type) or not issubclass(
                config_model, NodeConfig
            ):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} function node {operator_id!r} config "
                    "parameter must be annotated with a NodeConfig model"
                )
            if not isinstance(input_model, type) or not issubclass(
                input_model, NodeInput
            ):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} function node {operator_id!r} inputs "
                    "parameter must be annotated with a NodeInput model"
                )
            if not isinstance(output_model, type) or not issubclass(
                output_model, NodeOutput
            ):
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} function node {operator_id!r} return "
                    "type must be a NodeOutput model"
                )

            pure_function = cast(
                PureNodeFunction[NodeConfig, NodeInput, NodeOutput], function
            )
            context_function = cast(
                ContextNodeFunction[NodeConfig, NodeInput, NodeOutput], function
            )

            class FunctionNodeAdapter(Node[NodeConfig, NodeInput, NodeOutput]):
                @override
                async def run(
                    self,
                    context: NodeExecutionContext,
                    config: NodeConfig,
                    inputs: NodeInput,
                    /,
                ) -> NodeOutput:
                    if accepts_context:
                        return await context_function(context, config, inputs)
                    return await pure_function(config, inputs)

            # The registry fingerprints the implementation module. The adapter
            # belongs to the decorated function's family, even when defined here.
            FunctionNodeAdapter.__module__ = function.__module__
            FunctionNodeAdapter.__name__ = function.__name__
            FunctionNodeAdapter.__qualname__ = function.__qualname__
            FunctionNodeAdapter.__doc__ = doc
            FunctionNodeAdapter.config_contract = ConfigContract(model=config_model)
            FunctionNodeAdapter.input_contract = derive_input_contract(input_model)
            FunctionNodeAdapter.output_contract = derive_output_contract(output_model)
            self.node(
                operator_id=operator_id,
                version=version,
                title=title,
                secret_inputs=secret_inputs,
                http_egress=http_egress,
                required_capabilities=required_capabilities,
                cache_policy=cache_policy,
                listed=listed,
            )(FunctionNodeAdapter)
            return function

        return decorate

    def with_operators(self, *modules: ModuleType) -> Self:
        """Check that exactly these modules registered this family's nodes.

        Importing an operator module registers its nodes. The manifest lists the
        modules it imported, so a forgotten or stale import fails at load.
        """

        registered = {
            registration.node_class.__module__ for registration in self._nodes.values()
        }
        listed: set[str] = set()
        for module in modules:
            name = module.__name__
            if name in listed:
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} lists operator module {name!r} twice"
                )
            if name not in registered:
                raise PluginRegistrationError(
                    f"Plugin {self.slug!r} operator module {name!r} registered no node"
                )
            listed.add(name)
        unlisted = sorted(registered - listed)
        if unlisted:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} has nodes from unlisted operator modules: "
                f"{', '.join(unlisted)}"
            )
        return self

    def register_artifact_type(self, artifact_type: ArtifactTypeSpec) -> None:
        key = (
            artifact_type.key.id,
            artifact_type.key.schema_version,
        )
        if key in self._artifact_type_dependencies:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} cannot both own and depend on artifact type "
                f"{key[0]}@{key[1]}"
            )
        if key in self._artifact_types:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} already declares artifact type {key[0]}@{key[1]}"
            )
        self._artifact_types[key] = artifact_type

    def register_artifact_type_dependency(
        self,
        artifact_type: ArtifactTypeSpec,
    ) -> None:
        key = (
            artifact_type.key.id,
            artifact_type.key.schema_version,
        )
        if key in self._artifact_types:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} cannot both own and depend on artifact type "
                f"{key[0]}@{key[1]}"
            )
        existing = self._artifact_type_dependencies.get(key)
        if existing == artifact_type:
            return
        if existing is not None:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} declares different exact contracts for "
                f"artifact type dependency {key[0]}@{key[1]}"
            )
        self._artifact_type_dependencies[key] = artifact_type

    def register_service_contract(self, protocol: type[object]) -> None:
        """Own the service contract declared on ``protocol``."""

        spec = _require_service_contract(self.slug, protocol)
        key = (spec.id, spec.version)
        if key in self._service_contract_dependencies:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} cannot both own and depend on service "
                f"contract {spec.id}@{spec.version}"
            )
        if key in self._service_contracts:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} already declares service contract "
                f"{spec.id}@{spec.version}"
            )
        self._service_contracts[key] = spec

    def register_service_contract_dependency(self, protocol: type[object]) -> None:
        """Use a service contract this plugin does not define."""

        spec = _require_service_contract(self.slug, protocol)
        key = (spec.id, spec.version)
        if key in self._service_contracts:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} cannot both own and depend on service "
                f"contract {spec.id}@{spec.version}"
            )
        existing = self._service_contract_dependencies.get(key)
        if existing == spec:
            return
        if existing is not None:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} declares different exact contracts for "
                f"service contract dependency {spec.id}@{spec.version}"
            )
        self._service_contract_dependencies[key] = spec

    def register(self, artifact: Artifact[Any]) -> None:
        note_declaration(artifact.value_type, artifact.spec.key)
        self.register_artifact_type(artifact.spec)
        self._artifacts.append(artifact)

    @property
    def artifacts(self) -> tuple[Artifact[Any], ...]:
        return tuple(self._artifacts)

    @property
    def nodes(self) -> tuple[NodeRegistration, ...]:
        return tuple(self._nodes.values())

    @property
    def artifact_types(self) -> tuple[ArtifactTypeSpec, ...]:
        return tuple(self._artifact_types.values())

    @property
    def artifact_type_dependencies(self) -> tuple[ArtifactTypeSpec, ...]:
        return tuple(self._artifact_type_dependencies.values())

    def register_raster_transform(self, transform: RasterTransform[Any]) -> None:
        """Register one geometry-preserving raster transform for virtual rasters."""

        if not transform.transform_id.strip():
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} raster transform id must not be empty"
            )
        if transform.version < 1:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} raster transform {transform.transform_id!r} "
                "version must be positive"
            )
        key = transform.key
        if key in self._raster_transforms:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} already declares raster transform "
                f"{transform.transform_id}@{transform.version}"
            )
        self._raster_transforms[key] = transform

    @property
    def raster_transforms(self) -> tuple[RasterTransform[Any], ...]:
        return tuple(self._raster_transforms.values())

    def register_raster_mask_compiler(self, compiler: RasterMaskCompiler) -> None:
        """Register the spatial polygon mask compiler for virtual rasters."""

        if self._raster_mask_compiler is not None:
            raise PluginRegistrationError(
                f"Plugin {self.slug!r} already declares a raster mask compiler"
            )
        self._raster_mask_compiler = compiler

    @property
    def raster_mask_compiler(self) -> RasterMaskCompiler | None:
        return self._raster_mask_compiler

    @property
    def service_contracts(self) -> tuple[ServiceContract, ...]:
        return tuple(self._service_contracts.values())

    @property
    def service_contract_dependencies(self) -> tuple[ServiceContract, ...]:
        return tuple(self._service_contract_dependencies.values())


@dataclass(frozen=True, slots=True)
class InstalledPlugin:
    slug: str
    title: str


@dataclass(frozen=True, slots=True)
class _InstalledPluginDeclaration:
    plugin: InstalledPlugin
    nodes: tuple[NodeRegistration, ...]
    artifact_types: tuple[ArtifactTypeSpec, ...]
    artifact_type_dependencies: tuple[ArtifactTypeSpec, ...]
    service_contracts: tuple[ServiceContract, ...]
    service_contract_dependencies: tuple[ServiceContract, ...]
    raster_transforms: tuple[RasterTransform[Any], ...]
    raster_mask_compiler: RasterMaskCompiler | None
    artifacts: tuple[Artifact[Any], ...]


class PluginRegistry:
    def __init__(self) -> None:
        self._declarations: dict[str, _InstalledPluginDeclaration] = {}
        self._nodes: dict[tuple[str, int], NodeRegistration] = {}
        self._artifact_types: dict[tuple[str, int], ArtifactTypeSpec] = {}
        self._artifact_type_owners: dict[tuple[str, int], str] = {}
        self._service_contracts: dict[tuple[str, int], ServiceContract] = {}
        self._raster_transforms: dict[tuple[str, int], RasterTransform[Any]] = {}
        self._raster_mask_compiler: RasterMaskCompiler | None = None
        self._raster_mask_compiler_owner: str | None = None
        self._frozen = False

    def install(
        self,
        plugin: Plugin,
    ) -> None:
        if self._frozen:
            raise PluginRegistrationError("Plugin registry is frozen")
        if plugin.slug in self._declarations:
            raise PluginRegistrationError(
                f"Plugin slug {plugin.slug!r} is already installed"
            )

        declaration = _InstalledPluginDeclaration(
            plugin=InstalledPlugin(slug=plugin.slug, title=plugin.title),
            nodes=plugin.nodes,
            artifact_types=plugin.artifact_types,
            artifact_type_dependencies=plugin.artifact_type_dependencies,
            service_contracts=plugin.service_contracts,
            service_contract_dependencies=plugin.service_contract_dependencies,
            raster_transforms=plugin.raster_transforms,
            raster_mask_compiler=plugin.raster_mask_compiler,
            artifacts=plugin.artifacts,
        )

        duplicate_nodes = [
            registration.key
            for registration in declaration.nodes
            if registration.key in self._nodes
        ]
        if duplicate_nodes:
            operator_id, version = duplicate_nodes[0]
            owner = self._nodes[(operator_id, version)].plugin_slug
            raise PluginRegistrationError(
                f"Plugin {plugin.slug!r} operator {operator_id}@{version} "
                f"conflicts with plugin {owner!r}"
            )

        duplicate_artifacts = [
            (artifact_type.key.id, artifact_type.key.schema_version)
            for artifact_type in declaration.artifact_types
            if (
                artifact_type.key.id,
                artifact_type.key.schema_version,
            )
            in self._artifact_types
        ]
        if duplicate_artifacts:
            artifact_id, schema_version = duplicate_artifacts[0]
            raise PluginRegistrationError(
                f"Plugin {plugin.slug!r} artifact type "
                f"{artifact_id}@{schema_version} is already installed"
            )

        duplicate_services = [
            (contract.id, contract.version)
            for contract in declaration.service_contracts
            if (contract.id, contract.version) in self._service_contracts
        ]
        if duplicate_services:
            contract_id, contract_version = duplicate_services[0]
            raise PluginRegistrationError(
                f"Plugin {plugin.slug!r} service contract "
                f"{contract_id}@{contract_version} is already installed"
            )

        duplicate_transforms = [
            transform.key
            for transform in declaration.raster_transforms
            if transform.key in self._raster_transforms
        ]
        if duplicate_transforms:
            transform_id, transform_version = duplicate_transforms[0]
            raise PluginRegistrationError(
                f"Plugin {plugin.slug!r} raster transform "
                f"{transform_id}@{transform_version} is already installed"
            )

        if (
            declaration.raster_mask_compiler is not None
            and self._raster_mask_compiler is not None
        ):
            raise PluginRegistrationError(
                f"Plugin {plugin.slug!r} raster mask compiler conflicts with "
                f"plugin {self._raster_mask_compiler_owner!r}"
            )

        self._declarations[plugin.slug] = declaration
        for registration in declaration.nodes:
            self._nodes[registration.key] = registration
        for transform in declaration.raster_transforms:
            self._raster_transforms[transform.key] = transform
        if declaration.raster_mask_compiler is not None:
            self._raster_mask_compiler = declaration.raster_mask_compiler
            self._raster_mask_compiler_owner = plugin.slug
        for artifact_type in declaration.artifact_types:
            key = (
                artifact_type.key.id,
                artifact_type.key.schema_version,
            )
            self._artifact_types[key] = artifact_type
            self._artifact_type_owners[key] = plugin.slug
        for contract in declaration.service_contracts:
            self._service_contracts[(contract.id, contract.version)] = contract

    def freeze(self) -> None:
        artifact_contracts_by_key: dict[
            ArtifactTypeKey, tuple[ArtifactTypeSpec, str]
        ] = {
            artifact_type.key: (artifact_type, plugin_slug)
            for plugin_slug, declaration in self._declarations.items()
            for artifact_type in declaration.artifact_types
        }
        for plugin_slug, declaration in self._declarations.items():
            for dependency in declaration.artifact_type_dependencies:
                existing = artifact_contracts_by_key.get(dependency.key)
                if existing is None:
                    artifact_contracts_by_key[dependency.key] = (
                        dependency,
                        plugin_slug,
                    )
                    continue
                existing_contract, existing_plugin_slug = existing
                if existing_contract == dependency:
                    continue
                raise PluginRegistrationError(
                    f"Plugins {existing_plugin_slug!r} and {plugin_slug!r} declare "
                    "different exact contracts for artifact type "
                    f"{dependency.key.id}@{dependency.key.schema_version}"
                )

        service_contracts_by_key: dict[tuple[str, int], tuple[ServiceContract, str]] = {
            (contract.id, contract.version): (contract, plugin_slug)
            for plugin_slug, declaration in self._declarations.items()
            for contract in declaration.service_contracts
        }
        for plugin_slug, declaration in self._declarations.items():
            for dependency in declaration.service_contract_dependencies:
                key = (dependency.id, dependency.version)
                existing = service_contracts_by_key.get(key)
                if existing is None:
                    service_contracts_by_key[key] = (dependency, plugin_slug)
                    continue
                existing_contract, existing_plugin_slug = existing
                if existing_contract == dependency:
                    continue
                raise PluginRegistrationError(
                    f"Plugins {existing_plugin_slug!r} and {plugin_slug!r} declare "
                    "different exact contracts for service contract "
                    f"{dependency.id}@{dependency.version}"
                )

        for registration in self._nodes.values():
            declaration = self._declarations.get(registration.plugin_slug)
            declared_artifact_keys: set[ArtifactTypeKey] = (
                set()
                if declaration is None
                else {
                    artifact_type.key
                    for artifact_type in (
                        *declaration.artifact_types,
                        *declaration.artifact_type_dependencies,
                    )
                }
            )
            port_contracts: list[tuple[str, str, ArtifactTypeContract]] = [
                ("input", port.name, artifact_type)
                for port in registration.node_class.input_contract.ports.values()
                if port.kind != "service"
                for artifact_type in port.accepted_types
            ]
            port_contracts.extend(
                ("output", port.name, produces)
                for port in registration.node_class.output_contract.ports.values()
                if port.kind != "service" and (produces := port.produces) is not None
            )
            service_keys: set[ServiceContractKey] = (
                set()
                if declaration is None
                else {
                    contract.key
                    for contract in (
                        *declaration.service_contracts,
                        *declaration.service_contract_dependencies,
                    )
                }
            )
            for direction, contract_ports in (
                ("input", registration.node_class.input_contract.ports.values()),
                ("output", registration.node_class.output_contract.ports.values()),
            ):
                for port in contract_ports:
                    if port.kind != "service":
                        continue
                    for service_key in port.service_contracts:
                        if service_key in service_keys:
                            continue
                        raise PluginRegistrationError(
                            f"Plugin {registration.plugin_slug!r} operator "
                            f"{registration.key[0]}@{registration.key[1]} "
                            f"{direction} port {port.name!r} references service "
                            f"contract {service_key.id}@{service_key.version}, "
                            "which is neither owned nor declared as an exact "
                            "dependency"
                        )
            for direction, port_name, artifact_type in port_contracts:
                if isinstance(artifact_type, ArtifactTypeVariable):
                    continue
                if artifact_type in declared_artifact_keys:
                    continue
                raise PluginRegistrationError(
                    f"Plugin {registration.plugin_slug!r} operator "
                    f"{registration.key[0]}@{registration.key[1]} {direction} "
                    f"port {port_name!r} references artifact type "
                    f"{artifact_type.id}@{artifact_type.schema_version}, which is "
                    "neither owned nor declared as an exact dependency"
                )

        artifact_types_by_key = {
            key: contract
            for key, (contract, _plugin_slug) in artifact_contracts_by_key.items()
        }
        for plugin_slug, declaration in self._declarations.items():
            declared_artifact_keys = {
                artifact_type.key
                for artifact_type in (
                    *declaration.artifact_types,
                    *declaration.artifact_type_dependencies,
                )
            }
            for artifact_type in (
                *declaration.artifact_types,
                *declaration.artifact_type_dependencies,
            ):
                declared_paths: set[tuple[str, ...]] = set()
                for projection in artifact_type.field_projections:
                    if not projection.path:
                        raise PluginRegistrationError(
                            f"Artifact type {artifact_type.key.id}@"
                            f"{artifact_type.key.schema_version} declares a field "
                            "projection with an empty path"
                        )
                    rendered_path = ".".join(projection.path)
                    if projection.path in declared_paths:
                        raise PluginRegistrationError(
                            f"Artifact type {artifact_type.key.id}@"
                            f"{artifact_type.key.schema_version} declares duplicate "
                            f"field projection path {rendered_path!r}"
                        )
                    declared_paths.add(projection.path)
                    if projection.target not in declared_artifact_keys:
                        raise PluginRegistrationError(
                            f"Plugin {plugin_slug!r} artifact type "
                            f"{artifact_type.key.id}@"
                            f"{artifact_type.key.schema_version} field projection "
                            f"{rendered_path!r} targets artifact type "
                            f"{projection.target.id}@"
                            f"{projection.target.schema_version}, which is neither "
                            "owned nor declared as an exact dependency"
                        )

        scalar_targets: dict[MaterializedJsonType, ArtifactTypeKey] = {}
        for artifact_type in artifact_types_by_key.values():
            materialized_json_type = artifact_type.materialized_json_type
            if materialized_json_type is None:
                continue
            existing_target = scalar_targets.get(materialized_json_type)
            if existing_target is not None:
                raise PluginRegistrationError(
                    f"Artifact types {existing_target.id}@"
                    f"{existing_target.schema_version} and {artifact_type.key.id}@"
                    f"{artifact_type.key.schema_version} both declare the canonical "
                    f"JSON Schema {materialized_json_type!r} scalar target"
                )
            scalar_targets[materialized_json_type] = artifact_type.key

        expanded_artifact_types: dict[tuple[str, int], ArtifactTypeSpec] = {}
        for key, artifact_type in self._artifact_types.items():
            projections = _expanded_field_projections(
                artifact_type,
                scalar_targets,
                artifact_types_by_key,
                derive_automatic=artifact_type.materialized_json_type is None,
            )
            expanded_artifact_types[key] = replace(
                artifact_type,
                field_projections=projections,
            )

        self._artifact_types = expanded_artifact_types
        self._frozen = True

    @property
    def plugins(self) -> tuple[InstalledPlugin, ...]:
        return tuple(declaration.plugin for declaration in self._declarations.values())

    @property
    def nodes(self) -> tuple[NodeRegistration, ...]:
        return tuple(self._nodes.values())

    @property
    def artifact_types(self) -> tuple[ArtifactTypeSpec, ...]:
        return tuple(self._artifact_types.values())

    @property
    def raster_transforms(self) -> Mapping[tuple[str, int], RasterTransform[Any]]:
        """Registered raster transforms keyed by ``(transform_id, version)``."""

        return dict(self._raster_transforms)

    @property
    def raster_mask_compiler(self) -> RasterMaskCompiler | None:
        """Registered spatial polygon mask compiler for virtual rasters, if any."""

        return self._raster_mask_compiler

    @property
    def service_contracts(self) -> tuple[ServiceContract, ...]:
        """Service contracts this deployment owns, in id then version order."""

        return tuple(
            sorted(
                self._service_contracts.values(),
                key=lambda contract: (contract.id, contract.version),
            )
        )

    @property
    def service_operators(self) -> frozenset[tuple[str, int]]:
        """Operators whose output is a live service object, never a stored result."""

        return frozenset(
            registration.key
            for registration in self._nodes.values()
            if registration.role == "provider"
        )

    @property
    def declared_artifact_types(self) -> tuple[ArtifactTypeSpec, ...]:
        """Artifact contracts as declared before registry projection expansion."""

        return tuple(
            artifact_type
            for declaration in self._declarations.values()
            for artifact_type in declaration.artifact_types
        )

    @property
    def artifact_type_dependencies(self) -> tuple[ArtifactTypeSpec, ...]:
        dependencies_by_key: dict[ArtifactTypeKey, ArtifactTypeSpec] = {}
        for declaration in self._declarations.values():
            for dependency in declaration.artifact_type_dependencies:
                dependencies_by_key.setdefault(dependency.key, dependency)
        return tuple(dependencies_by_key.values())

    def artifact_type_owner(self, artifact_type: ArtifactTypeKey) -> str | None:
        return self._artifact_type_owners.get(
            (artifact_type.id, artifact_type.schema_version)
        )

    def node_registration(
        self,
        operator_id: str,
        operator_version: int,
    ) -> NodeRegistration:
        registration = self._nodes.get((operator_id, operator_version))
        if registration is None:
            raise UnknownOperatorError(
                f"Unknown operator {operator_id!r} at version {operator_version}"
            )
        return registration

    def build_node(
        self,
        operator_id: str,
        operator_version: int,
        context: PluginRuntimeContext,
    ) -> Node[Any, Any, Any]:
        registration = self.node_registration(operator_id, operator_version)
        if registration.factory is not None:
            return registration.factory(context)
        node_class = registration.node_class
        try:
            return node_class()
        except TypeError as exc:
            raise PluginRegistrationError(
                f"Plugin {registration.plugin_slug!r} operator "
                f"{operator_id}@{operator_version} requires an explicit node factory"
            ) from exc

    @property
    def artifacts(self) -> tuple[Artifact[Any], ...]:
        return tuple(
            artifact
            for declaration in self._declarations.values()
            for artifact in declaration.artifacts
        )


_KNOWN_JSON_SCHEMA_TYPES: Final = frozenset(
    {"array", "boolean", "integer", "null", "number", "object", "string"}
)


def _expanded_field_projections(
    artifact_type: ArtifactTypeSpec,
    scalar_targets: dict[MaterializedJsonType, ArtifactTypeKey],
    artifact_types_by_key: dict[ArtifactTypeKey, ArtifactTypeSpec],
    *,
    derive_automatic: bool,
) -> tuple[ArtifactFieldProjection, ...]:
    explicit_by_path = {
        projection.path: projection for projection in artifact_type.field_projections
    }
    derived: list[ArtifactFieldProjection] = []
    stack: list[
        tuple[
            JsonObject,
            tuple[str, ...],
            tuple[str, ...],
            frozenset[str],
            int,
        ]
    ] = [(artifact_type.payload_schema, (), (), frozenset(), 0)]

    while stack:
        schema, path, ancestor_titles, active_refs, depth = stack.pop()
        if depth > _MAX_PROJECTION_SCHEMA_DEPTH:
            rendered_path = ".".join(path) or "<root>"
            raise PluginRegistrationError(
                f"Artifact type {artifact_type.key.id}@"
                f"{artifact_type.key.schema_version} payload schema exceeds the "
                f"maximum projection depth of {_MAX_PROJECTION_SCHEMA_DEPTH} at "
                f"path {rendered_path!r}"
            )

        raw_title = _schema_title(schema)
        resolved_schema = schema
        branch_refs = active_refs
        resolved_depth = depth
        while True:
            ref = resolved_schema.get("$ref")
            if not isinstance(ref, str):
                break
            if not ref.startswith("#/"):
                resolved_schema = {}
                break
            if ref in branch_refs:
                rendered_path = ".".join(path) or "<root>"
                raise PluginRegistrationError(
                    f"Artifact type {artifact_type.key.id}@"
                    f"{artifact_type.key.schema_version} payload schema contains "
                    f"cyclic local reference {ref!r} at path {rendered_path!r}"
                )
            branch_refs = branch_refs | {ref}
            resolved_depth += 1
            if resolved_depth > _MAX_PROJECTION_SCHEMA_DEPTH:
                rendered_path = ".".join(path) or "<root>"
                raise PluginRegistrationError(
                    f"Artifact type {artifact_type.key.id}@"
                    f"{artifact_type.key.schema_version} payload schema exceeds the "
                    f"maximum projection depth of {_MAX_PROJECTION_SCHEMA_DEPTH} "
                    f"while resolving {ref!r} at path {rendered_path!r}"
                )
            resolved_schema = _resolve_local_schema_ref(
                artifact_type,
                ref,
            )
            if raw_title is None:
                raw_title = _schema_title(resolved_schema)

        if not path:
            titles = ancestor_titles
        else:
            current_title = raw_title or _humanized_schema_segment(path[-1])
            titles = (*ancestor_titles, current_title)

        schema_type = resolved_schema.get("type")
        explicit_projection = explicit_by_path.get(path)
        if (
            explicit_projection is not None
            and isinstance(schema_type, str)
            and schema_type in _KNOWN_JSON_SCHEMA_TYPES
        ):
            target_spec = artifact_types_by_key[explicit_projection.target]
            target_json_type = target_spec.materialized_json_type
            if target_json_type is not None and target_json_type != schema_type:
                rendered_path = ".".join(path)
                raise PluginRegistrationError(
                    f"Artifact type {artifact_type.key.id}@"
                    f"{artifact_type.key.schema_version} field projection "
                    f"{rendered_path!r} targets {target_spec.key.id}@"
                    f"{target_spec.key.schema_version}, which materializes JSON "
                    f"Schema {target_json_type!r}, but the projected field is "
                    f"{schema_type!r}"
                )

        if schema_type == "string" or schema_type == "integer":
            materialized_schema_type = cast(MaterializedJsonType, schema_type)
            if explicit_projection is None and derive_automatic and path:
                target = scalar_targets.get(materialized_schema_type)
                if target is None:
                    continue
                derived.append(
                    ArtifactFieldProjection(
                        path=path,
                        target=target,
                        title=" · ".join(titles),
                    )
                )
                if (
                    len(artifact_type.field_projections) + len(derived)
                    > _MAX_FIELD_PROJECTIONS
                ):
                    raise PluginRegistrationError(
                        f"Artifact type {artifact_type.key.id}@"
                        f"{artifact_type.key.schema_version} payload schema expands "
                        f"beyond the maximum of {_MAX_FIELD_PROJECTIONS} field "
                        "projections"
                    )
            continue
        if schema_type == "array":
            continue

        properties = resolved_schema.get("properties")
        if not isinstance(properties, dict):
            continue
        schema_properties = cast(dict[object, object], properties)
        property_names = sorted(
            name for name in schema_properties if isinstance(name, str)
        )
        for property_name in reversed(property_names):
            property_schema = schema_properties[property_name]
            if not isinstance(property_schema, dict):
                continue
            stack.append(
                (
                    cast(JsonObject, property_schema),
                    (*path, property_name),
                    titles,
                    branch_refs,
                    resolved_depth + 1,
                )
            )

    projections = (*artifact_type.field_projections, *derived)
    if len(projections) > _MAX_FIELD_PROJECTIONS:
        raise PluginRegistrationError(
            f"Artifact type {artifact_type.key.id}@"
            f"{artifact_type.key.schema_version} declares more than the maximum "
            f"of {_MAX_FIELD_PROJECTIONS} field projections"
        )
    return tuple(sorted(projections, key=lambda projection: projection.path))


def _resolve_local_schema_ref(
    artifact_type: ArtifactTypeSpec,
    ref: str,
) -> JsonObject:
    value: object = artifact_type.payload_schema
    for raw_segment in ref[2:].split("/"):
        segment = raw_segment.replace("~1", "/").replace("~0", "~")
        if not isinstance(value, dict):
            raise PluginRegistrationError(
                f"Artifact type {artifact_type.key.id}@"
                f"{artifact_type.key.schema_version} payload schema contains "
                f"unresolvable local reference {ref!r}"
            )
        schema_object = cast(dict[object, object], value)
        if segment not in schema_object:
            raise PluginRegistrationError(
                f"Artifact type {artifact_type.key.id}@"
                f"{artifact_type.key.schema_version} payload schema contains "
                f"unresolvable local reference {ref!r}"
            )
        value = schema_object[segment]
    if not isinstance(value, dict):
        raise PluginRegistrationError(
            f"Artifact type {artifact_type.key.id}@"
            f"{artifact_type.key.schema_version} payload schema local reference "
            f"{ref!r} does not resolve to a schema object"
        )
    return cast(JsonObject, value)


def _schema_title(schema: JsonObject) -> str | None:
    title = schema.get("title")
    if isinstance(title, str) and title.strip():
        return title.strip()
    return None


def _humanized_schema_segment(segment: str) -> str:
    words = segment.replace("_", " ").replace("-", " ").split()
    return " ".join(word.capitalize() for word in words) or segment
