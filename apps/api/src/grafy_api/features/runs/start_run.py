"""Plan a demand for fresh targets and hand it to the Project scheduler."""

from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass
from uuid import UUID

from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.domain.runs import Run, RunTarget
from grafy_core.kernel.fingerprints import (
    compute_fingerprints,
    map_item_base_fingerprints,
)
from grafy_core.kernel.instances import ExpandedGraph, ExpandedInstance, InstanceKey
from grafy_core.kernel.interface import PortResolver, ResolvedPorts
from grafy_core.kernel.planning import (
    CanvasRunTargets,
    canvas_run_targets,
    plan_run,
)
from grafy_core.kernel.project import CanvasDocument, UnknownGraphError
from grafy_core.kernel.results import SuccessContext
from grafy_core.ports.runs import RunUnitOfWorkPort

from grafy_api.features.runs.facts import pin_service_revisions
from grafy_api.features.runs._engine.planning import (
    RunPlanning,
    document_rejection,
    expand_targets,
    reject_broken_connections,
)
from grafy_api.features.runs._engine.public_config import step_settings
from grafy_api.features.runs._engine.runtime import ProjectRuntimes
from grafy_api.features.runs._engine.watchers import RunWatchers
from grafy_api.features.runs.contracts import RunRejectedError, StartedRun
from grafy_api.features.runs.source_names import snapshot_source_names


class _NoPorts(PortResolver):
    """Stands in where there is no node registry: no operator is known."""

    def ports_of(self, node: CanvasNode) -> ResolvedPorts | None:
        del node
        return None


@dataclass(frozen=True, slots=True)
class StartRun:
    planning: RunPlanning
    projects: ProjectRuntimes
    watchers: RunWatchers
    uow_factory: Callable[[], RunUnitOfWorkPort]

    async def run(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        scope_graph_id: str | None,
        targets: Sequence[RunTarget],
        started_by_user_id: UUID | None,
    ) -> StartedRun:
        """Record a demand for ``targets`` to become fresh, and start satisfying it.

        Without targets the Run asks for every step of ``scope_graph_id``, or of the
        whole canvas when that is ``None`` too.

        The Run is planned against the document as it is at this moment: a later
        edit does not change what this Run asked for, and its computations store
        what they produce under the fingerprints they started with.
        """
        document = await self.planning.documents.head_document(workspace_id, project_id)
        asked = self._asked(document, project_id, scope_graph_id, targets)
        expanded = expand_targets(
            document, asked.targets, project_id=project_id, ports=self.planning.ports
        )
        facts = await self.planning.facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        expanded = pin_service_revisions(expanded, facts)
        fingerprints = compute_fingerprints(expanded, facts)
        # Only here are the facts at hand: a mapped step's items are remembered
        # under a base derived from the same facts as its fingerprint.
        map_bases = map_item_base_fingerprints(expanded, fingerprints, facts)
        service_operators = self.planning.service_operators
        if targets:
            keys = _named_steps(
                expanded, asked.targets, service_operators=service_operators
            )
            reject_broken_connections(expanded, keys)
        else:
            keys = _asked_steps(
                expanded, asked.targets, service_operators=service_operators
            )
            # A call that exposes nothing is asked for too, though it adds no key.
            calls = [key for key in asked.targets if key in expanded.calls]
            reject_broken_connections(expanded, [*keys, *calls])
        runtime = self.projects.for_project(workspace_id, project_id)
        plan = await plan_run(
            graph=expanded,
            fingerprints=fingerprints,
            targets=keys,
            store=runtime.store,
            service_operators=service_operators,
            actor_user_id=started_by_user_id,
            map_base_fingerprints=map_bases,
        )
        run = Run(
            workspace_id=workspace_id,
            project_id=project_id,
            scope_graph_id=scope_graph_id,
            targets=tuple(targets),
            started_by_user_id=started_by_user_id,
            source_names=await snapshot_source_names(
                self.uow_factory, workspace_id, document, expanded, keys
            ),
        )
        for key in keys:
            target_fingerprint = fingerprints[key]
            if target_fingerprint in plan.computations:
                continue
            if await runtime.store.get_result(target_fingerprint) is not None:
                # A result stored before (by another instance, or before an
                # Undo): this Run points the target at it, and its history
                # credits this Run when the result is new to the target.
                target = expanded.instances[key]
                await runtime.store.record_success(
                    key,
                    target_fingerprint,
                    context=SuccessContext(
                        run_id=run.id,
                        started_by_user_id=started_by_user_id,
                        settings=step_settings(
                            target, self._service_sources(expanded, target)
                        ),
                    ),
                )
        started = await self.watchers.start(run, runtime, plan)
        return StartedRun(started, asked.skipped_node_ids)

    def _asked(
        self,
        document: CanvasDocument,
        project_id: UUID,
        scope_graph_id: str | None,
        targets: Sequence[RunTarget],
    ) -> CanvasRunTargets:
        """The instances and call nodes a request stands for on this canvas."""
        try:
            if not targets:
                return canvas_run_targets(
                    document,
                    project_id=str(project_id),
                    ports=self.planning.ports or _NoPorts(),
                    scope_graph_id=scope_graph_id,
                )
            if scope_graph_id is not None:
                document.get_graph(scope_graph_id)
        except UnknownGraphError as exc:
            raise document_rejection(exc) from exc
        named = tuple(
            InstanceKey(str(project_id), target.call_path, target.node_id)
            for target in targets
        )
        return CanvasRunTargets(targets=named, skipped_node_ids=())

    def _service_sources(
        self, graph: ExpandedGraph, instance: ExpandedInstance
    ) -> dict[InstanceKey, ExpandedInstance]:
        """The engines connected to ``instance``, as the planner finds them."""
        sources: dict[InstanceKey, ExpandedInstance] = {}
        for connection in instance.connections:
            source = graph.instances[connection.source]
            operator = (source.node.operator_id, source.node.operator_version)
            if operator in self.planning.service_operators:
                sources[connection.source] = source
        return sources


