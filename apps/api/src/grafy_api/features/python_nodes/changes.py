"""Plan the same port changes for preview and the atomic collaboration batch."""

from dataclasses import dataclass, replace
from typing import Literal

from grafy_core.code.python_ast import PythonDiagnostic
from grafy_core.domain.collaboration import (
    CanvasCardPatch,
    ProjectCommand,
    SetNodeInputPlugsCommand,
    UpdateCardCommand,
    UpdateEdgeCommand,
    UpdateOriginCommand,
    UpsertViewCommand,
)
from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasOrigin,
    CardSourceOutput,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceLiveTool,
    GraphPresentationViewPaneSourceOutput,
)
from grafy_core.kernel.interface import (
    PORT_NAME_MAX_LENGTH,
    InterfacePort,
    PortContract,
    PortResolver,
    graph_interface,
    graph_interfaces,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes import DynamicPortDeclaration, DynamicPortManifest

from grafy_api.features.python_nodes.contracts import (
    PythonPortDiff,
    PythonPortImpact,
    PythonPortRenames,
)


class _RenameError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.diagnostic = PythonDiagnostic(code, message)


@dataclass(frozen=True)
class _Changes:
    direction: Literal["input", "output"]
    old: dict[str, DynamicPortDeclaration | PortContract]
    new: dict[str, DynamicPortDeclaration | PortContract]
    renames: dict[str, str]

    def validate(self) -> tuple[PythonDiagnostic, ...]:
        if (
            len(set(self.renames.values())) != len(self.renames)
            or not self.renames.keys() <= self.old.keys() - self.new.keys()
            or not set(self.renames.values()) <= self.new.keys() - self.old.keys()
        ):
            return (
                PythonDiagnostic(
                    "invalid_renames",
                    f"Each removed {self.direction} must map to a distinct newly added {self.direction}.",
                ),
            )
        for old_name, new_name in self.renames.items():
            old, new = self.old[old_name], self.new[new_name]
            if old.artifact_type != new.artifact_type or old.shape != new.shape:
                return (
                    PythonDiagnostic(
                        "incompatible_rename",
                        f"Cannot change the type or shape of {self.direction} {old_name!r} while renaming it.",
                    ),
                )
        return ()

    def added(self) -> tuple[str, ...]:
        return tuple(
            name
            for name in self.new
            if name not in self.old and name not in self.renames.values()
        )

    def removed(self) -> tuple[str, ...]:
        return tuple(
            name
            for name in self.old
            if name not in self.new and name not in self.renames
        )

    def visit(
        self,
        impacts: list[PythonPortImpact],
        identifier: str,
        port: str,
        pane_id: str | None = None,
    ) -> str:
        if port in self.renames.values():
            raise _RenameError(
                "rename_collision",
                f"{identifier!r} already references the proposed {self.direction} {port!r}.",
            )
        replacement = self.renames.get(port, port)
        old = self.old.get(port)
        new = self.new.get(replacement)
        if old is None:
            return port
        broken = (
            new is None
            or old.artifact_type != new.artifact_type
            or old.shape != new.shape
        )
        if broken and replacement != port:
            raise _RenameError(
                "incompatible_rename",
                f"Cannot change the type or shape of referenced {self.direction} {port!r} while renaming it.",
            )
        if broken or replacement != port:
            impacts.append(
                PythonPortImpact(
                    id=identifier,
                    direction=self.direction,
                    port=port,
                    new_port=replacement if new else None,
                    action="broken" if broken else "rewritten",
                    pane_id=pane_id,
                )
            )
        return replacement


def _derived_changes(
    node_id: str,
    changes: _Changes,
    before: tuple[InterfacePort, ...],
    after: tuple[InterfacePort, ...],
) -> _Changes:
    # Public names may become qualified or lose a qualifier on sibling ports.
    # The full source distinguishes two calls to the same inner step.
    names = {port.source: port.name for port in after}
    renames: dict[str, str] = {}
    for port in before:
        source = port.source
        if source.node_id == node_id and source.port in changes.renames:
            source = replace(source, port=changes.renames[source.port])
        name = names.get(source)
        if not changes.renames:
            continue
        if name is None or len(name) > PORT_NAME_MAX_LENGTH:
            raise _RenameError(
                "incompatible_rename",
                f"The Graph would lose exposed {changes.direction} {port.name!r}. "
                f"Qualified port names must fit within {PORT_NAME_MAX_LENGTH} characters.",
            )
        if name != port.name:
            renames[port.name] = name
    return _Changes(
        changes.direction,
        {p.name: p.contract for p in before},
        {p.name: p.contract for p in after},
        renames,
    )


def plan_changes(
    document: CanvasDocument,
    node_id: str,
    previous: DynamicPortManifest,
    current: DynamicPortManifest,
    renames: PythonPortRenames,
    resolver: PortResolver,
) -> tuple[PythonPortDiff, tuple[ProjectCommand, ...], tuple[PythonDiagnostic, ...]]:
    inputs = _Changes(
        "input",
        {p.name: p for p in previous.inputs},
        {p.name: p for p in current.inputs},
        renames.inputs,
    )
    outputs = _Changes(
        "output",
        {p.name: p for p in previous.outputs},
        {p.name: p for p in current.outputs},
        renames.outputs,
    )
    errors = inputs.validate() + outputs.validate()
    if errors:
        return PythonPortDiff(), (), errors
    diff = PythonPortDiff(
        added_inputs=inputs.added(),
        removed_inputs=inputs.removed(),
        renamed_inputs=inputs.renames,
        added_outputs=outputs.added(),
        removed_outputs=outputs.removed(),
        renamed_outputs=outputs.renames,
    )
    try:
        node_inputs, node_outputs, graph_outputs = _follow_calls(
            document, node_id, inputs, outputs, current, resolver
        )
        commands = _wiring(document, node_inputs, node_outputs, diff)
        commands.extend(_presentation(document, node_outputs, graph_outputs, diff))
    except _RenameError as exc:
        return diff, (), (exc.diagnostic,)
    return diff, tuple(commands), ()


def _follow_calls(
    document: CanvasDocument,
    node_id: str,
    inputs: _Changes,
    outputs: _Changes,
    current: DynamicPortManifest,
    resolver: PortResolver,
) -> tuple[dict[str, _Changes], dict[str, _Changes], dict[str, _Changes]]:
    node_inputs = {node_id: inputs}
    node_outputs = {node_id: outputs}
    graph_outputs: dict[str, _Changes] = {}
    node = document.get_node(node_id)
    if node.graph_id is None or (
        inputs.old == inputs.new and outputs.old == outputs.new
    ):
        return node_inputs, node_outputs, graph_outputs

    config = {**node.config_dict(), "ports": current.model_dump(mode="json")}
    proposed = document.replace_node(node.model_copy(update={"config": config}))
    interfaces = graph_interfaces(
        document, (graph.id for graph in document.graphs), resolver
    )
    affected = {node.graph_id}
    # A parent sees its callees after their internal feeds have followed the
    # rename. Otherwise a consumed port could appear open in the parent.
    for graph_id, before in interfaces.items():
        if graph_id not in affected:
            continue
        draft = proposed
        if inputs.renames or outputs.renames:
            draft = _proposed_wiring(proposed, node_inputs, node_outputs)
        after = graph_interface(draft, graph_id, resolver)
        incoming = _derived_changes(node_id, inputs, before.inputs, after.inputs)
        outgoing = _derived_changes(node_id, outputs, before.outputs, after.outputs)
        graph_outputs[graph_id] = outgoing
        for call in document.callers_of(graph_id):
            node_inputs[call.id] = incoming
            node_outputs[call.id] = outgoing
            if call.graph_id is not None:
                affected.add(call.graph_id)
    return node_inputs, node_outputs, graph_outputs


def _proposed_wiring(
    document: CanvasDocument,
    node_inputs: dict[str, _Changes],
    node_outputs: dict[str, _Changes],
) -> CanvasDocument:
    wiring = _wiring(document, node_inputs, node_outputs, PythonPortDiff())
    edges = {c.edge.id: c.edge for c in wiring if isinstance(c, UpdateEdgeCommand)}
    origins = {
        c.origin.id: c.origin for c in wiring if isinstance(c, UpdateOriginCommand)
    }
    plugs = {
        c.node_id: c.input_plugs
        for c in wiring
        if isinstance(c, SetNodeInputPlugsCommand)
    }
    return document.model_copy(
        update={
            "nodes": tuple(
                n.model_copy(update={"input_plugs": plugs[n.id]})
                if n.id in plugs
                else n
                for n in document.nodes
            ),
            "edges": tuple(edges.get(e.id, e) for e in document.edges),
            "origins": tuple(origins.get(o.id, o) for o in document.origins),
        }
    )


def _detach_plug[T: CanvasEdge | CanvasOrigin](feed: T, port: str) -> T:
    # Each command must leave a valid document. Keep the same input slot (plug
    # id) until the plug and its feeds agree on the new port name.
    if feed.to_plug is None or port == feed.to_port:
        return feed
    return feed.model_copy(update={"to_plug": None, "to_port": feed.to_plug})


def _wiring(
    document: CanvasDocument,
    node_inputs: dict[str, _Changes],
    node_outputs: dict[str, _Changes],
    diff: PythonPortDiff,
) -> list[ProjectCommand]:
    detach: list[ProjectCommand] = []
    commands: list[ProjectCommand] = []
    for node in document.nodes:
        inputs = node_inputs.get(node.id)
        if node.kind != "call" or not inputs or not inputs.renames:
            continue
        plugs = tuple(
            plug.model_copy(update={"port": inputs.renames[plug.port]})
            if plug.port in inputs.renames
            else plug
            for plug in node.input_plugs
        )
        if plugs != node.input_plugs:
            commands.append(
                SetNodeInputPlugsCommand(
                    node_id=node.id,
                    input_plugs=plugs,
                    expected_plug_ids=tuple(plug.id for plug in node.input_plugs),
                )
            )
    for edge in document.edges:
        start, end = edge.from_port, edge.to_port
        if outputs := node_outputs.get(edge.from_node):
            start = outputs.visit(diff.affected_edges, edge.id, start)
        if inputs := node_inputs.get(edge.to_node):
            end = inputs.visit(diff.affected_edges, edge.id, end)
        if start != edge.from_port or end != edge.to_port:
            expected_edge = _detach_plug(edge, end)
            if expected_edge is not edge:
                detach.append(UpdateEdgeCommand(edge=expected_edge, expected_edge=edge))
            commands.append(
                UpdateEdgeCommand(
                    edge=edge.model_copy(update={"from_port": start, "to_port": end}),
                    expected_edge=expected_edge,
                )
            )
    for origin in document.origins:
        if inputs := node_inputs.get(origin.to_node):
            port = inputs.visit(diff.affected_origins, origin.id, origin.to_port)
            if port != origin.to_port:
                expected_origin = _detach_plug(origin, port)
                if expected_origin is not origin:
                    detach.append(
                        UpdateOriginCommand(
                            origin=expected_origin, expected_origin=origin
                        )
                    )
                commands.append(
                    UpdateOriginCommand(
                        origin=origin.model_copy(update={"to_port": port}),
                        expected_origin=expected_origin,
                    )
                )
    return detach + commands


def _presentation(
    document: CanvasDocument,
    node_outputs: dict[str, _Changes],
    graph_outputs: dict[str, _Changes],
    diff: PythonPortDiff,
) -> list[ProjectCommand]:
    commands: list[ProjectCommand] = []
    for card in document.cards:
        source = card.source
        if isinstance(source, CardSourceOutput) and (
            outputs := node_outputs.get(source.node_id)
        ):
            port = outputs.visit(diff.affected_cards, card.id, source.port)
            if port != source.port:
                commands.append(
                    UpdateCardCommand(
                        card_id=card.id,
                        patch=CanvasCardPatch(
                            source=source.model_copy(update={"port": port})
                        ),
                        expected=CanvasCardPatch(source=source),
                    )
                )
    for view in document.views:
        panes: list[GraphPresentationViewPane] = []
        for pane in view.panes:
            ref = pane.source
            if isinstance(ref, GraphPresentationViewPaneSourceOutput) and (
                outputs := node_outputs.get(ref.node_id)
            ):
                port = outputs.visit(diff.affected_views, view.id, ref.port, pane.id)
                ref = ref.model_copy(update={"port": port})
            elif (
                isinstance(ref, GraphPresentationViewPaneSourceLiveTool)
                and ref.output_port
            ):
                outputs = (
                    node_outputs.get(ref.node_id)
                    if ref.node_id is not None
                    else graph_outputs.get(ref.graph_id or "")
                )
                if outputs:
                    port = outputs.visit(
                        diff.affected_views, view.id, ref.output_port, pane.id
                    )
                    ref = ref.model_copy(update={"output_port": port})
            panes.append(pane.model_copy(update={"source": ref}))
        coordinator = view.coordinator_port
        if coordinator and (
            outputs := node_outputs.get(view.coordinator_node_id or "")
        ):
            coordinator = outputs.visit(diff.affected_views, view.id, coordinator)
        if tuple(panes) != view.panes or coordinator != view.coordinator_port:
            commands.append(
                UpsertViewCommand(
                    view=view.model_copy(
                        update={"panes": tuple(panes), "coordinator_port": coordinator}
                    ),
                    expected_view=view,
                )
            )
    return commands
