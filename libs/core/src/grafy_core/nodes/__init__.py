from abc import ABC, abstractmethod
from collections.abc import Mapping
from dataclasses import replace
from typing import Any, ClassVar, cast, get_args, get_origin

from pydantic_core import PydanticUndefined

from grafy_core.artifacts import ArtifactTypeKey, NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.context import (
    ALLOWED_NODE_PREVIEW_CONTENT_TYPES as ALLOWED_NODE_PREVIEW_CONTENT_TYPES,
    MAP_ITEMS_PROGRESS_UNIT as MAP_ITEMS_PROGRESS_UNIT,
    MAX_NODE_ERROR_MESSAGE_LENGTH as MAX_NODE_ERROR_MESSAGE_LENGTH,
    MAX_NODE_PREVIEW_BYTES as MAX_NODE_PREVIEW_BYTES,
    MAX_NODE_PREVIEW_DETAIL_LENGTH as MAX_NODE_PREVIEW_DETAIL_LENGTH,
    MAX_NODE_PREVIEW_LABEL_LENGTH as MAX_NODE_PREVIEW_LABEL_LENGTH,
    MAX_NODE_PROGRESS_COUNTER as MAX_NODE_PROGRESS_COUNTER,
    MAX_NODE_PROGRESS_MESSAGE_LENGTH as MAX_NODE_PROGRESS_MESSAGE_LENGTH,
    MAX_NODE_PROGRESS_UNIT_LENGTH as MAX_NODE_PROGRESS_UNIT_LENGTH,
    NodeExecutionContext as NodeExecutionContext,
    NodePreviewReporter as NodePreviewReporter,
    NodeProgressReporter as NodeProgressReporter,
    NodeSecretMissingError as NodeSecretMissingError,
    NodeSecretRequirementError as NodeSecretRequirementError,
    NodeSecrets as NodeSecrets,
    UserFacingNodeError as UserFacingNodeError,
    bind_node_secret_config as bind_node_secret_config,
    bind_node_secrets as bind_node_secrets,
)
from grafy_core.nodes.derivation import (
    derive_input_contract as derive_input_contract,
    derive_output_contract as derive_output_contract,
    validate_service_node as validate_service_node,
)
from grafy_core.nodes.dynamic_ports import (
    DynamicPortDeclaration as DynamicPortDeclaration,
    DynamicPortManifest as DynamicPortManifest,
    dynamic_model,
    parse_dynamic_ports,
    reserved_field_names,
)
from grafy_core.nodes.ports import (
    ArtifactTypeContract as ArtifactTypeContract,
    ArtifactTypeVariable as ArtifactTypeVariable,
    Binds as Binds,
    ConfigContract as ConfigContract,
    ExclusiveGroup as ExclusiveGroup,
    InputContract as InputContract,
    InputPortSpec as InputPortSpec,
    NodeContractError as NodeContractError,
    NodeContractResolutionError as NodeContractResolutionError,
    OutputContract as OutputContract,
    OutputPortSpec as OutputPortSpec,
    Plugs as Plugs,
    PortShape as PortShape,
    Ref as Ref,
    RefSequence as RefSequence,
    RequiresInput as RequiresInput,
    RequiresServiceFeature as RequiresServiceFeature,
    ResolvedNodeContracts as ResolvedNodeContracts,
    ServiceContractFeatures as ServiceContractFeatures,
    TableReviewHints as TableReviewHints,
)
from grafy_core.nodes.progress import (
    active_node_context as active_node_context,
    bind_active_node as bind_active_node,
    emit_node_preview as emit_node_preview,
    emit_node_progress as emit_node_progress,
)
from grafy_core.contracts.services import (
    ServiceContract as ServiceContract,
    implements_service_contract as implements_service_contract,
    service_contract as service_contract,
)


