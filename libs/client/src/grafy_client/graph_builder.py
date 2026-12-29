import json
import re
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from functools import cache
from typing import Literal, cast

from pydantic import BaseModel, ValidationError
from pydantic.errors import PydanticInvalidForJsonSchema

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.domain.graph_documents import (
    DEFAULT_ANNOTATION_COLOR,
    CanvasGraph,
    CardSourceArtifact,
    CardSourceOutput,
    GraphPoint,
    GraphArtifactTypeBinding,
    GraphConversion,
    CanvasEdge,
    GraphInputPlug,
    CanvasNode,
    CanvasOrigin,
    GraphPresentationBinding,
    CanvasNote,
    GraphPresentationBindingMapping,
    ProjectView,
    CanvasCard,
    GraphProjection,
)
from grafy_core.kernel.expansion import expand_canvas
from grafy_core.kernel.instances import ExpandedInstance, InstanceKey
from grafy_core.kernel.interface import (
    CanvasInterfaces,
    GraphInterface,
    InterfacePort,
    PortContract,
    ResolvedPorts,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes import ArtifactTypeVariable, Node, PortShape
from grafy_core.nodes.config_ports import is_config_port_name
from grafy_core.contracts.schema import validate_json_schema_value

from grafy_client.source_cards import with_source_cards
from grafy_client.graph_ports import (
    CatalogPortResolver,
    graph_interface,
    resolve_catalog_ports,
    schema_property_names,
)
from grafy_client.models import (
    CatalogArtifactType,
    CatalogConversion,
    CatalogNode,
    NodeCatalog,
)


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


def catalog_candidates(
    catalog: NodeCatalog,
    operator_id: str,
    operator_version: int | None,
    plugin_slug: str | None = None,
) -> list[CatalogNode]:
    """Resolve unpinned versions by visibility only when it is unambiguous."""
    matching = [
        node
        for node in catalog.nodes
        if node.operator_id == operator_id
        and (operator_version is None or node.operator_version == operator_version)
        and (plugin_slug is None or node.plugin_slug == plugin_slug)
    ]
    if operator_version is None and len(matching) > 1:
        visible = [node for node in matching if node.catalog_visible]
        if len(visible) == 1:
            return visible
    return matching


class GraphBuilderError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class NodeHandle:
    node_id: str
    builder_identity: object = field(repr=False, compare=False)
    _authored: "_AuthoredNode | _CallNode | None" = field(
        default=None, repr=False, compare=False
    )

    def input(self, port: str) -> "InputHandle":
        if self._authored is not None:
            self._authored.input(port)
        return InputHandle(
            node_id=self.node_id,
            port=port,
            builder_identity=self.builder_identity,
        )

    def output(self, port: str) -> "OutputHandle":
        if self._authored is not None:
            self._authored.output(port)
        return OutputHandle(
            node_id=self.node_id,
            port=port,
            builder_identity=self.builder_identity,
        )


@dataclass(frozen=True, slots=True)
class InputHandle:
    node_id: str
    port: str
    builder_identity: object = field(repr=False, compare=False)


@dataclass(frozen=True, slots=True)
class OutputHandle:
    node_id: str
    port: str
    builder_identity: object = field(repr=False, compare=False)


@dataclass(frozen=True, slots=True)
class CardHandle:
    """An artifact card on the canvas: a Library card or one showing an output."""

    card_id: str
    artifact_ref: ArtifactRef | ArtifactRefSequence | None = None
    builder_identity: object = field(default=None, repr=False, compare=False)


type ArtifactValue = ArtifactRef | ArtifactRefSequence

InteractionEffect = Literal["filter", "highlight", "focus"]


def _value_type(value: ArtifactValue) -> ArtifactTypeKey:
    return ArtifactTypeKey(id=value.artifact_type, schema_version=value.schema_version)


def _stored_value(card: CanvasCard) -> ArtifactValue | None:
    """What a card itself holds; one that shows a step output holds nothing."""
    source = card.source
    if source is None or source.kind != "artifact":
        return None
    return source.artifact_ref


def _value_owners(value: ArtifactValue) -> int:
    if isinstance(value, ArtifactRef):
        return 1
    return len(value.item_refs)


@dataclass(slots=True)
class _WiringNode:
    node: CanvasNode

    def bind(self, variable: str, artifact_type: ArtifactTypeKey) -> None:
        bindings = self.node.artifact_type_binding_map()
        bindings[variable] = artifact_type
        self.node = self.node.model_copy(
            update={"artifact_type_bindings": _bindings(bindings)}
        )

    def new_plug(self, port: PortContract) -> GraphInputPlug | None:
        if not port.instance_plugs:
            return None
        plugs = self.node.input_plugs
        return GraphInputPlug(
            id=_fresh_id("plug", len(plugs) + 1, {plug.id for plug in plugs}),
            port=port.name,
        )

    def add_plug(self, plug: GraphInputPlug) -> None:
        self.node = self.node.model_copy(
            update={"input_plugs": (*self.node.input_plugs, plug)}
        )


@dataclass(slots=True)
class _AuthoredNode(_WiringNode):
    catalog_node: CatalogNode
    ports: ResolvedPorts = field(init=False)

    def __post_init__(self) -> None:
        self.ports = resolve_catalog_ports(
            self.node, self.catalog_node, include_config=True
        )

    def input(self, name: str) -> PortContract:
        for port in self.ports.inputs:
            if port.name == name:
                return port
        raise GraphBuilderError(f"Node {self.node.id} has no input port {name!r}")

    def output(self, name: str) -> PortContract:
        for port in self.ports.outputs:
            if port.name == name:
                return port
        raise GraphBuilderError(f"Node {self.node.id} has no output port {name!r}")

    def bind(self, variable: str, artifact_type: ArtifactTypeKey) -> None:
        super(_AuthoredNode, self).bind(variable, artifact_type)
        self.ports = resolve_catalog_ports(
            self.node, self.catalog_node, include_config=True
        )


@dataclass(slots=True)
class _CallNode(_WiringNode):
    resolve: Callable[[str], GraphInterface]

    def interface(self) -> GraphInterface:
        return self.resolve(self.node.operator_id)

    def input(self, name: str) -> PortContract:
        return self._port(self.interface().input(name), "input", name)

    def output(self, name: str) -> PortContract:
        return self._port(self.interface().output(name), "output", name)

    def _port(
        self, exposed: InterfacePort | None, direction: str, name: str
    ) -> PortContract:
        if exposed is None:
            raise GraphBuilderError(
                f"Node {self.node.id} has no {direction} port {name!r}"
            )
        contract = replace(exposed.contract, name=name)
        variable = contract.artifact_type_variable
        bindings = self.node.artifact_type_binding_map()
        if variable is not None and variable in bindings:
            return replace(
                contract, artifact_type=bindings[variable], artifact_type_variable=None
            )
        return contract


def _affected(
    instance: ExpandedInstance, change: _AuthoredNode | CanvasEdge | CanvasOrigin
) -> bool:
    if isinstance(change, _AuthoredNode):
        return instance.key.node_id == change.node.id
    if isinstance(change, CanvasEdge):
        return any(
            connection.edge.id == change.id for connection in instance.connections
        )
    return any(origin.id == change.id for origin in instance.origins)


def _mapped(instance: ExpandedInstance) -> bool:
    return any(
        connection.edge.collection_mode == "map" for connection in instance.connections
    ) or any(origin.collection_mode == "map" for origin in instance.origins)


def _check_mapped_outputs(authored: _AuthoredNode) -> None:
    outputs = [port for port in authored.ports.outputs if port.kind == "artifact"]
    if not outputs:
        raise GraphBuilderError(
            f"Node {authored.node.id!r} MAP invocation requires at least one artifact output port"
        )
    fields = schema_property_names(authored.catalog_node.output_schema)
    non_ports = fields - {port.name for port in outputs}
    if non_ports:
        raise GraphBuilderError(
            f"Node {authored.node.id!r} MAP output model has non-port fields: "
            + ", ".join(sorted(non_ports))
        )
    for port in outputs:
        if port.shape is not PortShape.ONE:
            raise GraphBuilderError(
                f"Node {authored.node.id!r} MAP output {port.name!r} must have shape 'one', "
                f"got {port.shape.value!r}"
            )


def _check_map_edges(edges: Sequence[CanvasEdge]) -> None:
    # Saved graph hydration counts even disabled MAP edges against this limit.
    targets: set[tuple[str, str]] = set()
    for edge in edges:
        if edge.collection_mode != "map":
            continue
        target = (edge.to_node, edge.to_port)
        if target in targets:
            raise GraphBuilderError(
                f"Input {edge.to_node}.{edge.to_port} accepts at most one MAP edge"
            )
        targets.add(target)


def _check_map_input(target: InputHandle, port: PortContract) -> None:
    if is_config_port_name(target.port):
        raise GraphBuilderError(f"Cannot map setting {target.node_id}.{target.port}")
    if port.instance_plugs or port.variadic:
        raise GraphBuilderError(
            f"Mapped connection cannot target variadic or instance-plug input "
            f"{target.node_id}.{target.port}"
        )


def _bindings(
    bindings: Mapping[str, ArtifactTypeKey],
) -> tuple[GraphArtifactTypeBinding, ...]:
    return tuple(
        GraphArtifactTypeBinding(variable=name, artifact_type=key)
        for name, key in sorted(bindings.items())
    )


def _validate_config(listed: CatalogNode, config: dict[str, object]) -> None:
    try:
        validate_json_schema_value(
            json.dumps(listed.config_schema, ensure_ascii=False), config
        )
    except ValueError as exc:
        raise GraphBuilderError(
            f"Invalid configuration for {listed.operator_id}@{listed.operator_version}: {exc}"
        ) from exc


def _fresh_id(prefix: str, start: int, taken: set[str]) -> str:
    """``prefix-NNNN`` from ``start`` up, skipping ids a loaded canvas already uses."""
    number = start
    while f"{prefix}-{number:04d}" in taken:
        number += 1
    return f"{prefix}-{number:04d}"


def _contract_names(port: PortContract) -> str:
    return ", ".join(f"{key.id}@{key.version}" for key in port.service_contracts)


def _artifact_type_variables(catalog_node: CatalogNode) -> set[str]:
    variables = {
        port.artifact_type_variable
        for port in (*catalog_node.inputs, *catalog_node.outputs)
        if port.artifact_type_variable is not None
    }
    return variables


class GraphBuilder:
    """Assembles a canvas, or the contents of one Graph, against the node catalog.

    A step or card names the Graph it goes into with ``graph_id``, one that was
    loaded or added with :meth:`add_graph`. Without it the item stands loose.
    """

    def __init__(self, catalog: NodeCatalog) -> None:
        self._catalog = catalog
        self._identity = object()
        self._nodes: dict[str, _AuthoredNode | _CallNode] = {}
        self._edges: list[CanvasEdge] = []
        self._origins: list[CanvasOrigin] = []
        self._cards: list[CanvasCard] = []
        self._placed_origins: set[str] = set()
        self._card_bindings: list[GraphPresentationBinding] = []
        # Loaded from an existing canvas and carried through unchanged: nodes the
        # catalog cannot describe (modules, a node of an unsubscribed
        # pack), notes and views.
        self._opaque_nodes: dict[str, CanvasNode] = {}
        self._node_order: list[str] = []
        self._views: tuple[ProjectView, ...] = ()
        self._notes: tuple[CanvasNote, ...] = ()
        self._graphs: list[CanvasGraph] = []

    @classmethod
    def from_document(
        cls, catalog: NodeCatalog, canvas: CanvasDocument
    ) -> "GraphBuilder":
        """A builder holding an existing canvas, to edit it with the same checks.

        Call nodes and builtins the catalog describes become handles that
        :meth:`connect`, :meth:`place` and :meth:`add_output_card` validate against;
        anything else is kept as it is. :meth:`build` returns the canvas with the
        edits applied and every untouched part, layouts and notes included,
        exactly as loaded.
        """
        builder = cls(catalog)
        resolver = CatalogPortResolver(catalog)
        for node in canvas.nodes:
            builder._node_order.append(node.id)
            if node.kind == "call":
                builder._nodes[node.id] = _CallNode(node, builder._interface)
                continue
            catalog_node = resolver.listed_node(node)
            if node.kind != "builtin" or catalog_node is None:
                builder._opaque_nodes[node.id] = node
                continue
            builder._nodes[node.id] = _AuthoredNode(node, catalog_node)
        builder._graphs = list(canvas.graphs)
        builder._edges = list(canvas.edges)
        builder._origins = list(canvas.origins)
        builder._cards = list(canvas.cards)
        builder._card_bindings = list(canvas.bindings)
        builder._views = canvas.views
        builder._notes = canvas.notes
        return builder

    def _interface(self, graph_id: str) -> GraphInterface:
        return graph_interface(
            self.build(require_complete=False), graph_id, self._catalog
        )

    def add_graph(
        self, graph_id: str, *, name: str, color: str = DEFAULT_ANNOTATION_COLOR
    ) -> None:
        """A new named frame. Put steps into it with their ``graph_id``."""
        if any(graph.id == graph_id for graph in self._graphs):
            raise GraphBuilderError(f"Graph id {graph_id!r} is already in use")
        self._graphs.append(CanvasGraph(id=graph_id, name=name, color=color))

    def node(self, node_id: str) -> NodeHandle:
        """The handle of a node this builder holds, by id."""
        authored = self._nodes.get(node_id)
        if authored is None:
            if node_id in self._opaque_nodes:
                raise GraphBuilderError(
                    f"Node {node_id!r} is not in the catalog (a module "
                    "node, or a node of an unsubscribed pack); it cannot be "
                    "validated here"
                )
            raise GraphBuilderError(f"No node {node_id!r} on this canvas")
        return NodeHandle(node_id, self._identity, authored)

    def card(self, card_id: str) -> CardHandle:
        """The handle of a card this builder holds, by id."""
        for card in self._cards:
            if card.id == card_id:
                return CardHandle(
                    card_id=card.id,
                    artifact_ref=_stored_value(card),
                    builder_identity=self._identity,
                )
        raise GraphBuilderError(f"No card {card_id!r} on this canvas")

    def _node_ids(self) -> set[str]:
        return set(self._nodes) | set(self._opaque_nodes)

    def add[
        ConfigT: NodeConfig,
        InputT: NodeInput,
        OutputT: NodeOutput,
    ](
        self,
        node_class: type[Node[ConfigT, InputT, OutputT]],
        config: ConfigT,
        *,
        bindings: Mapping[str, ArtifactTypeKey] | None = None,
        position: GraphPoint | None = None,
        node_id: str | None = None,
        graph_id: str | None = None,
    ) -> NodeHandle:
        matching = [
            node
            for node in self._catalog.nodes
            if node.operator_id == node_class.operator_id
            and node.operator_version == node_class.operator_version
            and node.plugin_slug == node_class.plugin_slug
        ]
        if len(matching) != 1:
            raise GraphBuilderError(
                f"Workspace catalog does not expose exactly one "
                f"{node_class.plugin_slug!r} Plugin node "
                f"{node_class.operator_id}@{node_class.operator_version}"
            )
        catalog_node = matching[0]
        if catalog_node.config_schema != _model_json_schema(
            node_class.config_contract.model
        ):
            raise GraphBuilderError(
                f"Local node class {node_class.operator_id}@"
                f"{node_class.operator_version} does not match the catalog config "
                "contract"
            )
        if catalog_node.input_schema != _model_json_schema(
            node_class.input_contract.model
        ) or catalog_node.output_schema != _model_json_schema(
            node_class.output_contract.model
        ):
            raise GraphBuilderError(
                f"Local node class {node_class.operator_id}@"
                f"{node_class.operator_version} does not match the catalog "
                "input/output schemas"
            )

        local_ports: list[tuple[object, ...]] = []
        for port in node_class.input_contract.ports.values():
            artifact_type = (
                None if isinstance(port.accepts, ArtifactTypeVariable) else port.accepts
            )
            artifact_type_variable = (
                port.accepts.name
                if isinstance(port.accepts, ArtifactTypeVariable)
                else None
            )
            local_ports.append(
                (
                    port.name,
                    "input",
                    artifact_type,
                    artifact_type_variable,
                    port.shape_field,
                    port.shape,
                    port.accepted_shapes,
                    port.instance_plugs,
                    port.variadic,
                    port.required,
                    port.also_accepts,
                    None,
                )
            )
        for port in node_class.output_contract.ports.values():
            artifact_type = (
                None
                if isinstance(port.produces, ArtifactTypeVariable)
                else port.produces
            )
            artifact_type_variable = (
                port.produces.name
                if isinstance(port.produces, ArtifactTypeVariable)
                else None
            )
            local_ports.append(
                (
                    port.name,
                    "output",
                    artifact_type,
                    artifact_type_variable,
                    port.shape_field,
                    port.shape,
                    (port.shape,),
                    False,
                    False,
                    port.required,
                    (),
                    port.review,
                )
            )
        catalog_ports = [
            (
                port.name,
                port.direction,
                port.artifact_type,
                port.artifact_type_variable,
                port.shape_field,
                port.shape,
                port.accepted_shapes,
                port.instance_plugs,
                port.variadic,
                port.required,
                port.also_accepts,
                port.review,
            )
            for port in (*catalog_node.inputs, *catalog_node.outputs)
        ]
        if (
            local_ports != catalog_ports
            or catalog_node.dynamic_ports_config_field
            != node_class.dynamic_ports_config_field
        ):
            raise GraphBuilderError(
                f"Local node class {node_class.operator_id}@"
                f"{node_class.operator_version} does not match the catalog port "
                "contracts"
            )
        if not isinstance(config, node_class.config_contract.model):
            try:
                config = node_class.config_contract.model.model_validate(config)
            except ValidationError as exc:
                raise GraphBuilderError(
                    f"Invalid configuration for {node_class.operator_id}@"
                    f"{node_class.operator_version}: {exc}"
                ) from exc

        return self._append_node(
            catalog_node,
            config.model_dump(mode="json"),
            bindings=bindings,
            position=position,
            node_id=node_id,
            graph_id=graph_id,
        )

    def add_catalog_node(
        self,
        operator_id: str,
        config: Mapping[str, object],
        *,
        operator_version: int | None = None,
        plugin_slug: str | None = None,
        bindings: Mapping[str, ArtifactTypeKey] | None = None,
        position: GraphPoint | None = None,
        node_id: str | None = None,
        graph_id: str | None = None,
    ) -> NodeHandle:
        matching = catalog_candidates(
            self._catalog, operator_id, operator_version, plugin_slug
        )
        if len(matching) != 1:
            version = "" if operator_version is None else f"@{operator_version}"
            plugin = "" if plugin_slug is None else f" from Plugin {plugin_slug!r}"
            raise GraphBuilderError(
                "Workspace catalog does not expose exactly one node "
                f"{operator_id}{version}{plugin}"
            )
        catalog_node = matching[0]
        config_payload = dict(config)
        _validate_config(catalog_node, config_payload)
        return self._append_node(
            catalog_node,
            config_payload,
            bindings=bindings,
            position=position,
            node_id=node_id,
            graph_id=graph_id,
        )

    def _append_node(
        self,
        catalog_node: CatalogNode,
        config: dict[str, object],
        *,
        bindings: Mapping[str, ArtifactTypeKey] | None,
        position: GraphPoint | None,
        node_id: str | None = None,
        graph_id: str | None = None,
    ) -> NodeHandle:
        if not catalog_node.runnable:
            raise GraphBuilderError(
                f"Catalog node {catalog_node.operator_id}@"
                f"{catalog_node.operator_version} is in a catalog this build cannot run"
            )

        if node_id is None:
            node_number = len(self._nodes) + 1
            slug = re.sub(
                r"[^a-z0-9]+",
                "-",
                catalog_node.operator_id.lower(),
            ).strip("-")
            node_id = f"node-{node_number:04d}-{slug}"
            while node_id in self._node_ids():
                node_number += 1
                node_id = f"node-{node_number:04d}-{slug}"
        elif node_id.strip() != node_id or node_id == "":
            raise GraphBuilderError(
                f"Node id {node_id!r} must be non-blank and trimmed"
            )
        if node_id in self._node_ids():
            raise GraphBuilderError(f"Node id {node_id!r} is already on this canvas")
        explicit_bindings = dict(bindings or {})
        unknown_bindings = sorted(
            set(explicit_bindings) - _artifact_type_variables(catalog_node)
        )
        if unknown_bindings:
            raise GraphBuilderError(
                f"Node {catalog_node.operator_id}@{catalog_node.operator_version} "
                "received unknown artifact type bindings: "
                + ", ".join(unknown_bindings)
            )
        index = len(self._node_order)
        node = CanvasNode(
            kind="builtin",
            id=node_id,
            operator_id=catalog_node.operator_id,
            operator_version=catalog_node.operator_version,
            config=config,
            position=position
            or GraphPoint(x=float((index % 4) * 360), y=float((index // 4) * 240)),
            graph_id=graph_id,
            artifact_type_bindings=_bindings(explicit_bindings),
        )
        self._nodes[node_id] = _AuthoredNode(node, catalog_node)
        self._node_order.append(node_id)
        return self.node(node_id)

    def configure_node(self, handle: NodeHandle, config: Mapping[str, object]) -> None:
        """Replace the config, keeping handles live and existing wiring intact."""
        if handle.builder_identity is not self._identity:
            raise GraphBuilderError("Cannot configure a node from another builder")
        authored = self._nodes.get(handle.node_id)
        if authored is None:
            raise GraphBuilderError(f"No node {handle.node_id!r} on this canvas")
        if isinstance(authored, _CallNode):
            raise GraphBuilderError("A call node has no operator configuration")
        payload = dict(config)
        _validate_config(authored.catalog_node, payload)
        updated = CanvasNode.model_validate(
            {**authored.node.model_dump(), "config": payload}
        )
        candidate = _AuthoredNode(updated, authored.catalog_node)
        if candidate.ports != authored.ports:
            before = self.build(require_complete=False)
            self._check_wiring(candidate, before, before.replace_node(updated))
        authored.node = updated
        authored.ports = candidate.ports

    def _check_output_cards(
        self,
        change: _AuthoredNode,
        before: CanvasDocument,
        after: CanvasDocument,
        resolver: CatalogPortResolver,
    ) -> None:
        previous = CanvasInterfaces(before, resolver)
        updated = CanvasInterfaces(after, resolver)
        for card in self._cards:
            source = card.source
            if not isinstance(source, CardSourceOutput):
                continue
            if source.node_id == change.node.id:
                change.output(source.port)
                continue
            owner = self._nodes.get(source.node_id)
            if not isinstance(owner, _CallNode):
                continue
            # Nested calls can also lose a port when a sibling now shares its
            # name. Ignore cards that were already broken before this edit.
            callee = owner.node.operator_id
            if updated.interface(callee).output(source.port) is not None:
                continue
            if previous.interface(callee).output(source.port) is not None:
                raise GraphBuilderError(
                    f"Node {source.node_id} has no output port {source.port!r}"
                )

    def _check_feed(
        self, feed: CanvasEdge | CanvasOrigin, plug: GraphInputPlug | None = None
    ) -> None:
        # A direct edit inside a callee can consume an exposed port or read an
        # output widened by a MAP driver on an enclosing call.
        if feed.collection_mode != "map":
            graph_id = self._nodes[feed.to_node].node.graph_id
            if graph_id is None or not any(
                isinstance(node, _CallNode) and node.node.operator_id == graph_id
                for node in self._nodes.values()
            ):
                return

        before = self.build(require_complete=False)
        candidate = before
        if plug is not None:
            target = _WiringNode(before.get_node(feed.to_node))
            target.add_plug(plug)
            candidate = before.replace_node(target.node)
        if isinstance(feed, CanvasEdge):
            edges = (*before.edges, feed)
            if feed.collection_mode == "map":
                _check_map_edges(edges)
            after = candidate.with_changes(edges=edges)
        else:
            after = candidate.with_changes(origins=(*before.origins, feed))
        self._check_wiring(feed, before, after)

    def _check_wiring(
        self,
        change: _AuthoredNode | CanvasEdge | CanvasOrigin,
        before: CanvasDocument,
        after: CanvasDocument,
    ) -> None:
        """Check the proposed edit before mutating handles, bindings or wires.

        Expansion resolves a call input to the step that actually maps, including
        its hidden outputs and the consumers inside the call. Only a step with
        its own map driver widens, so direct consumers need no further propagation.
        """
        resolver = CatalogPortResolver(self._catalog)
        if isinstance(change, _AuthoredNode):
            self._check_output_cards(change, before, after, resolver)

        graph = expand_canvas(after, project_id="", ports=resolver, tolerant=True)
        if graph.broken:
            existing = expand_canvas(
                before, project_id="", ports=resolver, tolerant=True
            )
            for broken in graph.broken:
                if broken not in existing.broken:
                    raise GraphBuilderError(
                        f"Call {broken.call.node_id!r} has no {broken.direction} port {broken.port!r}"
                    )
        affected = {
            instance.key
            for instance in graph.instances.values()
            if _affected(instance, change)
        }
        if not affected and not isinstance(change, _AuthoredNode):
            raise GraphBuilderError(
                f"Cannot resolve input {change.to_node}.{change.to_port}"
            )

        @cache
        def authored(key: InstanceKey) -> _AuthoredNode | None:
            instance = graph.instances[key]
            original = self._nodes.get(key.node_id)
            if not isinstance(original, _AuthoredNode):
                return None
            if instance.node is original.node:
                return original
            return _AuthoredNode(instance.node, original.catalog_node)

        for key in affected:
            instance = graph.instances[key]
            node = authored(key)
            if node is None:
                continue
            if _mapped(instance):
                _check_mapped_outputs(node)
            if isinstance(change, _AuthoredNode):
                for origin in instance.origins:
                    self._origin_type(
                        InputHandle(key.node_id, origin.to_port, self._identity),
                        node.input(origin.to_port),
                        origin.value,
                        origin.conversion_path,
                        origin.collection_mode,
                    )

        for target in graph.instances.values():
            for connection in target.connections:
                if connection.source not in affected and target.key not in affected:
                    continue
                source = graph.instances[connection.source]
                self._check_edge(
                    connection.edge,
                    authored(source.key),
                    authored(target.key),
                    mapped=_mapped(source),
                )

    def _check_edge(
        self,
        edge: CanvasEdge,
        source: _AuthoredNode | None,
        target: _AuthoredNode | None,
        *,
        mapped: bool,
    ) -> None:
        output = source.output(edge.from_port) if source is not None else None
        port = target.input(edge.to_port) if target is not None else None
        if output is None or port is None or output.kind == "service":
            return
        if edge.projection is not None:
            output = self._projected_output(output, edge.projection)
        self._connection_types(
            OutputHandle(edge.from_node, edge.from_port, self._identity),
            output,
            InputHandle(edge.to_node, edge.to_port, self._identity),
            port,
            edge.conversion_path,
            edge.collection_mode,
            mapped=mapped,
        )

    def _projected_output(
        self, output: PortContract, projection: GraphProjection
    ) -> PortContract:
        for entry in self._catalog.artifact_types:
            listed = CatalogArtifactType.model_validate(entry)
            if listed.key != output.artifact_type:
                continue
            for field_projection in listed.field_projections:
                if field_projection.path == projection.path:
                    return replace(
                        output, artifact_type=field_projection.target_artifact_type
                    )
        raise GraphBuilderError(
            f"Output {output.name!r} has no declared projection {'.'.join(projection.path)!r}"
        )

    def connect(
        self,
        source: OutputHandle,
        target: InputHandle,
        *,
        conversion_path: Sequence[GraphConversion] = (),
        collection_mode: Literal["direct", "map"] = "direct",
    ) -> None:
        """Wire an output to an input, checked against the catalog.

        A step that already takes a mapped connection or origin runs once per item,
        so its artifact outputs are lists. Adding a mapped input also checks
        any consumers already connected to those outputs.
        """
        if (
            source.builder_identity is not self._identity
            or target.builder_identity is not self._identity
        ):
            raise GraphBuilderError("Cannot connect handles from another graph builder")

        source_node = self._nodes.get(source.node_id)
        target_node = self._nodes.get(target.node_id)
        if source_node is None or target_node is None:
            raise GraphBuilderError("Cannot connect a node that is not on this canvas")

        source_port = source_node.output(source.port)
        target_port = target_node.input(target.port)
        if source_port.kind == "service" or target_port.kind == "service":
            self._connect_service(
                source,
                source_port,
                target,
                target_port,
                conversion_path=conversion_path,
                collection_mode=collection_mode,
            )
            return

        inferred_source, current_type = self._connection_types(
            source,
            source_port,
            target,
            target_port,
            conversion_path,
            collection_mode,
            mapped=self._runs_per_item(source),
        )
        if not target_port.variadic and self._input_is_satisfied(target):
            raise GraphBuilderError(
                f"Input {target.node_id}.{target.port} accepts at most one edge"
            )

        input_plug = target_node.new_plug(target_port)
        edge = CanvasEdge(
            id=self._next_edge_id(),
            from_node=source.node_id,
            from_port=source.port,
            to_node=target.node_id,
            to_port=target.port,
            to_plug=None if input_plug is None else input_plug.id,
            collection_mode=collection_mode,
            conversion_path=tuple(conversion_path),
        )
        self._check_feed(edge, input_plug)
        if source_port.artifact_type_variable is not None:
            source_node.bind(source_port.artifact_type_variable, inferred_source)
        if target_port.artifact_type_variable is not None:
            target_node.bind(target_port.artifact_type_variable, current_type)
        if input_plug is not None:
            target_node.add_plug(input_plug)
        self._edges.append(edge)

    def _connection_types(
        self,
        source: OutputHandle,
        source_port: PortContract,
        target: InputHandle,
        target_port: PortContract,
        conversion_path: Sequence[GraphConversion],
        collection_mode: Literal["direct", "map"],
        *,
        mapped: bool,
    ) -> tuple[ArtifactTypeKey, ArtifactTypeKey]:
        source_shape = PortShape.MANY if mapped else source_port.shape
        if collection_mode == "map":
            if source_shape is not PortShape.MANY:
                raise GraphBuilderError(
                    f"Mapped connection {source.node_id}.{source.port} requires "
                    "a many-shaped output"
                )
            _check_map_input(target, target_port)
        elif source_shape not in target_port.accepted_shapes:
            raise GraphBuilderError(
                f"Cannot connect {source.node_id}.{source.port} shape "
                f"{source_shape.value!r} to {target.node_id}.{target.port}; "
                "the input does not accept that shape"
            )

        resolved_source = source_port.artifact_type
        resolved_target = target_port.artifact_type

        if resolved_source is None and resolved_target is None:
            raise GraphBuilderError(
                f"Cannot infer artifact type for connection {source.node_id}."
                f"{source.port} to {target.node_id}.{target.port}; bind the type "
                "variable when adding one of the nodes"
            )

        catalog_conversion_path: list[tuple[GraphConversion, CatalogConversion]] = []
        for requested in conversion_path:
            matching_conversions = [
                conversion
                for conversion in self._catalog.artifact_conversions
                if conversion.key.id == requested.id
                and conversion.key.version == requested.version
            ]
            if len(matching_conversions) != 1:
                raise GraphBuilderError(
                    f"Catalog does not declare conversion {requested.id}@"
                    f"{requested.version}"
                )
            catalog_conversion_path.append((requested, matching_conversions[0]))

        if resolved_source is None:
            if catalog_conversion_path:
                inferred_source = catalog_conversion_path[0][1].source
            else:
                if resolved_target is None:
                    raise GraphBuilderError(
                        "Source artifact type could not be resolved"
                    )
                inferred_source = resolved_target
        else:
            inferred_source = resolved_source

        current_type = inferred_source
        visited_types = {current_type}
        for requested, conversion in catalog_conversion_path:
            if conversion.source != current_type:
                raise GraphBuilderError(
                    f"Conversion {requested.id}@{requested.version} expects "
                    f"{conversion.source.id}@{conversion.source.schema_version}, "
                    f"not {current_type.id}@{current_type.schema_version}"
                )
            if conversion.target in visited_types:
                raise GraphBuilderError(
                    "Artifact conversion path must not contain a cycle"
                )
            current_type = conversion.target
            visited_types.add(current_type)

        # A concrete input also takes the types it lists beside its own, unconverted.
        # A type variable lists none, so it takes exactly what arrives.
        if resolved_target is not None and current_type not in {
            resolved_target,
            *target_port.also_accepts,
        }:
            raise GraphBuilderError(
                f"Cannot connect artifact type {inferred_source.id}@"
                f"{inferred_source.schema_version} to {resolved_target.id}@"
                f"{resolved_target.schema_version} with the requested conversion path"
            )

        return inferred_source, current_type

    def _connect_service(
        self,
        source: OutputHandle,
        source_port: PortContract,
        target: InputHandle,
        target_port: PortContract,
        *,
        conversion_path: Sequence[GraphConversion],
        collection_mode: Literal["direct", "map"],
    ) -> None:
        """Wire a provider to the step that uses it, under the rules a Run applies.

        A service carries no artifact, so there is no type to infer, nothing to
        convert and no list to map. The two ports only need a contract in common.
        """
        connection = f"{source.node_id}.{source.port} to {target.node_id}.{target.port}"
        if source_port.kind != target_port.kind:
            raise GraphBuilderError(
                f"Cannot connect {connection}: the output is {source_port.kind} and "
                f"the input is {target_port.kind}"
            )
        if collection_mode == "map":
            raise GraphBuilderError(
                f"Cannot map service connection {connection}; a service is never a list"
            )
        if conversion_path:
            raise GraphBuilderError(
                f"Cannot convert service connection {connection}; a service carries "
                "no artifact"
            )
        if set(source_port.service_contracts).isdisjoint(target_port.service_contracts):
            raise GraphBuilderError(
                f"Cannot connect {connection}: the output provides "
                f"{_contract_names(source_port)}, the input accepts "
                f"{_contract_names(target_port)}"
            )
        if not target_port.variadic and self._input_is_satisfied(target):
            raise GraphBuilderError(
                f"Input {target.node_id}.{target.port} accepts at most one edge"
            )
        edge = CanvasEdge(
            id=self._next_edge_id(),
            from_node=source.node_id,
            from_port=source.port,
            to_node=target.node_id,
            to_port=target.port,
        )
        self._check_feed(edge)
        self._edges.append(edge)

    def _runs_per_item(self, source: OutputHandle) -> bool:
        """Only outputs owned by the mapped step of a call become lists."""
        mapped = {
            edge.to_port
            for edge in self._edges
            if edge.enabled
            and edge.to_node == source.node_id
            and edge.collection_mode == "map"
        }
        mapped.update(
            origin.to_port
            for origin in self._origins
            if origin.to_node == source.node_id and origin.collection_mode == "map"
        )
        node = self._nodes[source.node_id]
        if not mapped or not isinstance(node, _CallNode):
            return bool(mapped)
        interface = node.interface()
        output = interface.output(source.port)
        if output is None:
            return False
        for port in interface.inputs:
            if port.name not in mapped:
                continue
            if (
                port.source.node_id == output.source.node_id
                and port.source.call_path == output.source.call_path
            ):
                return True
        return False

    def _next_edge_id(self) -> str:
        return _fresh_id(
            "edge", len(self._edges) + 1, {edge.id for edge in self._edges}
        )

    def _input_is_satisfied(self, target: InputHandle) -> bool:
        for edge in self._edges:
            if (
                edge.enabled
                and edge.to_node == target.node_id
                and edge.to_port == target.port
            ):
                return True
        for origin in self._origins:
            if origin.to_node == target.node_id and origin.to_port == target.port:
                return True
        return False

    def _own_card(self, handle: CardHandle) -> CanvasCard:
        if handle.builder_identity is not self._identity:
            raise GraphBuilderError("Cannot use a card from another graph builder")
        for card in self._cards:
            if card.id == handle.card_id:
                return card
        raise GraphBuilderError(f"Card {handle.card_id} is not on this canvas")

    def _next_card_id(self) -> str:
        return _fresh_id(
            "card", len(self._cards) + 1, {card.id for card in self._cards}
        )

    def _card_position(self, position: GraphPoint | None) -> GraphPoint:
        if position is not None:
            return position
        index = len(self._cards)
        return GraphPoint(
            x=float(4 * 360 + (index % 2) * 380), y=float((index // 2) * 320)
        )

    def place(
        self,
        target: InputHandle,
        source: ArtifactRef | ArtifactRefSequence | CardHandle,
        *,
        conversion_path: Sequence[GraphConversion] = (),
        collection_mode: Literal["direct", "map"] = "direct",
    ) -> None:
        """Feed an exact stored value into an input.

        Passing a reference or sequence gives it a source card in the target
        Graph. A single matching card there is reused. Pass a CardHandle to
        choose a specific copy. Settings and Review-managed values stay inline.
        """
        if target.builder_identity is not self._identity:
            raise GraphBuilderError("Cannot place into a handle from another builder")
        card_id: str | None = None
        if isinstance(source, CardHandle):
            card = self._own_card(source)
            stored = _stored_value(card)
            if stored is None:
                raise GraphBuilderError(
                    f"Card {card.id} shows a node output and holds no artifact"
                )
            value: ArtifactValue = stored
            card_id = card.id
        else:
            value = source
        target_node = self._nodes.get(target.node_id)
        if target_node is None:
            raise GraphBuilderError(
                "Cannot place into a node that is not on this canvas"
            )
        target_port = target_node.input(target.port)
        delivered = self._origin_type(
            target, target_port, value, conversion_path, collection_mode
        )
        if not target_port.variadic and self._input_is_satisfied(target):
            raise GraphBuilderError(
                f"Input {target.node_id}.{target.port} is already satisfied"
            )
        input_plug = target_node.new_plug(target_port)
        origin = CanvasOrigin(
            id=_fresh_id(
                "origin",
                len(self._origins) + 1,
                {origin.id for origin in self._origins},
            ),
            to_node=target.node_id,
            to_port=target.port,
            to_plug=None if input_plug is None else input_plug.id,
            value=value,
            source_card_ids=(
                None if card_id is None else (card_id,) * _value_owners(value)
            ),
            collection_mode=collection_mode,
            conversion_path=tuple(conversion_path),
        )
        self._check_feed(origin, input_plug)
        if target_port.artifact_type_variable is not None:
            target_node.bind(target_port.artifact_type_variable, delivered)
        if input_plug is not None:
            target_node.add_plug(input_plug)
        if card_id is None:
            self._placed_origins.add(origin.id)
        self._origins.append(origin)

    def _origin_type(
        self,
        target: InputHandle,
        target_port: PortContract,
        value: ArtifactValue,
        conversion_path: Sequence[GraphConversion],
        collection_mode: Literal["direct", "map"],
    ) -> ArtifactTypeKey:
        value_shape = (
            PortShape.ONE if isinstance(value, ArtifactRef) else PortShape.MANY
        )
        if collection_mode == "map":
            if value_shape is not PortShape.MANY:
                raise GraphBuilderError("A mapped origin needs an artifact sequence")
            _check_map_input(target, target_port)
        elif value_shape not in target_port.accepted_shapes:
            raise GraphBuilderError(
                f"Input {target.node_id}.{target.port} does not accept a "
                f"{value_shape.value!r} artifact value"
            )
        delivered = self._convert(_value_type(value), conversion_path)
        if target_port.artifact_type_variable is None and delivered not in {
            target_port.artifact_type,
            *target_port.also_accepts,
        }:
            raise GraphBuilderError(
                f"Input {target.node_id}.{target.port} does not accept "
                f"{delivered.id}@{delivered.schema_version}"
            )

        return delivered

    def _convert(
        self,
        start: ArtifactTypeKey,
        conversion_path: Sequence[GraphConversion],
    ) -> ArtifactTypeKey:
        current = start
        visited = {current}
        for requested in conversion_path:
            matching = [
                conversion
                for conversion in self._catalog.artifact_conversions
                if conversion.key.id == requested.id
                and conversion.key.version == requested.version
            ]
            if len(matching) != 1:
                raise GraphBuilderError(
                    f"Catalog does not declare conversion {requested.id}@"
                    f"{requested.version}"
                )
            conversion = matching[0]
            if conversion.source != current:
                raise GraphBuilderError(
                    f"Conversion {requested.id}@{requested.version} expects "
                    f"{conversion.source.id}@{conversion.source.schema_version}, "
                    f"not {current.id}@{current.schema_version}"
                )
            if conversion.target in visited:
                raise GraphBuilderError(
                    "Artifact conversion path must not contain a cycle"
                )
            current = conversion.target
            visited.add(current)
        return current

    def add_artifact_card(
        self,
        artifact: ArtifactRef | ArtifactRefSequence,
        *,
        position: GraphPoint | None = None,
        card_id: str | None = None,
        graph_id: str | None = None,
    ) -> CardHandle:
        """Show a stored artifact (or an ordered sequence of them) on the canvas.

        The Workbench's Library drop: the card carries the reference and executes
        nothing. Pass the card to :meth:`place` to feed it into a node input.
        """
        card = CanvasCard(
            id=card_id or self._next_card_id(),
            graph_id=graph_id,
            position=self._card_position(position),
            source=CardSourceArtifact(artifact_ref=artifact),
        )
        self._add_card(card)
        return CardHandle(
            card_id=card.id,
            artifact_ref=artifact,
            builder_identity=self._identity,
        )

    def add_output_card(
        self,
        source: OutputHandle,
        *,
        position: GraphPoint | None = None,
        projection: Sequence[str] = (),
        card_id: str | None = None,
    ) -> CardHandle:
        """Show what a node output produces, the Workbench's output-port drop.

        The card follows the output across Runs, and stands in the Graph its step
        belongs to. ``projection`` previews one nested field of the produced
        artifact instead of the whole value.
        """
        if source.builder_identity is not self._identity:
            raise GraphBuilderError("Cannot link a handle from another graph builder")
        source_node = self._nodes.get(source.node_id)
        if source_node is None:
            raise GraphBuilderError("Cannot link a node that is not on this canvas")
        source_node.output(source.port)
        card = CanvasCard(
            id=card_id or self._next_card_id(),
            graph_id=source_node.node.graph_id,
            position=self._card_position(position),
            mode="artifact",
            source=CardSourceOutput(
                node_id=source.node_id,
                port=source.port,
                projection=(
                    GraphProjection(path=tuple(projection)) if projection else None
                ),
            ),
        )
        self._add_card(card)
        return CardHandle(card_id=card.id, builder_identity=self._identity)

    def _add_card(self, card: CanvasCard) -> None:
        for existing in self._cards:
            if existing.id == card.id:
                raise GraphBuilderError(f"Card id {card.id!r} is already in use")
        self._cards.append(card)

    def bind_cards(
        self,
        source: CardHandle,
        target: CardHandle,
        fields: Mapping[str, str],
        *,
        effects: Sequence[InteractionEffect] = ("highlight", "focus"),
    ) -> str:
        """Link a selection on ``source`` to ``target`` by matching key fields.

        ``fields`` maps a field of the source card's selected rows or features to
        the field of the target card it must equal. ``effects`` decide what the
        target does with the matches; the default is the Workbench's own.
        """
        source_card = self._own_card(source)
        target_card = self._own_card(target)
        if not fields:
            raise GraphBuilderError("A card binding needs at least one field pair")
        try:
            binding = GraphPresentationBinding(
                id=_fresh_id(
                    "card-binding",
                    len(self._card_bindings) + 1,
                    {binding.id for binding in self._card_bindings},
                ),
                source_card_id=source_card.id,
                target_card_id=target_card.id,
                mappings=tuple(
                    GraphPresentationBindingMapping(
                        source_field=source_field, target_field=target_field
                    )
                    for source_field, target_field in fields.items()
                ),
                effects=tuple(effects),
            )
        except ValidationError as exc:
            raise GraphBuilderError(f"Invalid card binding: {exc}") from exc
        self._card_bindings.append(binding)
        return binding.id

    def build(
        self, *, require_complete: bool = True, open_inputs: bool = False
    ) -> CanvasDocument:
        """The canvas document, checked for cycles and, by default, completeness.

        ``require_complete=False`` skips the missing-binding and required-input
        checks, for a Graph that is being edited and is not runnable yet, the state
        a canvas is in between two user gestures.

        ``open_inputs=True`` skips only the required-input check, for a reusable
        Graph whose unconnected inputs are the ports its callers fill.
        """
        _check_map_edges(self._edges)
        if require_complete:
            self._require_complete(open_inputs=open_inputs)

        node_ids = self._node_ids()
        incoming_count = {node_id: 0 for node_id in node_ids}
        outgoing: dict[str, list[str]] = {}
        for edge in self._edges:
            if edge.to_node not in incoming_count or edge.from_node not in node_ids:
                raise GraphBuilderError(
                    f"Edge {edge.id} connects a node that is not on this canvas"
                )
            if not edge.enabled:
                continue
            incoming_count[edge.to_node] += 1
            outgoing.setdefault(edge.from_node, []).append(edge.to_node)
        queue = deque(
            node_id for node_id, count in incoming_count.items() if count == 0
        )
        visited_count = 0
        while queue:
            node_id = queue.popleft()
            visited_count += 1
            for target_node_id in outgoing.get(node_id, []):
                incoming_count[target_node_id] -= 1
                if incoming_count[target_node_id] == 0:
                    queue.append(target_node_id)
        if visited_count != len(node_ids):
            raise GraphBuilderError("The canvas contains a cycle")

        nodes = [
            self._nodes[node_id].node
            if node_id in self._nodes
            else self._opaque_nodes[node_id]
            for node_id in self._node_order
        ]
        try:
            canvas = CanvasDocument(
                graphs=tuple(self._graphs),
                nodes=tuple(nodes),
                edges=tuple(self._edges),
                origins=tuple(self._origins),
                cards=tuple(self._cards),
                bindings=tuple(self._card_bindings),
                notes=self._notes,
                views=self._views,
            )
        except ValidationError as exc:
            raise GraphBuilderError(f"Canvas document is invalid: {exc}") from exc

        return with_source_cards(canvas, self._placed_origins, self._catalog)

    def _require_complete(self, *, open_inputs: bool) -> None:
        for authored in self._nodes.values():
            if isinstance(authored, _CallNode):
                continue
            missing_bindings = sorted(
                _artifact_type_variables(authored.catalog_node)
                - set(authored.node.artifact_type_binding_map())
            )
            if missing_bindings:
                raise GraphBuilderError(
                    f"Node {authored.catalog_node.operator_id}@"
                    f"{authored.catalog_node.operator_version} is missing artifact "
                    "type binding " + ", ".join(missing_bindings)
                )
            if open_inputs:
                continue
            for port in authored.ports.inputs:
                if not port.required or is_config_port_name(port.name):
                    continue
                handle = InputHandle(authored.node.id, port.name, self._identity)
                if not self._input_is_satisfied(handle):
                    raise GraphBuilderError(
                        f"Node {authored.catalog_node.operator_id}@"
                        f"{authored.catalog_node.operator_version} required input "
                        f"{port.name!r} has no connection"
                    )


__all__ = [
    "CardHandle",
    "GraphBuilder",
    "GraphBuilderError",
    "InputHandle",
    "NodeHandle",
    "OutputHandle",
]
