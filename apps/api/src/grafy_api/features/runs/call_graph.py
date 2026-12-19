"""Invoke the public interface of a direct or placed Graph."""

import json
from collections.abc import Sequence
from dataclasses import dataclass, replace
from hashlib import sha256
from uuid import UUID

from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import GraphNode, GraphOrigin
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.project import (
    GRAPH_BOUNDARY_PORT,
    GRAPH_INPUT_OPERATOR_ID,
    GRAPH_OUTPUT_OPERATOR_ID,
    GraphDefinition,
    ProjectDocument,
)
from grafy_core.kernel.scheduler import RunPlan
from grafy_core.kernel.tool_calls import UnknownToolInstanceError, with_arguments

from grafy_api.features.runs._engine.planning import (
    RunPlanning,
    describe_key,
    expand_document,
)
from grafy_api.features.runs._engine.runtime import ProjectRuntimes
from grafy_api.features.runs._engine.scheduling import RunScheduling
from grafy_api.features.runs.contracts import (
    RunRejectedError,
    ToolCallFailedError,
    ToolCallResult,
)


@dataclass(frozen=True, slots=True)
class CallGraph:
    planning: RunPlanning
    projects: ProjectRuntimes
    scheduling: RunScheduling

    async def run(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        arguments: Sequence[GraphOrigin],
    ) -> ToolCallResult:
        """Invoke the Graph's public interface at the root of its own expansion."""
        document = await self.planning.documents.head_document(workspace_id, project_id)
        expanded = expand_document(document, graph_id=graph_id, project_id=project_id)
        return await self.call_subgraph(
            document=document,
            expanded=expanded,
            workspace_id=workspace_id,
            project_id=project_id,
            callee=document.get_graph(graph_id),
            prefix=(),
            arguments=arguments,
        )

    async def call_subgraph(
        self,
        *,
        document: ProjectDocument,
        expanded: ExpandedGraph,
        workspace_id: UUID,
        project_id: UUID,
        callee: GraphDefinition,
        prefix: tuple[str, ...],
        arguments: Sequence[GraphOrigin],
    ) -> ToolCallResult:
        """Invoke a direct or placed Graph without moving any callee pointers."""
        called, outputs, hidden = _bind_call_arguments(
            callee, expanded, prefix=prefix, arguments=arguments
        )
        facts = await self.planning.facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        fingerprints = compute_fingerprints(called, facts)
        runtime = self.projects.for_project(workspace_id, project_id)
        plan = _conceal_call(
            await plan_run(
                graph=called,
                fingerprints=fingerprints,
                targets=[key for _, key in outputs],
                store=runtime.store,
                service_operators=self.planning.service_operators,
            ),
            hidden,
        )
        produced: dict[str, ArtifactOutputValue] = {}
        primary_key = outputs[0][1]
        primary = fingerprints[primary_key]
        await self.scheduling.await_stored(
            runtime=runtime,
            plan=plan,
            fingerprint=primary,
            key=primary_key,
        )
        for public_name, key in outputs:
            stored = await runtime.store.get_result(fingerprints[key])
            if stored is None:
                raise ToolCallFailedError(
                    f"{describe_key(key)} stored no result for this call"
                )
            value = stored.outputs.get(GRAPH_BOUNDARY_PORT)
            if value is not None:
                produced[public_name or key.node_id] = value
        by_output = {name: fingerprints[key] for name, key in outputs}
        return ToolCallResult(
            fingerprint=_graph_call_fingerprint(by_output),
            outputs=produced,
            output_fingerprints=by_output,
        )


def _boundary_public_name(node: GraphNode) -> str:
    public_name = node.config.get("public_name")
    return public_name if isinstance(public_name, str) else ""


def _graph_call_fingerprint(outputs: dict[str, str]) -> str:
    if len(outputs) == 1:
        return next(iter(outputs.values()))
    pairs = json.dumps(sorted(outputs.items()), separators=(",", ":"))
    return sha256(pairs.encode("utf-8")).hexdigest()


def _bind_call_arguments(
    callee: GraphDefinition,
    expanded: ExpandedGraph,
    *,
    prefix: tuple[str, ...],
    arguments: Sequence[GraphOrigin],
) -> tuple[
    ExpandedGraph,
    tuple[tuple[str, InstanceKey], ...],
    frozenset[InstanceKey],
]:
    """Point ``arguments`` at the callee's input boundaries.

    Each argument's ``to_port`` is the public input name. The boundary reads a
    single ``value`` port, so a plug on the argument is dropped. Returned outputs
    are ``(public_name, key)`` in document order.
    """
    call_node_id = prefix[-1] if prefix else None
    inputs: dict[str, InstanceKey] = {}
    outputs: list[tuple[str, InstanceKey]] = []
    for node in callee.document.nodes:
        key = InstanceKey(expanded.project_id, callee.id, prefix, node.id)
        if node.operator_id == GRAPH_INPUT_OPERATOR_ID:
            inputs[_boundary_public_name(node)] = key
        elif node.operator_id == GRAPH_OUTPUT_OPERATOR_ID:
            outputs.append((_boundary_public_name(node), key))
    if not outputs:
        raise RunRejectedError(
            "nothing_to_compute",
            f"Graph {callee.id!r} publishes no output",
            node_id=call_node_id,
        )
    grouped: dict[InstanceKey, list[GraphOrigin]] = {}
    for argument in arguments:
        boundary = inputs.get(argument.to_port)
        if boundary is None:
            raise RunRejectedError(
                "unknown_target",
                f"Graph {callee.id!r} has no input {argument.to_port!r}",
                node_id=call_node_id,
            )
        grouped.setdefault(boundary, []).append(
            argument.model_copy(
                update={
                    "to_node": boundary.node_id,
                    "to_port": GRAPH_BOUNDARY_PORT,
                    "to_plug": None,
                }
            )
        )
    called = expanded
    for key, origins in grouped.items():
        try:
            called = with_arguments(called, key, origins)
        except UnknownToolInstanceError as exc:
            raise RunRejectedError(
                "unknown_target", str(exc), node_id=call_node_id
            ) from exc
    for port in callee.interface.inputs:
        instance = called.instances[inputs[port.name]]
        if port.required and not instance.connections and not instance.origins:
            raise RunRejectedError(
                "missing_input",
                f"Graph {callee.id!r} requires input {port.name!r}",
                node_id=instance.key.node_id,
                field=port.name,
            )
    hidden = frozenset(
        key for key in called.instances if key.call_path[: len(prefix)] == prefix
    )
    return called, tuple(outputs), hidden


def _conceal_call(plan: RunPlan, hidden: frozenset[InstanceKey]) -> RunPlan:
    """Drop instance recording on every computation a callee instance shares.

    Clearing the whole computation, not only the callee's own keys, keeps a
    sibling call site that shares the fingerprint from moving its pointer. A
    tool call is not a Run.
    """
    if not hidden:
        return plan
    shared = {
        fingerprint
        for fingerprint, computation in plan.computations.items()
        if any(key in hidden for key in computation.instances)
    }
    computations = dict(plan.computations)
    for fingerprint in shared:
        computations[fingerprint] = replace(computations[fingerprint], instances=())
    return RunPlan(targets=plan.targets, computations=computations)