class Node[
    ConfigT: NodeConfig,
    InputT: NodeInput,
    OutputT: NodeOutput,
](ABC):
    operator_id: ClassVar[str]
    operator_version: ClassVar[int]
    plugin_slug: ClassVar[str]
    title: ClassVar[str]
    description: ClassVar[str]
    planning_config_fields: ClassVar[tuple[str, ...]] = ()
    dynamic_ports_config_field: ClassVar[str | None] = None
    dynamic_ports_preserve_refs: ClassVar[bool] = False
    config_contract: ClassVar[ConfigContract[Any]]
    input_contract: ClassVar[InputContract[Any]]
    output_contract: ClassVar[OutputContract[Any]]

    def __init_subclass__(cls) -> None:
        super().__init_subclass__()
        for base in getattr(cls, "__orig_bases__", ()):
            if get_origin(base) is not Node:
                continue
            type_args = get_args(base)
            if len(type_args) != 3:
                continue
            config_model, input_model, output_model = type_args
            if not (
                isinstance(config_model, type)
                and issubclass(config_model, NodeConfig)
                and isinstance(input_model, type)
                and issubclass(input_model, NodeInput)
                and isinstance(output_model, type)
                and issubclass(output_model, NodeOutput)
            ):
                continue
            cls.config_contract = ConfigContract(model=config_model)
            cls.input_contract = derive_input_contract(input_model)
            cls.output_contract = derive_output_contract(output_model)
            validate_service_node(
                cls.__name__,
                cls.input_contract,
                cls.output_contract,
            )
            return

    @abstractmethod
    async def run(
        self,
        context: NodeExecutionContext,
        config: ConfigT,
        inputs: InputT,
        /,
    ) -> OutputT:
        """Execute one scalar invocation.

        MAP execution may call this method concurrently on the same node instance.
        Keep invocation-local mutable state inside this call rather than on ``self``.
        Let task cancellation propagate after any required cleanup.
        """
        ...

    @classmethod
    def validate_resolved_config(cls, config: Mapping[str, object]) -> None:
        """Validate cross-field config invariants before a node binds or runs."""

    @classmethod
    def validate_artifact_type_bindings(
        cls,
        bindings: Mapping[str, ArtifactTypeKey],
    ) -> None:
        """Refuse a binding that variable resolution cannot judge on its own.

        Resolution checks that every declared variable is bound, that each name
        is known, and that each key is an artifact type. A variable with a
        semantic constraint, such as one that must name a claimed file format,
        overrides this hook so an impossible binding never reaches a saved
        graph. Raise :class:`NodeContractResolutionError` with the reason.
        """


def shape_defaults(node_class: type[Node[Any, Any, Any]]) -> dict[str, object]:
    """Defaults that choose a port shape or declare an initial set of ports."""
    fields = node_class.config_contract.model.model_fields
    defaults: dict[str, object] = {}
    manifest_field = node_class.dynamic_ports_config_field
    if manifest_field and manifest_field in fields:
        manifest = cast(object, fields[manifest_field].default)
        if isinstance(manifest, DynamicPortManifest):
            defaults[manifest_field] = manifest.model_dump(mode="json")
    for port in (
        *node_class.input_contract.ports.values(),
        *node_class.output_contract.ports.values(),
    ):
        if port.shape_field is None or port.shape_field not in fields:
            continue
        default = cast(object, fields[port.shape_field].default)
        if default is not PydanticUndefined:
            defaults[port.shape_field] = default
    return defaults


def _configured_shape(
    port: InputPortSpec | OutputPortSpec,
    config: Mapping[str, object],
) -> PortShape | None:
    """The shape ``config`` names for a port, or ``None`` when its value names none.

    A port without a ``shape_field``, or whose field the config leaves out, keeps
    the shape it declares.
    """

    if port.shape_field is None or port.shape_field not in config:
        return port.shape
    raw_shape = config[port.shape_field]
    if not isinstance(raw_shape, str):
        return None
    try:
        return PortShape(raw_shape)
    except ValueError:
        return None


def _bound_artifact_type(
    contract: ArtifactTypeContract | None,
    bindings: Mapping[str, ArtifactTypeKey],
) -> ArtifactTypeContract | None:
    if isinstance(contract, ArtifactTypeVariable):
        return bindings.get(contract.name, contract)
    return contract


def resolve_input_port(
    port: InputPortSpec,
    bindings: Mapping[str, ArtifactTypeKey],
    config: Mapping[str, object],
) -> InputPortSpec:
    """One input port as a configured node offers it, without judging the node.

    An unbound type variable stays on the port, and a config value that names no
    shape leaves the declared one. :func:`resolve_node_contracts` refuses both
    before a node runs; a reader that only describes ports must not raise.
    """

    accepts = _bound_artifact_type(port.accepts, bindings)
    if port.shape_field is None:
        return replace(port, accepts=accepts)
    shape = _configured_shape(port, config) or port.shape
    return replace(port, accepts=accepts, shape=shape, accepted_shapes=(shape,))


def resolve_output_port(
    port: OutputPortSpec,
    bindings: Mapping[str, ArtifactTypeKey],
    config: Mapping[str, object],
) -> OutputPortSpec:
    """One output port as a configured node offers it, as tolerantly as an input."""

    produces = _bound_artifact_type(port.produces, bindings)
    shape = _configured_shape(port, config) or port.shape
    return replace(port, produces=produces, shape=shape)


