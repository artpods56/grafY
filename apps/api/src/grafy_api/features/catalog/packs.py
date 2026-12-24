"""Curated discovery groups and deployment-wide catalog policy."""

from dataclasses import dataclass

import structlog
from grafy_core.plugins import NodeRegistration, PluginRegistry
from grafy_shared.config.catalog import CatalogOverrides

from grafy_api.features.catalog.definitions import (
    PACKS,
    TASKS,
    PackDefinition,
    TaskDefinition,
)

logger = structlog.get_logger(__name__)

_RETIRED_PACKS = frozenset({"label_studio"})
_RETIRED_OPERATORS = frozenset({"ocr.export_label_studio", "ocr.import_label_studio"})


def _in_task(task: TaskDefinition, node: NodeRegistration) -> bool:
    if node.key[0] in task.operators:
        return True
    if node.role != "provider":
        return False
    return any(
        key in task.engines
        for output in node.node_class.output_contract.ports.values()
        for key in output.service_contracts
    )


@dataclass(frozen=True, slots=True)
class CatalogTask:
    definition: TaskDefinition
    pack_slugs: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class CatalogPack:
    definition: PackDefinition
    operator_count: int
    provider_count: int
    includes_project_graphs: bool


def _check_assembly(task: TaskDefinition, nodes: dict[str, NodeRegistration]) -> None:
    """Refuse an assembly that names a node or a port the Task cannot wire."""
    strangers = set(task.assembly) - set(task.operators)
    if strangers:
        raise ValueError(
            f"Task {task.slug!r} assembles nodes it does not list: {sorted(strangers)}"
        )
    missing = set(task.assembly) - nodes.keys()
    if missing:
        raise ValueError(
            f"Task {task.slug!r} has no listed version for {sorted(missing)}"
        )
    for link in task.links:
        if link.source not in task.assembly or link.target not in task.assembly:
            raise ValueError(f"Task {task.slug!r} links a node outside its assembly")
        outputs = nodes[link.source].node_class.output_contract.ports
        inputs = nodes[link.target].node_class.input_contract.ports
        if link.source_port not in outputs or link.target_port not in inputs:
            raise ValueError(
                f"Task {task.slug!r} links an unknown port: "
                f"{link.source}.{link.source_port} -> {link.target}.{link.target_port}"
            )


