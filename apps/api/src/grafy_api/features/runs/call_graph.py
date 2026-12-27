"""Invoke the exposed ports of a direct or placed Graph."""

import json
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from hashlib import sha256
from uuid import UUID

from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import CanvasOrigin
from grafy_core.kernel.expansion import LIVE_CALL_ID, source_key, upstream_closure
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.interface import GraphInterface, InterfacePort, graph_interface
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.scheduler import RunPlan
from grafy_core.kernel.tool_calls import with_port_arguments

from grafy_api.features.runs.facts import pin_service_revisions
from grafy_api.features.runs._engine.planning import (
    RunPlanning,
    describe_key,
    expand_live_call,
    reject_broken_connections,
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
        arguments: Sequence[CanvasOrigin],
        outputs: Sequence[str] = (),
    ) -> ToolCallResult:
        """Run a Graph as a call would, without a call node on the canvas.

        Its steps sit under ``LIVE_CALL_ID``, a path no canvas holds, so what the
        same steps show where they stand is never touched.
        """
        if self.planning.ports is None:
            raise _no_registry(None)
        document = await self.planning.documents.head_document(workspace_id, project_id)
        expanded = expand_live_call(
            document, graph_id, project_id=project_id, ports=self.planning.ports
        )
        return await self.call_subgraph(
            document=document,
            expanded=expanded,
            workspace_id=workspace_id,
            project_id=project_id,
            callee_id=graph_id,
            prefix=(LIVE_CALL_ID,),
            arguments=arguments,
            outputs=outputs,
        )

    async def call_subgraph(
        self,
        *,
        document: CanvasDocument,
        expanded: ExpandedGraph,
        workspace_id: UUID,
        project_id: UUID,
        callee_id: str,
        prefix: tuple[str, ...],
        arguments: Sequence[CanvasOrigin],
        outputs: Sequence[str] = (),
    ) -> ToolCallResult:
        """Invoke the Graph placed at ``prefix`` without moving any callee pointers.

        ``outputs`` names the exposed artifact outputs to compute; empty means all
        of them. Only the steps those depend on run.
        """
        call_node_id = _call_node_id(prefix)
        if self.planning.ports is None:
            raise _no_registry(call_node_id)
        face = graph_interface(document, callee_id, self.planning.ports)
        selected = _selected_outputs(
            face, outputs, graph_id=callee_id, call_node_id=call_node_id
        )
        called = _bind_call_arguments(
            face,
            expanded,
            graph_id=callee_id,
            prefix=prefix,
            arguments=arguments,
        )
        targets = {
            port.name: source_key(
                port.source, project_id=called.project_id, call_path=prefix
            )
            for port in selected
        }
        reject_broken_connections(called, targets.values())
        _require_fed_inputs(
            face, called, graph_id=callee_id, prefix=prefix, targets=targets.values()
        )
        hidden = frozenset(
            key for key in called.instances if key.call_path[: len(prefix)] == prefix
        )
        facts = await self.planning.facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        called = pin_service_revisions(called, facts)
        fingerprints = compute_fingerprints(called, facts)
        runtime = self.projects.for_project(workspace_id, project_id)
        plan = _conceal_call(
            await plan_run(
                graph=called,
                fingerprints=fingerprints,
                targets=list(targets.values()),
                store=runtime.store,
                service_operators=self.planning.service_operators,
            ),
            hidden,
        )
        produced: dict[str, ArtifactOutputValue] = {}
        primary_key = targets[selected[0].name]
        await self.scheduling.await_stored(
            runtime=runtime,
            plan=plan,
            fingerprint=fingerprints[primary_key],
            key=primary_key,
        )
        for port in selected:
            key = targets[port.name]
            stored = await runtime.store.get_result(fingerprints[key])
            if stored is None:
                raise ToolCallFailedError(
                    f"{describe_key(key)} stored no result for this call"
                )
            value = stored.outputs.get(port.source.port)
            if value is not None:
                produced[port.name] = value
        by_output = {name: fingerprints[key] for name, key in targets.items()}
        return ToolCallResult(
            fingerprint=_graph_call_fingerprint(by_output),
            outputs=produced,
            output_fingerprints=by_output,
        )


def _no_registry(call_node_id: str | None) -> RunRejectedError:
    return RunRejectedError(
        "invalid_document",
        "a Graph call cannot be resolved without a node registry",
        node_id=call_node_id,
    )


def _call_node_id(prefix: tuple[str, ...]) -> str | None:
    """The call node a client can point at. A live call has none on the canvas."""
    return None if prefix == (LIVE_CALL_ID,) else prefix[-1]


