import base64
from pathlib import Path
from uuid import UUID

import httpx
from fastapi.testclient import TestClient
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.credentials.dependencies import credential_service
from grafy_api.features.credentials.field_options import MAX_CURATED_OPTIONS
from grafy_api.features.credentials.service import CredentialService
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_api.shared.settings import Settings
from grafy_client import wire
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
from grafy_testkit.api.app import (
    app_with_overrides,
    create_db_url,
    db,
    seed_shared_workspace,
)
from grafy_testkit.api.sdk import TestSDK, sdk
from grafy_testkit.identity import TEST_USER_ID, WORKSPACE_ID, browser_actor_override
from pydantic import SecretStr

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
        with TestClient(app) as client:
            api: TestSDK = sdk(client)
            assert (
                api.raw.get(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{UUID(int=1)}/field-options/model"
                ).status_code
                == 401
            )
            app.dependency_overrides[workspace_actor] = browser_actor_override
            saved_response = api.credentials.create_shared_credential(
                workspace_id=WORKSPACE_ID,
                body=wire.CreateCredentialRequest.model_validate(
                    {
                        "provider_kind": "openai_compatible",
                        "label": "Model catalog",
                        "value": PROVIDER_KEY,
                        "verify_config": {"base_url": ENDPOINT},
                        "field_option_filters": {
                            "model": [" model-b ", "", "model-a", "model-b"]
                        },
                    }
                ),
            )
            assert saved_response.status_code == 201 and saved_response.data is not None
            saved = saved_response.data
            assert saved.verification_status == "valid"
            assert saved.curatable_fields == ["model"]
            assert saved.field_option_filters == {"model": ["model-b", "model-a"]}
            credential_id = saved_response.data.id
            async with uow_factory() as uow:
                before = await uow.credentials.get_by_id(credential_id)
            assert before is not None
            assert before.preferences == {
                "field_option_filters": {"model": ["model-b", "model-a"]}
            }

            invalid_filters: tuple[dict[str, list[str | int]], ...] = (
                {"temperature": []},
                {"model": [123]},
                {PROVIDER_KEY: [123]},
                {"model": ["model"] * (MAX_CURATED_OPTIONS + 1)},
                {"model": [PROVIDER_KEY]},
            )
            for bad_filters in invalid_filters:
                refused = api.raw.patch(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{credential_id}",
                    json={"field_option_filters": bad_filters},
                )
                assert refused.status_code == 422
                assert PROVIDER_KEY not in refused.text
            updated = api.credentials.update_shared_credential(
                workspace_id=WORKSPACE_ID,
                credential_id=credential_id,
                body=wire.UpdateCredentialRequest.model_validate(
                    {"field_option_filters": {"model": ["custom-model"]}}
                ),
            )
            assert updated.status_code == 200 and updated.data is not None
            assert updated.data.field_option_filters == {"model": ["custom-model"]}
            listed_response = api.credentials.list_shared_credentials(
                workspace_id=WORKSPACE_ID
            )
            assert (
                listed_response.status_code == 200 and listed_response.data is not None
            )
            listed = listed_response.data.credentials[0]
            assert listed.verified_at == saved.verified_at
            assert listed.verification_status == saved.verification_status
            assert listed.verification_message == saved.verification_message
            assert listed.verification_hint == saved.verification_hint
            assert listed.base_url == saved.base_url
            expected_fields = {
                "verified_at",
                "verification_status",
                "verification_message",
                "verification_hint",
                "base_url",
            }
            assert expected_fields <= listed.model_fields_set & saved.model_fields_set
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
            result = api.credentials.update_shared_credential(
                workspace_id=WORKSPACE_ID,
                credential_id=credential_id,
                body=wire.UpdateCredentialRequest.model_validate(
                    {"field_option_filters": {"model": []}}
                ),
            )
            assert result.status_code == 200 and result.data is not None
            assert result.data.field_option_filters == {"model": []}
            async with uow_factory() as uow:
                emptied = await uow.credentials.get_by_id(credential_id)
            assert emptied is not None
            assert emptied.preferences == {"field_option_filters": {"model": []}}
            result = api.credentials.update_shared_credential(
                workspace_id=WORKSPACE_ID,
                credential_id=credential_id,
                body=wire.UpdateCredentialRequest.model_validate(
                    {"field_option_filters": {}}
                ),
            )
            assert result.status_code == 200 and result.data is not None
            assert result.data.field_option_filters == {}
            assert len(seen) == 1

            assert (
                api.raw.get(
                    f"/v1/workspaces/{OTHER}/credentials/{credential_id}/field-options/model"
                ).status_code
                == 404
            )
            assert (
                api.raw.get(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{credential_id}/field-options/temperature"
                ).status_code
                == 404
            )
            app.dependency_overrides[workspace_actor] = lambda: ActorContext(
                user_id=EDITOR
            )
            assert (
                api.raw.get(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{credential_id}/field-options/model"
                ).status_code
                == 403
            )
            app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
                actor=browser_actor_override(),
                workspace_id=WORKSPACE_ID,
                capabilities=frozenset({WorkspaceCapability.EDIT_PROJECT}),
                token_id=UUID(int=212),
            )
            assert (
                api.raw.get(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{credential_id}/field-options/model"
                ).status_code
                == 403
            )
            assert len(seen) == 1
            app.dependency_overrides[workspace_actor] = browser_actor_override
            options = api.credentials.list_saved_credential_field_options(
                workspace_id=WORKSPACE_ID,
                credential_id=credential_id,
                field_name="model",
            )
            assert options.status_code == 200 and options.data is not None
            assert options.response.json() == {
                "status": "ok",
                "options": [{"value": "public-model", "label": None}],
                "total_count": 1,
                "truncated": False,
                "message": None,
                "curated": False,
            }
            assert seen[-1].url == httpx.URL(f"{ENDPOINT}/models")
            assert seen[-1].headers["Authorization"] == f"Bearer {PROVIDER_KEY}"
            assert (
                api.raw.get(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{credential_id}/field-options/model"
                ).status_code
                == 429
            )
            assert len(seen) == 2

            label_studio = {
                "provider_kind": "label_studio",
                "label": "Label Studio",
                "value": "test-label-studio-key",
                "verify": False,
                "verify_config": {"label_studio_url": "https://label.example"},
            }
            denied = api.raw.post(
                f"/v1/workspaces/{WORKSPACE_ID}/credentials",
                json={**label_studio, "field_option_filters": {"model": ["model-a"]}},
            )
            assert denied.status_code == 422
            label_saved = api.credentials.create_shared_credential(
                workspace_id=WORKSPACE_ID,
                body=wire.CreateCredentialRequest.model_validate(label_studio),
            )
            assert label_saved.status_code == 201 and label_saved.data is not None
            assert label_saved.data.curatable_fields == []
            label_id = label_saved.data.id
            assert (
                api.raw.patch(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{label_id}",
                    json={"field_option_filters": {"model": []}},
                ).status_code
                == 422
            )
            assert (
                api.raw.get(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/{label_id}/field-options/model"
                ).status_code
                == 404
            )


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
        payload = {
            "provider_kind": "openai_compatible",
            "value": PROVIDER_KEY,
            "config": {"base_url": ENDPOINT},
        }
        with TestClient(app) as client:
            api: TestSDK = sdk(client)
            assert (
                api.raw.post(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/field-options/model",
                    json=payload,
                ).status_code
                == 401
            )
            app.dependency_overrides[workspace_actor] = lambda: ActorContext(
                user_id=EDITOR
            )
            assert (
                api.raw.post(
                    f"/v1/workspaces/{WORKSPACE_ID}/credentials/field-options/model",
                    json=payload,
                ).status_code
                == 403
            )
            app.dependency_overrides[workspace_actor] = browser_actor_override

            # Non-curatable provider is rejected at the API boundary.
            denied = api.raw.post(
                f"/v1/workspaces/{WORKSPACE_ID}/credentials/field-options/model",
                json={
                    "provider_kind": "label_studio",
                    "value": "test-label-studio-key",
                    "config": {"label_studio_url": "https://label.example"},
                },
            )
            assert denied.status_code == 422

            res = api.credentials.list_candidate_credential_field_options(
                workspace_id=WORKSPACE_ID,
                field_name="model",
                body=wire.VerifyCandidateCredentialRequest.model_validate(payload),
            )
            assert res.status_code == 200 and res.data is not None
            assert res.response.json() == {
                "status": "ok",
                "options": [{"value": "model-1", "label": None}],
                "total_count": 1,
                "truncated": False,
                "message": None,
                "curated": False,
            }
            assert seen[-1].url == httpx.URL(f"{ENDPOINT}/models")
            assert seen[-1].headers["Authorization"] == f"Bearer {PROVIDER_KEY}"
