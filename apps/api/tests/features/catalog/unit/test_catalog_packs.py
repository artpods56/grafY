import asyncio
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.catalog.definitions import PACKS, TASKS, TaskLink
from grafy_api.features.catalog.packs import CatalogPolicy
from grafy_api.main import create_app
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_api.shared.settings import Settings
from grafy_client import ApiResponse, wire
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.domain.identity import (
    PAT_ALLOWED_CAPABILITIES,
    ActorContext,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig, CatalogConfig
from grafy_shared.config.catalog import CatalogOverrides
from grafy_testkit.api.app import sdk_with_overrides
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.identity import (
    TEST_USER_ID,
    WORKSPACE_ID,
    browser_actor_override,
    create_schema,
)
from pydantic import SecretStr


@pytest.mark.parametrize(
    ("content", "error"),
    [
        ("[defaults", "GRAFY_CATALOG_CONFIG"),
        ('[packs]\nai = "false"', "valid boolean"),
        ('[defaults]\nworkspace_packs = ["typo"]', "unknown packs"),
        ("[packs]\ntypo = false", "unknown packs"),
        ("[packs]\nessentials = false", "cannot disable always-on"),
        ('[operators]\n"typo.node" = true', "unknown operators"),
    ],
)
def test_invalid_catalog_file_fails_app_composition(
    tmp_path: Path, content: str, error: str
) -> None:
    path = tmp_path / "catalog.toml"
    path.write_text(content)
    with pytest.raises(ValueError, match=error):
        create_app(_settings(tmp_path, path))


def _settings(tmp_path: Path, path: Path) -> Settings:
    return Settings(
        app=AppConfig(
            workspace=tmp_path / "workspace",
            database_url=SecretStr(
                f"sqlite+aiosqlite:///{tmp_path / 'catalog.sqlite3'}"
            ),
        ),
        catalog=CatalogConfig(catalog_config=path),
    )


def test_pack_definitions_cover_the_registry_and_validate_references() -> None:
    registry = build_application_registry()
    overrides = CatalogOverrides()
    policy = CatalogPolicy(registry, overrides)
    assert len(registry.nodes) == 78
    assert policy.default_workspace_pack_slugs == ("essentials", "document_ocr", "ai")
    assert [
        (p.definition.slug, p.operator_count, p.provider_count) for p in policy.packs
    ] == [
        ("essentials", 15, 0),
        ("document_ocr", 3, 3),
        ("ai", 7, 1),
        ("maps", 12, 0),
        ("map_toponyms", 15, 4),
        ("label_studio", 2, 0),
        ("subgraphs", 2, 0),
        ("evaluation", 7, 7),
    ]
    with pytest.raises(ValueError, match="Duplicate catalog pack slug"):
        CatalogPolicy(registry, overrides, (*PACKS, PACKS[0]))
    with pytest.raises(ValueError, match="unknown tasks"):
        CatalogPolicy(registry, overrides, (replace(PACKS[0], tasks=("missing",)),))
    with pytest.raises(ValueError, match="is in no catalog pack"):
        CatalogPolicy(registry, overrides, PACKS[:-1])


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


@dataclass
class Catalog:
    api: TestSDK
    viewer_id: UUID
    other_id: UUID
    actor: ActorContext | WorkspacePatPrincipal


@pytest.fixture
def catalog(tmp_path: Path) -> Iterator[Catalog]:
    path = tmp_path / "catalog.toml"
    path.write_text(
        '[defaults]\nworkspace_packs = ["ai"]\n'
        "[packs]\nlabel_studio = false\n"
        '[operators]\n"ocr.filter_tiff_jev" = false\n'
    )
    settings = _settings(tmp_path, path)
    database_url = settings.app.resolved_database_url
    asyncio.run(create_schema(database_url))

    async def seed_other_workspace() -> tuple[UUID, UUID]:
        database = create_database(database_url)
        try:
            seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
            viewer = await seeder.user()
            other = await seeder.workspace(slug="other")
            await seeder.membership(user=viewer, workspace=other)
            async with SqlAlchemyUnitOfWork(database.sessions) as uow:
                await uow.identity.add_membership(
                    WorkspaceMembership(
                        workspace_id=WORKSPACE_ID,
                        user_id=viewer.id,
                        role=WorkspaceRole.VIEWER,
                    )
                )
                await uow.workspace_packs.disable(WORKSPACE_ID, "essentials")
                await uow.commit()
            return viewer.id, other.id
        finally:
            await database.dispose()

    viewer_id, other_id = asyncio.run(seed_other_workspace())
    with sdk_with_overrides(
        settings=settings, overrides={workspace_actor: lambda: state.actor}
    ) as api:
        state = Catalog(api, viewer_id, other_id, browser_actor_override())
        yield state


def _nodes(
    response: ApiResponse[wire.NodeRegistryResponse],
) -> dict[str, wire.NodeSpecResponse]:
    # The SDK defaults both flags to True if the server omits them.
    assert response.status_code == 200
    for node in response.response.json()["nodes"]:
        assert "catalog_visible" in node
        assert "runnable" in node
    return {node.operator_id: node for node in response.data.nodes}


def test_default_packs_include_essentials(catalog: Catalog) -> None:
    packs_response = catalog.api.catalog.list_packs(workspace_id=WORKSPACE_ID)

    assert packs_response.status_code == 200
    packs = packs_response.data
    assert [pack.slug for pack in packs] == [
        "essentials",
        "document_ocr",
        "ai",
        "maps",
        "map_toponyms",
        "subgraphs",
        "evaluation",
    ]
    assert [pack.slug for pack in packs if pack.subscribed] == [
        "essentials",
        "document_ocr",
    ]


def test_catalog_exposes_nodes_and_tasks_for_the_deployment(catalog: Catalog) -> None:
    api = catalog.api

    catalog_response = api.catalog.list_nodes(workspace_id=WORKSPACE_ID)

    before = _nodes(catalog_response)
    assert len(before) == 76
    assert before["image.preprocess"].pack_slugs == [
        "essentials",
        "map_toponyms",
    ]
    assert before["image.preprocess"].task_slugs == [
        "find_map_text",
        "mark_up_images",
    ]
    assert before["text.input"].task_slugs == [
        "extract_structured",
        "reuse_graphs",
    ]
    data = catalog_response.data
    assert catalog_response.response.json()["areas"][0] == {
        "slug": "documents",
        "title": "Documents",
    }
    tasks = {task.slug: task for task in data.tasks}
    # A deployment-disabled pack takes its tasks out of the catalog.
    assert "label_studio" not in tasks
    assert tasks["read_document"].catalog_visible
    assert not tasks["extract_structured"].catalog_visible
    assert not tasks["score_results"].catalog_visible
    read_document = next(
        task
        for task in catalog_response.response.json()["tasks"]
        if task["slug"] == "read_document"
    )
    assert read_document["engine_contracts"] == [{"id": "ocr.document", "version": 1}]
    assert not before["eval.text"].catalog_visible
    # Review places a Corrections step; the step library does not offer it.
    assert not before["sequence.apply_corrections"].catalog_visible
    assert not before["eval.scorer.text_cer"].catalog_visible
    assert before["table.import"].catalog_visible
    assert before["mistral.ocr.provider"].catalog_visible
    assert not before["text.input"].catalog_visible
    assert before["text.input"].pack_slugs == ["ai", "subgraphs"]
    assert before["text.transliterate_cyrillic"].pack_slugs == [
        "document_ocr",
        "map_toponyms",
    ]


def test_pack_changes_reject_mandatory_disabled_unknown_and_extra_fields(
    catalog: Catalog,
) -> None:
    api = catalog.api

    essentials = api.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/packs/essentials", json={"subscribed": False}
    )
    unknown = [
        api.raw.put(
            f"/v1/workspaces/{WORKSPACE_ID}/packs/{slug}", json={"subscribed": True}
        )
        for slug in ("label_studio", "typo")
    ]
    extra_field = api.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/packs/ai",
        json={"subscribed": True, "workspace_id": str(WORKSPACE_ID)},
    )

    assert essentials.status_code == 400
    assert [response.status_code for response in unknown] == [404, 404]
    assert extra_field.status_code == 422