def _graph_call_fingerprint(outputs: dict[str, str]) -> str:
    if len(outputs) == 1:
        return next(iter(outputs.values()))
    pairs = json.dumps(sorted(outputs.items()), separators=(",", ":"))
    return sha256(pairs.encode("utf-8")).hexdigest()


def _selected_outputs(
    face: GraphInterface,
    requested: Sequence[str],
    *,
    graph_id: str,
    call_node_id: str | None,
) -> tuple[InterfacePort, ...]:
    """The exposed artifact outputs a call computes, in interface order."""
    artifacts = tuple(port for port in face.outputs if port.contract.kind == "artifact")
    if not artifacts:
        raise RunRejectedError(
            "nothing_to_compute",
            f"Graph {graph_id!r} exposes no artifact output",
            node_id=call_node_id,
        )
    if not requested:
        return artifacts
    for name in requested:
        port = face.output(name)
        if port is None:
            raise RunRejectedError(
                "unknown_target",
                f"Graph {graph_id!r} has no output {name!r}",
                node_id=call_node_id,
            )
        if port.contract.kind != "artifact":
            raise RunRejectedError(
                "nothing_to_compute",
                f"Graph {graph_id!r} output {name!r} is a service; there is "
                "nothing to compute",
                node_id=call_node_id,
            )
    return tuple(port for port in artifacts if port.name in requested)


def _bind_call_arguments(
    face: GraphInterface,
    expanded: ExpandedGraph,
    *,
    graph_id: str,
    prefix: tuple[str, ...],
    arguments: Sequence[CanvasOrigin],
) -> ExpandedGraph:
    """Put each argument on the inner port its exposed name stands for.

    An argument replaces everything that fed that port. A list port takes its
    arguments as items in request order; a plug named on one is ignored.
    """
    call_node_id = _call_node_id(prefix)
    grouped: dict[str, list[CanvasOrigin]] = {}
    for argument in arguments:
        grouped.setdefault(argument.to_port, []).append(argument)
    bound: list[tuple[InterfacePort, list[CanvasOrigin]]] = []
    for name, origins in grouped.items():
        port = face.input(name)
        if port is None:
            raise RunRejectedError(
                "unknown_target",
                f"Graph {graph_id!r} has no input {name!r}",
                node_id=call_node_id,
            )
        if port.contract.kind == "service":
            raise RunRejectedError(
                "invalid_argument",
                f"Graph {graph_id!r} input {name!r} takes an engine, not an artifact",
                node_id=call_node_id,
                field=name,
            )
        bound.append((port, origins))
    called = expanded
    for port, origins in bound:
        called = with_port_arguments(
            called,
            source_key(port.source, project_id=called.project_id, call_path=prefix),
            port.source.port,
            origins,
            instance_plugs=port.contract.instance_plugs,
        )
    return called


def _require_fed_inputs(
    face: GraphInterface,
    called: ExpandedGraph,
    *,
    graph_id: str,
    prefix: tuple[str, ...],
    targets: Iterable[InstanceKey],
) -> None:
    """Refuse a call that leaves a required input of a needed step unfed.

    A step the requested outputs do not depend on never runs, so what it lacks
    does not matter.
    """
    needed = upstream_closure(called, targets)
    for port in face.inputs:
        if not port.contract.required:
            continue
        key = source_key(port.source, project_id=called.project_id, call_path=prefix)
        if key not in needed:
            continue
        instance = called.instances[key]
        fed = any(
            connection.edge.to_port == port.source.port
            for connection in instance.connections
        ) or any(origin.to_port == port.source.port for origin in instance.origins)
        if fed:
            continue
        raise RunRejectedError(
            "missing_engine" if port.contract.kind == "service" else "missing_input",
            f"Graph {graph_id!r} requires input {port.name!r}",
            node_id=key.node_id,
            field=port.name,
        )


def _conceal_call(plan: RunPlan, hidden: frozenset[InstanceKey]) -> RunPlan:
    """Drop instance recording on every computation a callee instance shares.

    Clearing the whole computation, not only the callee's own keys, keeps a
    sibling call site that shares the fingerprint from moving its pointer. A
    tool call is not a Run.
    """
    shared = {
        fingerprint
        for fingerprint, computation in plan.computations.items()
        if any(key in hidden for key in computation.instances)
    }
    computations = dict(plan.computations)
    for fingerprint in shared:
        computations[fingerprint] = replace(computations[fingerprint], instances=())
    return RunPlan(targets=plan.targets, computations=computations)
