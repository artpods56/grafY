from dataclasses import replace

import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.catalog.definitions import PACKS, TASKS, TaskLink
from grafy_api.features.catalog.packs import CatalogPolicy
from grafy_core.contracts.services import ServiceContractKey
from grafy_shared.config.catalog import CatalogDefaults, CatalogOverrides


def test_pack_definitions_cover_the_registry_and_validate_references() -> None:
    registry = build_application_registry()
    overrides = CatalogOverrides()
    policy = CatalogPolicy(registry, overrides)
    assert policy.default_workspace_pack_slugs == ("essentials", "document_ocr", "ai")
    assert [
        (p.definition.slug, p.operator_count, p.provider_count) for p in policy.packs
    ] == [
        ("essentials", 15, 0),
        ("document_ocr", 3, 3),
        ("ai", 7, 1),
        ("maps", 13, 0),
        ("map_toponyms", 15, 4),
        ("subgraphs", 2, 0),
        ("evaluation", 7, 7),
    ]
    with pytest.raises(ValueError, match="Duplicate catalog pack slug"):
        CatalogPolicy(registry, overrides, (*PACKS, PACKS[0]))
    with pytest.raises(ValueError, match="unknown tasks"):
        CatalogPolicy(registry, overrides, (replace(PACKS[0], tasks=("missing",)),))
    with pytest.raises(ValueError, match="is in no catalog pack"):
        CatalogPolicy(registry, overrides, PACKS[:-1])


def test_tasks_and_packs_cover_every_listed_node_with_registered_operators() -> None:
    registry = build_application_registry()
    policy = CatalogPolicy(registry, CatalogOverrides())

    without_task = {
        node.key
        for node in registry.nodes
        if node.listed and not policy.task_slugs_for(node)
    }
    without_pack = {
        node.key
        for node in registry.nodes
        if node.listed and not policy.pack_slugs_for(node)
    }
    operators_by_task = {task.slug: set(task.operators) for task in TASKS}
    task_operators = {name for names in operators_by_task.values() for name in names}
    pack_operators = {
        name
        for pack in PACKS
        for slug in pack.tasks
        for name in operators_by_task[slug]
    }

    assert without_task == set()
    assert without_pack == set()
    assert task_operators <= {node.key[0] for node in registry.nodes}
    assert pack_operators == task_operators


def test_task_assemblies_wire_only_listed_nodes_through_real_ports() -> None:
    registry = build_application_registry()
    overrides = CatalogOverrides()
    read = TASKS[0]
    assert read.assembly == ("ocr.read_document", "table.extract_from_markdown")

    def refused(task: object, match: str) -> None:
        with pytest.raises(ValueError, match=match):
            CatalogPolicy(registry, overrides, PACKS, (task, *TASKS[1:]))  # type: ignore[arg-type]

    refused(
        replace(read, assembly=(*read.assembly, "text.input")),
        "assembles nodes it does not list",
    )
    refused(
        replace(
            read,
            links=(
                TaskLink(
                    "ocr.read_document",
                    "nowhere",
                    "table.extract_from_markdown",
                    "markdown",
                ),
            ),
        ),
        "links an unknown port",
    )
    refused(
        replace(
            read,
            assembly=("ocr.read_document",),
            links=read.links,
        ),
        "links a node outside its assembly",
    )