def test_pack_subscriptions_change_discovery_without_omitting_nodes(
    catalog: Catalog,
) -> None:
    api = catalog.api
    before = _nodes(api.catalog.list_nodes(workspace_id=WORKSPACE_ID))

    for slug, subscribed in (
        ("ai", True),
        ("ai", True),
        ("map_toponyms", True),
        ("document_ocr", False),
        ("evaluation", True),
    ):
        response = api.catalog.set_pack_subscription(
            workspace_id=WORKSPACE_ID,
            pack_slug=slug,
            body=wire.SetPackSubscriptionRequest(subscribed=subscribed),
        )

        assert response.status_code == 200, response.text
        assert response.data.subscribed is subscribed

    updated = api.catalog.list_nodes(workspace_id=WORKSPACE_ID)

    after = _nodes(updated)
    assert after.keys() == before.keys()
    assert all(node.runnable for node in after.values())
    assert after["eval.text"].catalog_visible
    assert after["eval.scorer.text_cer"].catalog_visible
    assert after["text.input"].catalog_visible
    assert after["ocr.craft_provider"].catalog_visible
    assert after["ocr.yolo26_text_provider"].catalog_visible
    assert not after["ocr.filter_tiff_jev"].catalog_visible
    assert not after["ocr.export_label_studio"].catalog_visible
    assert not after["ocr.read_document"].catalog_visible
    assert not after["mistral.ocr.provider"].catalog_visible

    for operator_id in ("eval.tiff_regions", "eval.tiff_ocr", "eval.geo_points"):
        assert after[operator_id].pack_slugs == ["evaluation"]
        assert after[operator_id].catalog_visible
    assert not after["ocr.detect_tiff_text_in_windows"].catalog_visible
    versions = {
        (node.operator_id, node.operator_version): node.catalog_visible
        for node in updated.data.nodes
        if node.operator_id in {"ocr.detect_tiff_text", "ocr.split_tiff_windows"}
    }
    assert versions == {
        ("ocr.detect_tiff_text", 1): False,
        ("ocr.detect_tiff_text", 2): True,
        ("ocr.split_tiff_windows", 1): False,
        ("ocr.split_tiff_windows", 2): True,
    }
    find = next(task for task in updated.data.tasks if task.slug == "find_map_text")
    assert find.assembly == [
        "image.select_tiff_window",
        "ocr.detect_tiff_text",
        "ocr.prepare_tiff_labels",
    ]
    assert [(link.source_port, link.target_port) for link in find.links] == [
        ("window", "window"),
        ("regions", "regions"),
    ]

    response = api.catalog.set_pack_subscription(
        workspace_id=WORKSPACE_ID,
        pack_slug="evaluation",
        body=wire.SetPackSubscriptionRequest(subscribed=False),
    )
    unsubscribed = api.catalog.list_nodes(workspace_id=WORKSPACE_ID)

    assert response.status_code == 200
    hidden = _nodes(unsubscribed)["eval.tiff_ocr"]
    assert not hidden.catalog_visible
    assert hidden.runnable


