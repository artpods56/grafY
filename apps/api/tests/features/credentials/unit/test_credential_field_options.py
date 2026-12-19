import base64
from pathlib import Path
from uuid import UUID

import httpx
from fastapi.testclient import TestClient
from grafy_api.features.credentials.field_options import MAX_CURATED_OPTIONS
from grafy_api.features.credentials.service import CredentialService
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.shared.settings import Settings
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_api.features.credentials.dependencies import credential_service
from grafy_core.domain.identity import (
    ActorContext,
    User,
    Workspace,
    WorkspaceCapability,
    WorkspaceKind,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from pydantic import SecretStr

from grafy_testkit.identity import TEST_USER_ID, WORKSPACE_ID, browser_actor_override
from grafy_testkit.api.app import (
    app_with_overrides,
    create_db_url,
    db,
    seed_shared_workspace,
)

PROVIDER_KEY = "test-provider-key"
EDITOR = UUID(int=210)
OTHER = UUID(int=211)
ENDPOINT = "https://provider.example/v1"


async def test_saved_credential_catalog_and_preferences(tmp_path: Path) -> None:
    database_url = create_db_url(tmp_path, "credential-options.sqlite3")
    seen: list[httpx.Request] = []

    def provider(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json={"data": [{"id": "public-model"}, {"id": f"echo-{PROVIDER_KEY}"}]},
        )

    async with db(database_url) as database:
        await seed_shared_workspace(database)

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions)

        async with uow_factory() as uow:
            await uow.identity.add_user(
                User(id=EDITOR, email="editor@example.test", display_name="Editor")
            )
            await uow.identity.add_workspace(
                Workspace(
                    id=OTHER, slug="other", name="Other", kind=WorkspaceKind.SHARED
                )
            )
            await uow.identity.add_membership(
                WorkspaceMembership(
                    workspace_id=OTHER, user_id=TEST_USER_ID, role=WorkspaceRole.OWNER
                )
            )
            await uow.identity.add_membership(
                WorkspaceMembership(
                    workspace_id=WORKSPACE_ID, user_id=EDITOR, role=WorkspaceRole.EDITOR
                )
            )
            await uow.commit()

        vault = CredentialService(
            unit_of_work_factory=uow_factory,
            plugin_registry=build_application_registry(),
            encryption_key=SecretStr(base64.b64encode(bytes(range(32))).decode()),
            http_client_factory=lambda: httpx.AsyncClient(
                transport=httpx.MockTransport(provider)
            ),
            verify_limit=2,
        )
        app = app_with_overrides(
            settings=Settings(
                app=AppConfig(
                    _env_file=None,  # pyright: ignore[reportCallIssue]
                    workspace=tmp_path,
                    public_origin="http://testserver",
                    database_url=SecretStr(database_url),
                )
            ),
            overrides={credential_service: lambda: vault},
        )
        shared = f"/v1/workspaces/{WORKSPACE_ID}/credentials"
        other = f"/v1/workspaces/{OTHER}/credentials"
        with TestClient(app) as client:
            assert (
                client.get(f"{shared}/{UUID(int=1)}/field-options/model").status_code
                == 401
            )
            app.dependency_overrides[workspace_actor] = browser_actor_override
            saved_response = client.post(
                shared,
                json={
                    "provider_kind": "openai_compatible",
                    "label": "Model catalog",
                    "value": PROVIDER_KEY,
                    "verify_config": {"base_url": ENDPOINT},
                    "field_option_filters": {
                        "model": [" model-b ", "", "model-a", "model-b"]
                    },
                },
            )
            assert saved_response.status_code == 201
            saved = saved_response.json()
            assert saved["verification_status"] == "valid"
            assert saved["curatable_fields"] == ["model"]
            assert saved["field_option_filters"] == {"model": ["model-b", "model-a"]}
            credential_id = UUID(saved["id"])
            async with uow_factory() as uow:
                before = await uow.credentials.get_by_id(credential_id)
            assert before is not None
            assert before.preferences == {
                "field_option_filters": {"model": ["model-b", "model-a"]}
            }

            path = f"{shared}/{credential_id}"
            invalid_filters: tuple[dict[str, list[str | int]], ...] = (
                {"temperature": []},
                {"model": [123]},
                {PROVIDER_KEY: [123]},
                {"model": ["model"] * (MAX_CURATED_OPTIONS + 1)},
                {"model": [PROVIDER_KEY]},
            )
            for bad_filters in invalid_filters:
                refused = client.patch(path, json={"field_option_filters": bad_filters})
                assert refused.status_code == 422
                assert PROVIDER_KEY not in refused.text
            updated = client.patch(
                path, json={"field_option_filters": {"model": ["custom-model"]}}
            )
            assert updated.status_code == 200
            assert updated.json()["field_option_filters"] == {"model": ["custom-model"]}
            listed = client.get(shared).json()["credentials"][0]
            for key in (
                "verified_at",
                "verification_status",
                "verification_message",
                "verification_hint",
                "base_url",
            ):
                assert listed[key] == saved[key]
            async with uow_factory() as uow:
                after = await uow.credentials.get_by_id(credential_id)
            assert after is not None
            assert (after.ciphertext, after.nonce, after.cache_revision()) == (
                before.ciphertext,
                before.nonce,
                before.cache_revision(),
            )
            # An explicitly empty curated list is curation: the key offers no
            # models. Only removing the curation restores the live catalog.
            result = client.patch(path, json={"field_option_filters": {"model": []}})
            assert result.status_code == 200
            assert result.json()["field_option_filters"] == {"model": []}
            async with uow_factory() as uow:
                emptied = await uow.credentials.get_by_id(credential_id)
            assert emptied is not None
            assert emptied.preferences == {"field_option_filters": {"model": []}}
            result = client.patch(path, json={"field_option_filters": {}})
            assert result.status_code == 200
            assert result.json()["field_option_filters"] == {}
            assert len(seen) == 1

            catalog = f"{path}/field-options/model"
            assert (
                client.get(f"{other}/{credential_id}/field-options/model").status_code
                == 404
            )
            assert client.get(f"{path}/field-options/temperature").status_code == 404
            app.dependency_overrides[workspace_actor] = lambda: ActorContext(
                user_id=EDITOR
            )
            assert client.get(catalog).status_code == 403
            app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
                actor=browser_actor_override(),
                workspace_id=WORKSPACE_ID,
                capabilities=frozenset({WorkspaceCapability.EDIT_PROJECT}),
                token_id=UUID(int=212),
            )
            assert client.get(catalog).status_code == 403
            assert len(seen) == 1
            app.dependency_overrides[workspace_actor] = browser_actor_override
            options = client.get(catalog)
            assert options.status_code == 200
            assert options.json() == {
                "status": "ok",
                "options": [{"value": "public-model", "label": None}],
                "total_count": 1,
                "truncated": False,
                "message": None,
                "curated": False,
            }
            assert seen[-1].url == httpx.URL(f"{ENDPOINT}/models")
            assert seen[-1].headers["Authorization"] == f"Bearer {PROVIDER_KEY}"
            assert client.get(catalog).status_code == 429
            assert len(seen) == 2

            label_studio = {
                "provider_kind": "label_studio",
                "label": "Label Studio",
                "value": "test-label-studio-key",
                "verify": False,
                "verify_config": {"label_studio_url": "https://label.example"},
            }
            denied = client.post(
                shared,
                json={**label_studio, "field_option_filters": {"model": ["model-a"]}},
            )
            assert denied.status_code == 422
            label_saved = client.post(shared, json=label_studio)
            assert label_saved.status_code == 201
            assert label_saved.json()["curatable_fields"] == []
            label_path = f"{shared}/{label_saved.json()['id']}"
            assert (
                client.patch(
                    label_path, json={"field_option_filters": {"model": []}}
                ).status_code
                == 422
            )
            assert client.get(f"{label_path}/field-options/model").status_code == 404