def test_task_definitions_cover_every_listed_node_and_validate_references() -> None:
    registry = build_application_registry()
    overrides = CatalogOverrides()
    policy = CatalogPolicy(registry, overrides)
    assert [task.definition.slug for task in policy.tasks] == [
        task.slug for task in TASKS
    ]
    by_id = {node.key[0]: node for node in registry.nodes}
    assert policy.task_slugs_for(by_id["ocr.read_document"]) == ("read_document",)
    assert policy.task_slugs_for(by_id["text.transliterate_cyrillic"]) == (
        "read_document",
        "read_map_labels",
    )
    # An engine joins the Task of its Service contract without being listed.
    assert policy.task_slugs_for(by_id["mistral.ocr.provider"]) == ("read_document",)
    assert policy.task_slugs_for(by_id["sequence.apply_corrections"]) == ()
    reuse = next(t for t in policy.packs if t.definition.slug == "subgraphs")
    assert reuse.includes_project_graphs
    with pytest.raises(ValueError, match="Duplicate catalog task slug"):
        CatalogPolicy(registry, overrides, PACKS, (*TASKS, TASKS[0]))
    with pytest.raises(ValueError, match="unknown operators"):
        CatalogPolicy(
            registry,
            overrides,
            PACKS,
            (replace(TASKS[0], operators=("missing",)), *TASKS[1:]),
        )
    with pytest.raises(ValueError, match="unknown service contract"):
        CatalogPolicy(
            registry,
            overrides,
            PACKS,
            (
                replace(TASKS[0], engines=(ServiceContractKey("missing", 1),)),
                *TASKS[1:],
            ),
        )
    without_lists = tuple(t for t in TASKS if t.slug != "work_with_lists")
    packs = tuple(
        replace(pack, tasks=tuple(s for s in pack.tasks if s != "work_with_lists"))
        for pack in PACKS
    )
    with pytest.raises(ValueError, match="has no catalog task"):
        CatalogPolicy(registry, overrides, packs, without_lists)


def test_assembly_rejects_multiple_listed_versions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    registry = build_application_registry()
    registrations = tuple(
        replace(node, listed=True) if node.key == ("ocr.detect_tiff_text", 1) else node
        for node in registry.nodes
    )
    monkeypatch.setattr(type(registry), "nodes", property(lambda self: registrations))

    with pytest.raises(
        ValueError, match="Multiple listed versions.*ocr.detect_tiff_text"
    ):
        CatalogPolicy(registry, CatalogOverrides())


def test_retired_pack_disabled_is_ignored_with_warning() -> None:
    # Prepare
    registry = build_application_registry()
    overrides = CatalogOverrides(packs={"label_studio": False})
    # Act
    policy = CatalogPolicy(registry, overrides)
    # Assert
    assert policy.default_workspace_pack_slugs == ("essentials", "document_ocr", "ai")


def test_retired_operator_disabled_is_ignored_with_warning() -> None:
    # Prepare
    registry = build_application_registry()
    overrides = CatalogOverrides(operators={"ocr.export_label_studio": False})
    # Act
    policy = CatalogPolicy(registry, overrides)
    # Assert
    assert policy.default_workspace_pack_slugs == ("essentials", "document_ocr", "ai")


def test_retired_pack_in_defaults_is_ignored_with_warning() -> None:
    # Prepare
    registry = build_application_registry()
    overrides = CatalogOverrides(
        defaults=CatalogDefaults(workspace_packs=["essentials", "label_studio"])
    )
    # Act
    policy = CatalogPolicy(registry, overrides)
    # Assert
    assert "label_studio" not in policy.default_workspace_pack_slugs
    assert "essentials" in policy.default_workspace_pack_slugs


def test_retired_pack_enabled_raises() -> None:
    # Prepare
    registry = build_application_registry()
    overrides = CatalogOverrides(packs={"label_studio": True})
    # Act & Assert
    with pytest.raises(ValueError, match="retired packs"):
        CatalogPolicy(registry, overrides)


def test_retired_operator_enabled_raises() -> None:
    # Prepare
    registry = build_application_registry()
    overrides = CatalogOverrides(operators={"ocr.export_label_studio": True})
    # Act & Assert
    with pytest.raises(ValueError, match="retired operators"):
        CatalogPolicy(registry, overrides)


def test_unknown_typo_still_raises() -> None:
    # Prepare
    registry = build_application_registry()
    overrides = CatalogOverrides(packs={"label_studio_typo": False})
    # Act & Assert
    with pytest.raises(ValueError, match="unknown packs"):
        CatalogPolicy(registry, overrides)
