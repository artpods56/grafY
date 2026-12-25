"""Plan a demand for fresh targets and hand it to the Project scheduler."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from uuid import UUID

from grafy_core.domain.runs import Run, RunTarget
from grafy_core.kernel.fingerprints import (
    compute_fingerprints,
    map_item_base_fingerprints,
)
from grafy_core.kernel.instances import ExpandedGraph, ExpandedInstance, InstanceKey
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.results import SuccessContext

from grafy_api.features.runs._engine.planning import (
    RunPlanning,
    expand_document,
    reject_broken_connections,
)
from grafy_api.features.runs._engine.public_config import step_settings
from grafy_api.features.runs._engine.runtime import ProjectRuntimes
from grafy_api.features.runs._engine.watchers import RunWatchers
from grafy_api.features.runs.contracts import RunRejectedError


@dataclass(frozen=True, slots=True)
class StartRun:
    planning: RunPlanning
    projects: ProjectRuntimes
    watchers: RunWatchers

    async def run(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        targets: Sequence[RunTarget],
        started_by_user_id: UUID | None,
    ) -> Run:
        """Record a demand for ``targets`` to become fresh, and start satisfying it.

        The Run is planned against the document as it is at this moment: a later
        edit does not change what this Run asked for, and its computations store
        what they produce under the fingerprints they started with.
        """
        document = await self.planning.documents.head_document(workspace_id, project_id)
        expanded = expand_document(
            document,
            graph_id=graph_id,
            project_id=project_id,
            ports=self.planning.ports,
        )
        facts = await self.planning.facts.for_project(
            workspace_id=workspace_id,
            project_id=project_id,
            document=document,
        )
        fingerprints = compute_fingerprints(expanded, facts)
        # Only here are the facts at hand: a mapped step's items are remembered
        # under a base derived from the same facts as its fingerprint.
        map_bases = map_item_base_fingerprints(expanded, fingerprints, facts)
        keys = _resolve_targets(
            expanded,
            targets,
            service_operators=self.planning.service_operators,
        )
        asked = list(keys)
        if not targets:
            # A whole Graph includes its call nodes, even one that exposes nothing.
            asked.extend(call for call in expanded.calls if not call.call_path)
        reject_broken_connections(expanded, asked)
        runtime = self.projects.for_project(workspace_id, project_id)
        plan = await plan_run(
            graph=expanded,
            fingerprints=fingerprints,
            targets=keys,
            store=runtime.store,
            service_operators=self.planning.service_operators,
            actor_user_id=started_by_user_id,
            map_base_fingerprints=map_bases,
        )
        run = Run(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            targets=tuple(targets),
            started_by_user_id=started_by_user_id,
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
        return await self.watchers.start(run, runtime, plan)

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


def _resolve_targets(
    expanded: ExpandedGraph,
    targets: Sequence[RunTarget],
    *,
    service_operators: Collection[tuple[str, int]] = (),
) -> list[InstanceKey]:
    """Turn a Run's target list into keys of this expansion.

    No targets means every step of the root Graph itself: its own instances, and
    what each of its call nodes exposes. A callee's other instances are reached
    through those, so the set is never the union of everything inlined. A target
    that names neither an instance nor a call node is a request nobody can
    satisfy, and the Run that made it is rejected rather than quietly narrowed to
    what does exist.

    A call node is no instance. Naming one asks for the instances behind its
    exposed artifact outputs, and one that exposes none is refused.

    A service node has nothing to compute. An explicit target that names one is
    refused. An empty target list skips service nodes among the root instances;
    when that leaves no targets, the Run is refused the same way.
    """
    service_keys = frozenset(service_operators)
    if not targets:
        keys = [
            key
            for key in expanded.order
            if not key.call_path
            and (
                expanded.instances[key].node.operator_id,
                expanded.instances[key].node.operator_version,
            )
            not in service_keys
        ]
        for call, behind in expanded.calls.items():
            if not call.call_path:
                keys.extend(behind)
        if not keys:
            raise RunRejectedError(
                "nothing_to_compute",
                "this Graph has no node with a stored result to compute",
            )
        return keys
    keys: list[InstanceKey] = []
    for target in targets:
        call = _named_key(expanded.calls, target)
        if call is not None:
            behind = expanded.calls[call]
            if not behind:
                raise RunRejectedError(
                    "nothing_to_compute",
                    f"target node={target.node_id!r} calls a Graph that exposes "
                    "no artifact output",
                    node_id=target.node_id,
                )
            keys.extend(behind)
            continue
        key = _named_key(expanded.order, target)
        if key is None:
            raise RunRejectedError(
                "unknown_target",
                f"target node={target.node_id!r} "
                f"call_path={'/'.join(target.call_path) or '(root)'} is not an "
                f"instance of graph {expanded.graph_id!r}",
                node_id=target.node_id,
            )
        node = expanded.instances[key].node
        if (node.operator_id, node.operator_version) in service_keys:
            raise RunRejectedError(
                "nothing_to_compute",
                f"target node={target.node_id!r} is a service node; "
                "there is nothing to compute",
                node_id=target.node_id,
            )
        keys.append(key)
    return keys


def _named_key(keys: Collection[InstanceKey], target: RunTarget) -> InstanceKey | None:
    """The one key at the address ``target`` names."""
    matches = [
        key
        for key in keys
        if key.node_id == target.node_id and key.call_path == target.call_path
    ]
    if len(matches) != 1:
        return None
    return matches[0]