class CatalogPolicy:
    """Resolve discovery metadata without changing the execution registry."""

    def __init__(
        self,
        registry: PluginRegistry,
        overrides: CatalogOverrides,
        definitions: tuple[PackDefinition, ...] = PACKS,
        tasks: tuple[TaskDefinition, ...] = TASKS,
    ) -> None:
        operator_ids = {node.key[0] for node in registry.nodes}
        assembly_ids = {name for task in tasks for name in task.assembly}
        nodes_by_id: dict[str, NodeRegistration] = {}
        for node in registry.nodes:
            name = node.key[0]
            if not node.listed or name not in assembly_ids:
                continue
            if name in nodes_by_id:
                raise ValueError(
                    f"Multiple listed versions for assembly operator {name!r}"
                )
            nodes_by_id[name] = node
        contract_keys = {contract.key for contract in registry.service_contracts}
        task_slugs = {task.slug for task in tasks}
        if len(task_slugs) != len(tasks):
            raise ValueError("Duplicate catalog task slug")
        for task in tasks:
            unknown_ids = set(task.operators) - operator_ids
            if unknown_ids:
                raise ValueError(
                    f"Task {task.slug!r} has unknown operators: {sorted(unknown_ids)}"
                )
            for key in task.engines:
                if key not in contract_keys:
                    raise ValueError(
                        f"Task {task.slug!r} has an unknown service contract: {key}"
                    )
            _check_assembly(task, nodes_by_id)
        slugs = {pack.slug for pack in definitions}
        if len(slugs) != len(definitions):
            raise ValueError("Duplicate catalog pack slug")
        for pack in definitions:
            unknown_tasks = set(pack.tasks) - task_slugs
            if unknown_tasks:
                raise ValueError(
                    f"Pack {pack.slug!r} has unknown tasks: {sorted(unknown_tasks)}"
                )
        packs_of_task = {
            task.slug: tuple(
                pack.slug for pack in definitions if task.slug in pack.tasks
            )
            for task in tasks
        }
        for task in tasks:
            if not packs_of_task[task.slug]:
                raise ValueError(f"Task {task.slug!r} is in no catalog pack")

        self._task_slugs = {
            node.key: tuple(task.slug for task in tasks if _in_task(task, node))
            for node in registry.nodes
        }
        for node in registry.nodes:
            if node.listed and not self._task_slugs[node.key]:
                raise ValueError(f"Listed operator {node.key} has no catalog task")
        self._pack_slugs = {
            node.key: tuple(
                pack.slug
                for pack in definitions
                if set(pack.tasks) & set(self._task_slugs[node.key])
            )
            for node in registry.nodes
        }
        self._project_graph_tasks = frozenset(
            task.slug for task in tasks if task.includes_project_graphs
        )

        defaults = overrides.defaults.workspace_packs
        # Retired identifiers are tolerated when disabled (logged and dropped)
        # but rejected when enabled, so nobody thinks Label Studio is still active.
        retired_pack_overrides = {
            slug: enabled
            for slug, enabled in overrides.packs.items()
            if slug in _RETIRED_PACKS
        }
        retired_operator_overrides = {
            op_id: enabled
            for op_id, enabled in overrides.operators.items()
            if op_id in _RETIRED_OPERATORS
        }
        retired_default_packs = set(defaults or ()) & _RETIRED_PACKS
        for slug in sorted(retired_pack_overrides):
            if not retired_pack_overrides[slug]:
                logger.warning(
                    "catalog.retired_pack_ignored",
                    pack=slug,
                    reason="pack was removed from the catalog; override ignored",
                )
        for op_id in sorted(retired_operator_overrides):
            if not retired_operator_overrides[op_id]:
                logger.warning(
                    "catalog.retired_operator_ignored",
                    operator=op_id,
                    reason="operator was removed from the catalog; override ignored",
                )
        for slug in sorted(retired_default_packs):
            logger.warning(
                "catalog.retired_pack_ignored",
                pack=slug,
                reason="pack was removed from the catalog; default entry ignored",
            )
        enabled_retired_packs = sorted(
            slug for slug, enabled in retired_pack_overrides.items() if enabled
        )
        enabled_retired_operators = sorted(
            op_id for op_id, enabled in retired_operator_overrides.items() if enabled
        )
        if enabled_retired_packs:
            raise ValueError(
                "GRAFY_CATALOG_CONFIG enables retired packs that were removed "
                f"from the catalog: {enabled_retired_packs}"
            )
        if enabled_retired_operators:
            raise ValueError(
                "GRAFY_CATALOG_CONFIG enables retired operators that were removed "
                f"from the catalog: {enabled_retired_operators}"
            )
        effective_packs = {
            slug: enabled
            for slug, enabled in overrides.packs.items()
            if slug not in _RETIRED_PACKS
        }
        effective_operators = {
            op_id: enabled
            for op_id, enabled in overrides.operators.items()
            if op_id not in _RETIRED_OPERATORS
        }
        effective_defaults = (
            None
            if defaults is None
            else [slug for slug in defaults if slug not in _RETIRED_PACKS]
        )
        unknown_packs = (set(effective_packs) | set(effective_defaults or ())) - slugs
        if unknown_packs:
            raise ValueError(
                f"GRAFY_CATALOG_CONFIG has unknown packs: {sorted(unknown_packs)}"
            )
        unknown_operators = set(effective_operators) - operator_ids
        if unknown_operators:
            raise ValueError(
                f"GRAFY_CATALOG_CONFIG has unknown operators: {sorted(unknown_operators)}"
            )

        self.always_on_slugs = frozenset(
            pack.slug for pack in definitions if pack.always_on
        )
        self._disabled_packs = frozenset(
            slug for slug, enabled in effective_packs.items() if not enabled
        )
        disabled_always_on = self.always_on_slugs & self._disabled_packs
        if disabled_always_on:
            raise ValueError(
                f"GRAFY_CATALOG_CONFIG cannot disable always-on packs: {sorted(disabled_always_on)}"
            )
        self._disabled_operators = frozenset(
            operator_id
            for operator_id, enabled in effective_operators.items()
            if not enabled
        )
        self.default_workspace_pack_slugs = tuple(
            pack.slug
            for pack in definitions
            if self.is_pack_enabled(pack.slug)
            and (
                pack.always_on
                or (
                    pack.default_enabled
                    if effective_defaults is None
                    else pack.slug in effective_defaults
                )
            )
        )
        self.packs = tuple(
            self._describe(pack, registry)
            for pack in definitions
            if self.is_pack_enabled(pack.slug)
        )
        enabled_packs = {pack.definition.slug for pack in self.packs}
        self.tasks = tuple(
            CatalogTask(
                definition=task,
                pack_slugs=tuple(
                    slug for slug in packs_of_task[task.slug] if slug in enabled_packs
                ),
            )
            for task in tasks
            if set(packs_of_task[task.slug]) & enabled_packs
        )

    def _describe(self, pack: PackDefinition, registry: PluginRegistry) -> CatalogPack:
        members = {
            (node.key[0], node.role)
            for node in registry.nodes
            if node.listed
            and self.is_operator_enabled(node.key[0])
            and pack.slug in self.pack_slugs_for(node)
        }
        return CatalogPack(
            definition=pack,
            operator_count=sum(role == "operator" for _, role in members),
            provider_count=sum(role == "provider" for _, role in members),
            includes_project_graphs=bool(self._project_graph_tasks & set(pack.tasks)),
        )

    def pack_slugs_for(self, registration: NodeRegistration) -> tuple[str, ...]:
        return self._pack_slugs[registration.key]

    def task_slugs_for(self, registration: NodeRegistration) -> tuple[str, ...]:
        return self._task_slugs[registration.key]

    def is_task_visible(self, task: CatalogTask, subscribed: frozenset[str]) -> bool:
        return any(slug in subscribed for slug in task.pack_slugs)

    def is_pack_enabled(self, slug: str) -> bool:
        return slug not in self._disabled_packs

    def is_operator_enabled(self, operator_id: str) -> bool:
        return operator_id not in self._disabled_operators

    def is_visible(
        self, registration: NodeRegistration, subscribed: frozenset[str]
    ) -> bool:
        return (
            registration.listed
            and self.is_operator_enabled(registration.key[0])
            and any(
                slug in subscribed and self.is_pack_enabled(slug)
                for slug in self.pack_slugs_for(registration)
            )
        )
