"""Stored documents from before revision 0016, read the way today's models read them."""

from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass
from importlib import import_module
from typing import Any

from grafy_core.kernel.expansion import expand_canvas
from grafy_core.kernel.instances import ExpandedGraph, InstanceKey
from grafy_core.kernel.interface import PortResolver
from grafy_core.kernel.project import CanvasDocument


def single_canvas_migration() -> Any:
    return import_module("infra.db.migrations.versions.0016_single_project_canvas")


@dataclass(frozen=True)
class MigratedCanvas:
    """One stored document after revision 0016, still addressed by its old ids."""

    document: CanvasDocument
    calls: Any
    ids: Any

    def new_id(self, graph_id: str, node_id: str) -> str:
        return self.ids.of_node(graph_id, node_id)

    def old_id(self, new_id: str) -> str:
        """The id a node had in its own Graph; an id that never changed is its own."""
        for graph_id, nodes in self.calls.items():
            for node_id in nodes:
                if self.new_id(graph_id, node_id) == new_id:
                    return node_id
        return new_id

    def instance(
        self, project_id: str, root: str, call_path: Sequence[str], node_id: str
    ) -> InstanceKey:
        """The key of the step a Run of the Graph ``root`` reached by its old ids."""
        found = single_canvas_migration()._instance_at(
            self.calls, self.ids, root, call_path, node_id
        )
        assert found is not None
        return InstanceKey(project_id, tuple(found.call_path), found.node_id)

    def expand(self, project_id: str, ports: PortResolver) -> ExpandedGraph:
        return expand_canvas(self.document, project_id=project_id, ports=ports)


def canvas_of(project: dict[str, Any]) -> MigratedCanvas:
    """Fold one stored document alone, as if the Project had no other."""
    migration = single_canvas_migration()
    definitions = migration._definitions(deepcopy(project))
    calls = migration._calls_in(definitions)
    ids = migration._Ids()
    ids.add_document(definitions)
    ids.settle([graph.id for graph in definitions])
    stored = migration._one_canvas(definitions, calls, ids).stored()
    return MigratedCanvas(CanvasDocument.model_validate(stored), calls, ids)