def resolve_node_contracts(
    node: Node[Any, Any, Any],
    bindings: Mapping[str, ArtifactTypeKey],
    config: Mapping[str, object] | None = None,
) -> ResolvedNodeContracts:
    """Resolve one instance's artifact type variables, shapes and dynamic ports.

    A port that names a ``shape_field`` takes its shape from that config field;
    an omitted field uses its config default, then the shape the port declares.
    """

    variables: set[str] = set()
    for port in node.input_contract.ports.values():
        if isinstance(port.accepts, ArtifactTypeVariable):
            variables.add(port.accepts.name)
    for port in node.output_contract.ports.values():
        if isinstance(port.produces, ArtifactTypeVariable):
            variables.add(port.produces.name)
    raw_bindings = cast(Mapping[object, object], bindings)
    binding_names: set[str] = set()
    for raw_name in raw_bindings:
        if not isinstance(raw_name, str):
            raise NodeContractResolutionError(
                f"Node {node.operator_id!r} artifact type binding names must be "
                f"strings, got {type(raw_name).__name__}"
            )
        binding_names.add(raw_name)

    unknown = sorted(binding_names - variables)
    if unknown:
        rendered = ", ".join(unknown)
        raise NodeContractResolutionError(
            f"Node {node.operator_id!r} received unknown artifact type bindings: "
            f"{rendered}"
        )

    missing = sorted(variables - binding_names)
    if missing:
        rendered = ", ".join(missing)
        raise NodeContractResolutionError(
            f"Node {node.operator_id!r} is missing artifact type bindings: {rendered}"
        )

    for raw_name, raw_key in raw_bindings.items():
        if not isinstance(raw_name, str):
            continue
        if not isinstance(raw_key, ArtifactTypeKey):
            raise NodeContractResolutionError(
                f"Node {node.operator_id!r} artifact type binding {raw_name!r} "
                f"must be an ArtifactTypeKey, got {type(raw_key).__name__}"
            )
        if raw_key.id.strip() == "":
            raise NodeContractResolutionError(
                f"Node {node.operator_id!r} artifact type binding {raw_name!r} must "
                "reference a non-empty artifact type id"
            )
        if raw_key.id != raw_key.id.strip():
            raise NodeContractResolutionError(
                f"Node {node.operator_id!r} artifact type binding {raw_name!r} must "
                "reference an artifact type id without surrounding whitespace"
            )
        if isinstance(raw_key.schema_version, bool) or raw_key.schema_version < 1:
            raise NodeContractResolutionError(
                f"Node {node.operator_id!r} artifact type binding {raw_name!r} must "
                "reference a positive schema version"
            )

    node.validate_artifact_type_bindings(bindings)
    settings = {
        name: cast(object, field.default)
        for name, field in node.config_contract.model.model_fields.items()
        if field.default is not PydanticUndefined
    }
    if config is not None:
        settings.update(config)
    node.validate_resolved_config(settings)
    for port in (
        *node.input_contract.ports.values(),
        *node.output_contract.ports.values(),
    ):
        if port.shape_field is None or _configured_shape(port, settings) is not None:
            continue
        # A bad value is a mistake about the node's own configuration, so it is refused
        # here rather than resolved to the port's declared default.
        raise NodeContractResolutionError(
            f"Node {node.operator_id!r} port {port.name!r} shape field "
            f"{port.shape_field!r} must be 'one' or 'many', "
            f"got {settings[port.shape_field]!r}"
        )
    inputs = {
        name: resolve_input_port(port, bindings, settings)
        for name, port in node.input_contract.ports.items()
    }
    outputs = {
        name: resolve_output_port(port, bindings, settings)
        for name, port in node.output_contract.ports.items()
    }
    input_model = node.input_contract.model
    output_model = node.output_contract.model
    if node.dynamic_ports_config_field is not None:
        manifest = parse_dynamic_ports(
            settings.get(node.dynamic_ports_config_field),
            inputs.keys() | reserved_field_names(input_model),
            outputs.keys() | reserved_field_names(output_model),
        )
        preserve_refs = node.dynamic_ports_preserve_refs
        dynamic_inputs = tuple(
            port.input_spec(preserve_refs=preserve_refs) for port in manifest.inputs
        )
        dynamic_outputs = tuple(port.output_spec() for port in manifest.outputs)
        inputs.update((port.name, port) for port in dynamic_inputs)
        outputs.update((port.name, port) for port in dynamic_outputs)
        input_model = dynamic_model(input_model, preserve_refs, dynamic_inputs)
        output_model = dynamic_model(output_model, preserve_refs, dynamic_outputs)
    return ResolvedNodeContracts(
        input_contract=InputContract(model=input_model, ports=inputs),
        output_contract=OutputContract(
            model=output_model,
            ports=outputs,
            has_dynamic_ports=output_model is not node.output_contract.model,
        ),
    )
