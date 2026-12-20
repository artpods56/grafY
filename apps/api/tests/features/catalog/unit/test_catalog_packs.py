import asyncio
from dataclasses import replace
from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.catalog.definitions import PACKS, TASKS, TaskLink
from grafy_api.features.catalog.packs import CatalogPolicy
from grafy_api.main import create_app
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_api.shared.settings import Settings
from grafy_client import wire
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
from grafy_testkit.api.app import client_with_overrides
from grafy_testkit.api.sdk import TestSDK, sdk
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
    assert len(registry.nodes) == 70
    assert policy.default_workspace_pack_slugs == ("essentials", "document_ocr", "ai")
    assert [
        (p.definition.slug, p.operator_count, p.provider_count) for p in policy.packs
    ] == [
        ("essentials", 11, 0),
        ("document_ocr", 3, 3),
        ("ai", 5, 1),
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


def test_pack_subscriptions_change_discovery_without_omitting_nodes(
    tmp_path: Path,
) -> None:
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
    actor: ActorContext | WorkspacePatPrincipal = browser_actor_override()
    with client_with_overrides(
        settings=settings, overrides={workspace_actor: lambda: actor}
    ) as client:
        api: TestSDK = sdk(client)
        packs_response = api.catalog.list_packs(workspace_id=WORKSPACE_ID)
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

        def get_nodes() -> dict[str, wire.NodeSpecResponse]:
            response = api.catalog.list_nodes(workspace_id=WORKSPACE_ID)
            assert response.status_code == 200
            # A missing flag must not silently become the client default of True.
            for node in response.response.json()["nodes"]:
                assert "catalog_visible" in node
                assert "runnable" in node
            return {node.operator_id: node for node in response.data.nodes}

        before = get_nodes()
        assert len(before) == 70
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
        catalog_response = api.catalog.list_nodes(workspace_id=WORKSPACE_ID)
        assert catalog_response.status_code == 200
        catalog = catalog_response.data
        assert catalog_response.response.json()["areas"][0] == {
            "slug": "documents",
            "title": "Documents",
        }
        tasks = {task.slug: task for task in catalog.tasks}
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
        assert read_document["engine_contracts"] == [
            {"id": "ocr.document", "version": 1}
        ]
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

        assert (
            api.raw.put(
                f"/v1/workspaces/{WORKSPACE_ID}/packs/essentials",
                json={"subscribed": False},
            ).status_code
            == 400
        )
        for slug in ("label_studio", "typo"):
            assert (
                api.raw.put(
                    f"/v1/workspaces/{WORKSPACE_ID}/packs/{slug}",
                    json={"subscribed": True},
                ).status_code
                == 404
            )
        assert (
            api.raw.put(
                f"/v1/workspaces/{WORKSPACE_ID}/packs/ai",
                json={"subscribed": True, "workspace_id": str(WORKSPACE_ID)},
            ).status_code
            == 422
        )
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

        after = get_nodes()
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
        assert after["ocr.detect_tiff_text_in_windows"].catalog_visible
        response = api.catalog.set_pack_subscription(
            workspace_id=WORKSPACE_ID,
            pack_slug="evaluation",
            body=wire.SetPackSubscriptionRequest(subscribed=False),
        )
        assert response.status_code == 200
        hidden = get_nodes()["eval.tiff_ocr"]
        assert not hidden.catalog_visible
        assert hidden.runnable

        actor = ActorContext(user_id=viewer_id)
        assert api.catalog.list_packs(workspace_id=WORKSPACE_ID).status_code == 200
        assert (
            api.raw.put(
                f"/v1/workspaces/{WORKSPACE_ID}/packs/ai",
                json={"subscribed": False},
            ).status_code
            == 403
        )
        actor = WorkspacePatPrincipal(
            actor=ActorContext(user_id=TEST_USER_ID),
            token_id=UUID(int=99),
            workspace_id=WORKSPACE_ID,
            capabilities=PAT_ALLOWED_CAPABILITIES,
        )
        assert api.catalog.list_packs(workspace_id=WORKSPACE_ID).status_code == 200
        assert (
            api.raw.put(
                f"/v1/workspaces/{WORKSPACE_ID}/packs/ai",
                json={"subscribed": False},
            ).status_code
            == 403
        )
        actor = browser_actor_override()
        assert api.raw.get(f"/v1/workspaces/{other_id}/packs").status_code == 404
        assert (
            api.raw.put(
                f"/v1/workspaces/{other_id}/packs/ai", json={"subscribed": True}
            ).status_code
            == 404
        )
        actor = ActorContext(user_id=viewer_id)
        other_packs = api.catalog.list_packs(workspace_id=other_id)
        assert other_packs.status_code == 200
        assert [pack.slug for pack in other_packs.data if pack.subscribed] == [
            "essentials",
            "document_ocr",
        ]