@pytest.fixture
def subscribed_catalog(catalog: Catalog) -> Catalog:
    """The owner enables AI here. The other workspace keeps its defaults."""
    enabled = catalog.api.catalog.set_pack_subscription(
        workspace_id=WORKSPACE_ID,
        pack_slug="ai",
        body=wire.SetPackSubscriptionRequest(subscribed=True),
    )
    assert enabled.data.subscribed
    return catalog


def test_viewer_can_list_but_not_change_packs(subscribed_catalog: Catalog) -> None:
    api = subscribed_catalog.api
    subscribed_catalog.actor = ActorContext(user_id=subscribed_catalog.viewer_id)

    viewer_listing = api.catalog.list_packs(workspace_id=WORKSPACE_ID)
    viewer_update = api.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/packs/ai",
        json={"subscribed": False},
    )

    assert viewer_listing.status_code == 200
    assert any(pack.slug == "ai" and pack.subscribed for pack in viewer_listing.data)
    assert viewer_update.status_code == 403


def test_full_scope_pat_can_list_but_not_change_packs(
    subscribed_catalog: Catalog,
) -> None:
    api = subscribed_catalog.api
    subscribed_catalog.actor = WorkspacePatPrincipal(
        actor=ActorContext(user_id=TEST_USER_ID),
        token_id=UUID(int=99),
        workspace_id=WORKSPACE_ID,
        capabilities=PAT_ALLOWED_CAPABILITIES,
    )

    pat_listing = api.catalog.list_packs(workspace_id=WORKSPACE_ID)
    pat_update = api.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/packs/ai",
        json={"subscribed": False},
    )

    assert pat_listing.status_code == 200
    assert any(pack.slug == "ai" and pack.subscribed for pack in pat_listing.data)
    assert pat_update.status_code == 403


def test_pack_subscriptions_are_scoped_to_workspace_membership(
    subscribed_catalog: Catalog,
) -> None:
    api = subscribed_catalog.api
    other_id = subscribed_catalog.other_id

    foreign_listing = api.raw.get(f"/v1/workspaces/{other_id}/packs")
    foreign_update = api.raw.put(
        f"/v1/workspaces/{other_id}/packs/ai", json={"subscribed": True}
    )

    assert foreign_listing.status_code == 404
    assert foreign_update.status_code == 404

    subscribed_catalog.actor = ActorContext(user_id=subscribed_catalog.viewer_id)

    other_packs = api.catalog.list_packs(workspace_id=other_id)

    assert other_packs.status_code == 200
    assert [pack.slug for pack in other_packs.data if pack.subscribed] == [
        "essentials",
        "document_ocr",
    ]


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


def test_tiff_inputs_keep_their_primary_types_and_accept_scans_and_windows(
    catalog: Catalog,
) -> None:
    tiff = wire.ArtifactTypeKeyResponse(id="file.tiff", schema_version=1)
    raster = wire.ArtifactTypeKeyResponse(id="image.virtual_raster", schema_version=1)
    window = wire.ArtifactTypeKeyResponse(id="image.tiff_window", schema_version=1)

    response = catalog.api.catalog.list_nodes(workspace_id=WORKSPACE_ID)

    nodes = {
        (node.operator_id, node.operator_version): node for node in response.data.nodes
    }
    selector = nodes["image.select_tiff_window", 1]
    scan = next(port for port in selector.inputs if port.name == "tiff")
    assert scan.artifact_type == tiff
    assert scan.also_accepts == [raster, window]
    for operator in ("ocr.split_tiff_windows", "ocr.detect_tiff_text"):
        area = next(port for port in nodes[operator, 2].inputs if port.name == "window")
        assert area.artifact_type == window
        assert area.also_accepts == [tiff, raster]
