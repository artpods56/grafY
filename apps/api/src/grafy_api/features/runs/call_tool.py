"""Invoke one node with temporary input and configuration overrides."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from uuid import UUID

from grafy_core.domain.graph_documents import GraphNode, GraphOrigin
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    GraphDefinition,
    ProjectDocument,
    UnknownGraphError,
)
from grafy_core.kernel.tool_calls import (
    UnknownToolInstanceError,
    with_arguments,
    without_pointer,
)
from grafy_core.plugins import PluginRegistry, UnknownOperatorError
from pydantic import ValidationError

from grafy_api.features.runs._engine.planning import (
    RunPlanning,
    expand_document,
    reject_broken_connections,
)
from grafy_api.features.runs._engine.runtime import ProjectRuntimes
from grafy_api.features.runs._engine.scheduling import RunScheduling
from grafy_api.features.runs.call_graph import CallGraph
from grafy_api.features.runs.contracts import RunRejectedError, ToolCallResult


@dataclass(frozen=True, slots=True)
class CallTool:
    planning: RunPlanning
    projects: ProjectRuntimes
    scheduling: RunScheduling
    graph: CallGraph
    registry: PluginRegistry | None

    async def run(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        call_path: Sequence[str],
        node_id: str,
        arguments: Sequence[GraphOrigin],
        config_overrides: Mapping[str, object] | None = None,
        outputs: Sequence[str] = (),
    ) -> ToolCallResult:
        """Compute one node with ``arguments`` on its inputs, and record no instance.

        A tool call is a temporary copy of the node's instance reading the
        arguments (ADR 0021). It is fingerprinted, planned and scheduled like any
        computation, so an identical call finds its result in the store and a call
        that is already in flight is joined rather than repeated. It shares the
        Project's concurrency budget with Runs. No Run is recorded and no instance
        pointer moves: the node keeps showing its own result.

        ``config_overrides`` merges onto that copy before fingerprinting. Only
        fields the operator publishes as config inputs are accepted. A call node
        takes arguments (they land on the callee's inputs) and rejects an override.

        ``outputs`` names what to return; empty means every output. One
        computation yields all of a node's outputs, so this only filters them.
        On a call node it also limits which of the callee's steps run.

        Cancelling the awaiting task withdraws the call's demand, as cancelling a
        Run does.
        """
        overrides = {} if config_overrides is None else dict(config_overrides)
        document = await self.planning.documents.head_document(workspace_id, project_id)
        expanded = expand_document(
            document,
            graph_id=graph_id,
            project_id=project_id,
            ports=self.planning.ports,
        )
        path = tuple(call_path)
        key = InstanceKey(
            project_id=str(project_id),
            graph_id=graph_id,
            call_path=path,
            node_id=node_id,
        )
        placed = _document_node(document, graph_id, path, node_id)
        if placed is not None and placed.kind == CALL_NODE_KIND:
            if overrides:
                field_name = next(iter(overrides))
                raise RunRejectedError(
                    "invalid_config_override",
                    f"Config field {field_name!r} cannot be overridden on call node "
                    f"{placed.id!r}.",
                    node_id=placed.id,
                    field=field_name,
                )
            return await self.graph.call_subgraph(
                document=document,
                expanded=expanded,
                workspace_id=workspace_id,
                project_id=project_id,
                callee=document.get_graph(placed.operator_id),
                prefix=(*path, placed.id),
                arguments=arguments,
                outputs=outputs,
            )
        instance = expanded.instances.get(key)
        if instance is not None:
            self._reject_config_overrides(instance.node, overrides)
        try:
            called = with_arguments(
                expanded, key, arguments, config_overrides=overrides
            )
        except UnknownToolInstanceError as exc:
            raise RunRejectedError("unknown_target", str(exc), node_id=node_id) from exc
        except ValidationError as exc:
            raise RunRejectedError(
                "invalid_config_override",
                str(exc),
                node_id=node_id,
                field=_validation_field(exc),
            ) from exc
        facts = await self.planning.facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        fingerprints = compute_fingerprints(called, facts)
        fingerprint = fingerprints[key]
        called_node = called.instances[key].node
        if (
            called_node.operator_id,
            called_node.operator_version,
        ) in self.planning.service_operators:
            raise RunRejectedError(
                "nothing_to_compute",
                f"node {node_id!r} is a service node; there is nothing to compute",
                node_id=node_id,
            )
        self._reject_unknown_outputs(called_node, outputs)
        reject_broken_connections(called, [key])
        runtime = self.projects.for_project(workspace_id, project_id)
        plan = without_pointer(
            await plan_run(
                graph=called,
                fingerprints=fingerprints,
                targets=[key],
                store=runtime.store,
                service_operators=self.planning.service_operators,
            ),
            fingerprint,
        )
        stored = await self.scheduling.await_stored(
            runtime=runtime,
            plan=plan,
            fingerprint=fingerprint,
            key=key,
        )
        returned = stored.outputs
        if outputs:
            returned = {
                name: value for name, value in returned.items() if name in outputs
            }
        return ToolCallResult(fingerprint=fingerprint, outputs=returned)

    def _reject_unknown_outputs(self, node: GraphNode, outputs: Sequence[str]) -> None:
        """Refuse a requested output the node does not have, before computing."""
        if not outputs or self.planning.ports is None:
            return
        resolved = self.planning.ports.ports_of(node)
        if resolved is None:
            return
        known = {port.name for port in resolved.outputs}
        for name in outputs:
            if name not in known:
                raise RunRejectedError(
                    "unknown_target",
                    f"node {node.id!r} has no output {name!r}",
                    node_id=node.id,
                )

    def _reject_config_overrides(
        self,
        node: GraphNode,
        overrides: Mapping[str, object],
    ) -> None:
        """Refuse an override the operator does not publish as a config input.

        The allowlist is ``config_input_ports``: secret dependencies, HTTP egress
        origins, port shape fields, hidden and auto-id settings, and non-scalars
        are already absent from it. An empty mapping checks nothing.
        """
        if not overrides:
            return
        if self.registry is None:
            raise RunRejectedError(
                "invalid_config_override",
                "config overrides cannot be checked without a node registry",
                node_id=node.id,
            )
        try:
            registration = self.registry.node_registration(
                node.operator_id, node.operator_version
            )
        except UnknownOperatorError as exc:
            raise RunRejectedError(
                "invalid_config_override",
                str(exc),
                node_id=node.id,
            ) from exc
        allowed = {port.config_field for port in registration.config_input_ports}
        for field_name in overrides:
            if field_name not in allowed:
                raise RunRejectedError(
                    "invalid_config_override",
                    f"Config field {field_name!r} cannot be overridden on node "
                    f"{node.id!r}.",
                    node_id=node.id,
                    field=field_name,
                )
        merged = {**node.config_dict(), **dict(overrides)}
        try:
            registration.node_class.config_contract.model.model_validate(merged)
        except ValidationError as exc:
            raise RunRejectedError(
                "invalid_config_override",
                str(exc),
                node_id=node.id,
                field=_validation_field(exc),
            ) from exc


def _document_node(
    document: ProjectDocument,
    graph_id: str,
    call_path: tuple[str, ...],
    node_id: str,
) -> GraphNode | None:
    """The node ``call_path`` reaches, or ``None`` when the walk leaves the document."""
    try:
        graph = document.get_graph(graph_id)
    except UnknownGraphError:
        return None
    for segment in call_path:
        placed = _node_by_id(graph, segment)
        if placed is None or placed.kind != CALL_NODE_KIND:
            return None
        try:
            graph = document.get_graph(placed.operator_id)
        except UnknownGraphError:
            return None
    return _node_by_id(graph, node_id)


def _node_by_id(graph: GraphDefinition, node_id: str) -> GraphNode | None:
    for node in graph.document.nodes:
        if node.id == node_id:
            return node
    return None


def _validation_field(exc: ValidationError) -> str | None:
    errors = exc.errors()
    if not errors:
        return None
    location = errors[0].get("loc", ())
    if location and isinstance(location[0], str):
        return location[0]
    return None