async def test_candidate_credential_catalog_listing(tmp_path: Path) -> None:
    database_url = create_db_url(tmp_path, "candidate-options.sqlite3")
    seen: list[httpx.Request] = []

    def provider(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            200,
            json={"data": [{"id": "model-1"}, {"id": f"secret-{PROVIDER_KEY}"}]},
        )

    async with db(database_url) as database:
        await seed_shared_workspace(database)

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions)

        async with uow_factory() as uow:
            await uow.identity.add_user(
                User(id=EDITOR, email="editor@example.test", display_name="Editor")
            )
            await uow.identity.add_membership(
                WorkspaceMembership(
                    workspace_id=WORKSPACE_ID, user_id=EDITOR, role=WorkspaceRole.EDITOR
                )
            )
            await uow.commit()

        vault = CredentialService(
            unit_of_work_factory=uow_factory,
            plugin_registry=build_application_registry(),
            encryption_key=SecretStr(base64.b64encode(bytes(range(32))).decode()),
            http_client_factory=lambda: httpx.AsyncClient(
                transport=httpx.MockTransport(provider)
            ),
            verify_limit=2,
        )
        app = app_with_overrides(
            settings=Settings(
                app=AppConfig(
                    _env_file=None,  # pyright: ignore[reportCallIssue]
                    workspace=tmp_path,
                    public_origin="http://testserver",
                    database_url=SecretStr(database_url),
                )
            ),
            overrides={credential_service: lambda: vault},
        )
        candidate_url = f"/v1/workspaces/{WORKSPACE_ID}/credentials/field-options/model"
        payload = {
            "provider_kind": "openai_compatible",
            "value": PROVIDER_KEY,
            "config": {"base_url": ENDPOINT},
        }
        with TestClient(app) as client:
            assert client.post(candidate_url, json=payload).status_code == 401
            app.dependency_overrides[workspace_actor] = lambda: ActorContext(
                user_id=EDITOR
            )
            assert client.post(candidate_url, json=payload).status_code == 403
            app.dependency_overrides[workspace_actor] = browser_actor_override

            # Non-curatable provider is rejected at the API boundary.
            denied = client.post(
                candidate_url,
                json={
                    "provider_kind": "label_studio",
                    "value": "test-label-studio-key",
                    "config": {"label_studio_url": "https://label.example"},
                },
            )
            assert denied.status_code == 422

            res = client.post(candidate_url, json=payload)
            assert res.status_code == 200
            assert res.json() == {
                "status": "ok",
                "options": [{"value": "model-1", "label": None}],
                "total_count": 1,
                "truncated": False,
                "message": None,
                "curated": False,
            }
            assert seen[-1].url == httpx.URL(f"{ENDPOINT}/models")
            assert seen[-1].headers["Authorization"] == f"Bearer {PROVIDER_KEY}"