def _asked_steps(
    expanded: ExpandedGraph,
    asked: Collection[InstanceKey],
    *,
    service_operators: Collection[tuple[str, int]],
) -> list[InstanceKey]:
    """What a Run of the canvas, or of one Graph on it, computes.

    A call node asks for the instances behind its exposed artifact outputs. An
    engine has nothing to compute, so it is passed over; when that leaves no
    target, the Run is refused.
    """
    wanted = set(asked)
    keys: list[InstanceKey] = []
    for key in expanded.order:
        node = expanded.instances[key].node
        if (node.operator_id, node.operator_version) in service_operators:
            continue
        if key in wanted:
            keys.append(key)
    for call, behind in expanded.calls.items():
        if call in wanted:
            keys.extend(behind)
    if not keys:
        raise RunRejectedError(
            "nothing_to_compute",
            "no step here can compute a result: add one, or connect the inputs "
            "of those a Graph leaves open",
        )
    return keys


def _named_steps(
    expanded: ExpandedGraph,
    targets: Sequence[InstanceKey],
    *,
    service_operators: Collection[tuple[str, int]] = (),
) -> list[InstanceKey]:
    """Turn a Run's target list into keys of this expansion.

    A target that names neither an instance nor a call node is a request nobody can
    satisfy, and the Run that made it is rejected rather than quietly narrowed to
    what does exist. Naming a call node asks for the instances behind its exposed
    artifact outputs. One that exposes none, and an engine, have nothing to compute
    and are refused.
    """
    keys: list[InstanceKey] = []
    for target in targets:
        behind = expanded.calls.get(target)
        if behind is not None:
            if not behind:
                raise RunRejectedError(
                    "nothing_to_compute",
                    f"target node={target.node_id!r} calls a Graph that exposes "
                    "no artifact output",
                    node_id=target.node_id,
                )
            keys.extend(behind)
            continue
        instance = expanded.instances.get(target)
        if instance is None:
            raise RunRejectedError(
                "unknown_target",
                f"target node={target.node_id!r} "
                f"call_path={'/'.join(target.call_path) or '(root)'} is not on "
                "the canvas",
                node_id=target.node_id,
            )
        node = instance.node
        if (node.operator_id, node.operator_version) in service_operators:
            raise RunRejectedError(
                "nothing_to_compute",
                f"target node={target.node_id!r} is a service node; "
                "there is nothing to compute",
                node_id=target.node_id,
            )
        keys.append(target)
    return keys
