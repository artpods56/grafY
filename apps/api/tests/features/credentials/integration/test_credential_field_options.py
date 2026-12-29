import base64
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.features.credentials.dependencies import credential_service
from grafy_api.features.credentials.field_options import MAX_CURATED_OPTIONS
from grafy_api.features.credentials.service import CredentialService
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.domain.credentials import EncryptedCredential
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceCapability,
    WorkspacePatPrincipal,
)
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import (
    app_with_overrides,
    create_db_url,
    db,
    seed_editor_and_second_workspace,
    seed_shared_workspace,
)
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID, browser_actor_override
from pydantic import SecretStr

PROVIDER_KEY = "test-provider-key"
EDITOR = UUID(int=210)
OTHER = UUID(int=211)
ENDPOINT = "https://provider.example/v1"


@dataclass
class Catalog:
    app: FastAPI
    api: TestSDK
    seen: list[httpx.Request]
    uow_factory: Callable[[], SqlAlchemyUnitOfWork]

    async def stored(self, credential_id: UUID) -> EncryptedCredential:
        async with self.uow_factory() as uow:
            record = await uow.credentials.get_by_id(credential_id)
        assert record is not None
        return record


@pytest.fixture
async def catalog(tmp_path: Path) -> AsyncIterator[Catalog]:
    database_url = create_db_url(tmp_path, "credential-options.sqlite3")
    seen: list[httpx.Request] = []

    def provider(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.host == "openrouter.ai":
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "vision",
                            "reasoning": {
                                "supported_efforts": ["low", "none"],
                                "default_enabled": False,
                            },
                        }
                    ]
                },
            )
        return httpx.Response(
            200,
            json={"data": [{"id": "public-model"}, {"id": f"echo-{PROVIDER_KEY}"}]},
        )

    async with db(database_url) as database:
        await seed_shared_workspace(database)

        def uow_factory() -> SqlAlchemyUnitOfWork:
            return SqlAlchemyUnitOfWork(database.sessions)

        await seed_editor_and_second_workspace(
            database, editor_id=EDITOR, other_workspace_id=OTHER
        )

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
            overrides={
                credential_service: lambda: vault,
                workspace_actor: browser_actor_override,
            },
        )
        with TestClient(app) as client:
            yield Catalog(app, TestSDK(client), seen, uow_factory)


async def test_saving_a_credential_normalizes_and_persists_model_choices(
    catalog: Catalog,
) -> None:
    request = wire.CreateCredentialRequest(
        provider_kind="openai_compatible",
        label="Model catalog",
        value=PROVIDER_KEY,
        verify_config={"base_url": ENDPOINT},
        field_option_filters={"model": [" model-b ", "", "model-a", "model-b"]},
    )

    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID, body=request
    )
    record = await catalog.stored(saved.data.id)

    assert saved.status_code == 201
    assert saved.data.verification_status == "valid"
    assert saved.data.curatable_fields == ["model"]
    assert saved.data.field_option_filters == {"model": ["model-b", "model-a"]}
    assert record.preferences == {
        "field_option_filters": {"model": ["model-b", "model-a"]}
    }


@pytest.mark.parametrize(
    "filters",
    [
        {"temperature": []},
        {"model": [123]},
        {PROVIDER_KEY: [123]},
        {"model": ["model"] * (MAX_CURATED_OPTIONS + 1)},
        {"model": [PROVIDER_KEY]},
    ],
    ids=["unknown-field", "invalid-type", "secret-field", "too-many", "secret-value"],
)
async def test_invalid_filters_are_rejected_without_disclosing_the_key(
    catalog: Catalog, filters: dict[str, list[str | int]]
) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="openai_compatible",
            label="Model catalog",
            value=PROVIDER_KEY,
            verify_config={"base_url": ENDPOINT},
            field_option_filters={},
        ),
    ).data

    refused = catalog.api.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/{saved.id}",
        json={"field_option_filters": filters},
    )

    assert refused.status_code == 422
    assert PROVIDER_KEY not in refused.text
    assert len(catalog.seen) == 1


async def test_changing_filters_preserves_verification_and_encrypted_value(
    catalog: Catalog,
) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="openai_compatible",
            label="Model catalog",
            value=PROVIDER_KEY,
            verify_config={"base_url": ENDPOINT},
            field_option_filters={"model": ["model-a", "model-b"]},
        ),
    )
    credential_id = saved.data.id
    before = await catalog.stored(credential_id)

    updated = catalog.api.credentials.update_shared_credential(
        workspace_id=WORKSPACE_ID,
        credential_id=credential_id,
        body=wire.UpdateCredentialRequest(
            field_option_filters={"model": ["custom-model"]}
        ),
    )
    listing = catalog.api.credentials.list_shared_credentials(workspace_id=WORKSPACE_ID)
    after = await catalog.stored(credential_id)

    assert updated.status_code == 200
    assert updated.data.field_option_filters == {"model": ["custom-model"]}
    assert listing.status_code == 200
    [listed] = listing.data.credentials
    assert listed.verified_at == saved.data.verified_at
    assert listed.verification_status == saved.data.verification_status
    assert listed.verification_message == saved.data.verification_message
    assert listed.verification_hint == saved.data.verification_hint
    assert listed.base_url == saved.data.base_url
    expected_fields = {
        "verified_at",
        "verification_status",
        "verification_message",
        "verification_hint",
        "base_url",
    }
    assert expected_fields <= saved.response.json().keys()
    assert expected_fields <= listing.response.json()["credentials"][0].keys()
    assert (after.ciphertext, after.nonce, after.cache_revision()) == (
        before.ciphertext,
        before.nonce,
        before.cache_revision(),
    )
    assert len(catalog.seen) == 1


async def test_an_empty_model_list_is_still_a_curated_preference(
    catalog: Catalog,
) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="openai_compatible",
            label="Model catalog",
            value=PROVIDER_KEY,
            verify_config={"base_url": ENDPOINT},
            field_option_filters={"model": ["custom-model"]},
        ),
    ).data

    emptied = catalog.api.credentials.update_shared_credential(
        workspace_id=WORKSPACE_ID,
        credential_id=saved.id,
        body=wire.UpdateCredentialRequest(field_option_filters={"model": []}),
    )
    record = await catalog.stored(saved.id)

    assert emptied.status_code == 200
    assert emptied.data.field_option_filters == {"model": []}
    assert record.preferences == {"field_option_filters": {"model": []}}
    assert len(catalog.seen) == 1


async def test_removing_curation_restores_the_live_catalog(catalog: Catalog) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="openai_compatible",
            label="Model catalog",
            value=PROVIDER_KEY,
            verify_config={"base_url": ENDPOINT},
            field_option_filters={"model": ["custom-model"]},
        ),
    ).data
    catalog.api.credentials.update_shared_credential(
        workspace_id=WORKSPACE_ID,
        credential_id=saved.id,
        body=wire.UpdateCredentialRequest(field_option_filters={"model": []}),
    )

    cleared = catalog.api.credentials.update_shared_credential(
        workspace_id=WORKSPACE_ID,
        credential_id=saved.id,
        body=wire.UpdateCredentialRequest(field_option_filters={}),
    )

    assert cleared.status_code == 200
    assert cleared.response.json()["field_option_filters"] == {}
    assert len(catalog.seen) == 1

    options = catalog.api.credentials.list_saved_credential_field_options(
        workspace_id=WORKSPACE_ID, credential_id=saved.id, field_name="model"
    )

    assert options.status_code == 200
    assert options.response.json() == {
        "status": "ok",
        "options": [{"value": "public-model", "label": None}],
        "total_count": 1,
        "truncated": False,
        "message": None,
        "curated": False,
    }
    assert len(catalog.seen) == 2
    assert catalog.seen[-1].url == httpx.URL(f"{ENDPOINT}/models")
    assert catalog.seen[-1].headers["Authorization"] == f"Bearer {PROVIDER_KEY}"


async def test_saved_options_share_the_verification_rate_limit(
    catalog: Catalog,
) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="openai_compatible",
            label="Model catalog",
            value=PROVIDER_KEY,
            verify_config={"base_url": ENDPOINT},
            field_option_filters={},
        ),
    ).data
    catalog.api.credentials.list_saved_credential_field_options(
        workspace_id=WORKSPACE_ID, credential_id=saved.id, field_name="model"
    )

    refused = catalog.api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/{saved.id}/field-options/model"
    )

    assert refused.status_code == 429
    assert len(catalog.seen) == 2


async def test_saved_options_require_authentication_even_for_unknown_credentials(
    catalog: Catalog,
) -> None:
    del catalog.app.dependency_overrides[workspace_actor]

    refused = catalog.api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/{UUID(int=1)}/field-options/model"
    )

    assert refused.status_code == 401
    assert not catalog.seen


@pytest.mark.parametrize(
    ("workspace_id", "field"), [(OTHER, "model"), (WORKSPACE_ID, "temperature")]
)
async def test_wrong_workspace_or_unknown_field_skips_the_provider(
    catalog: Catalog, workspace_id: UUID, field: str
) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="openai_compatible",
            label="Model catalog",
            value=PROVIDER_KEY,
            verify_config={"base_url": ENDPOINT},
            field_option_filters={},
        ),
    ).data

    refused = catalog.api.raw.get(
        f"/v1/workspaces/{workspace_id}/credentials/{saved.id}/field-options/{field}"
    )

    assert refused.status_code == 404
    assert len(catalog.seen) == 1


@pytest.mark.parametrize(
    "principal",
    [
        ActorContext(user_id=EDITOR),
        WorkspacePatPrincipal(
            actor=browser_actor_override(),
            workspace_id=WORKSPACE_ID,
            capabilities=frozenset({WorkspaceCapability.EDIT_PROJECT}),
            token_id=UUID(int=212),
        ),
    ],
    ids=["editor", "project-edit-pat"],
)
async def test_saved_options_require_credential_access(
    catalog: Catalog, principal: ActorContext | WorkspacePatPrincipal
) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="openai_compatible",
            label="Model catalog",
            value=PROVIDER_KEY,
            verify_config={"base_url": ENDPOINT},
            field_option_filters={},
        ),
    ).data
    catalog.app.dependency_overrides[workspace_actor] = lambda: principal

    refused = catalog.api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/{saved.id}/field-options/model"
    )

    assert refused.status_code == 403
    assert len(catalog.seen) == 1


async def test_jev_rejects_curation_on_creation(catalog: Catalog) -> None:
    payload = {
        "provider_kind": "jev",
        "label": "Jev",
        "value": "test-jev-key",
        "verify": False,
        "field_option_filters": {"model": ["model-a"]},
    }

    refused = catalog.api.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials", json=payload
    )

    assert refused.status_code == 422


async def test_jev_has_no_curatable_fields(catalog: Catalog) -> None:
    saved = catalog.api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            provider_kind="jev",
            label="Jev",
            value="test-jev-key",
            verify=False,
        ),
    )
    path = f"/v1/workspaces/{WORKSPACE_ID}/credentials/{saved.data.id}"

    update = catalog.api.raw.patch(path, json={"field_option_filters": {"model": []}})
    listing = catalog.api.raw.get(f"{path}/field-options/model")

    assert saved.status_code == 201
    assert saved.response.json()["curatable_fields"] == []
    assert update.status_code == 422
    assert listing.status_code == 404


@pytest.mark.parametrize(
    ("actor", "status"), [(None, 401), (ActorContext(user_id=EDITOR), 403)]
)
async def test_candidate_options_require_credential_access(
    catalog: Catalog, actor: ActorContext | None, status: int
) -> None:
    if actor is None:
        del catalog.app.dependency_overrides[workspace_actor]
    else:
        catalog.app.dependency_overrides[workspace_actor] = lambda: actor

    refused = catalog.api.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/field-options/model",
        json={
            "provider_kind": "openai_compatible",
            "value": PROVIDER_KEY,
            "config": {"base_url": ENDPOINT},
        },
    )

    assert refused.status_code == status
    assert not catalog.seen


async def test_jev_rejects_candidate_catalog_requests(
    catalog: Catalog,
) -> None:
    refused = catalog.api.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/field-options/model",
        json={
            "provider_kind": "jev",
            "value": "test-jev-key",
        },
    )

    assert refused.status_code == 422
    assert not catalog.seen


async def test_candidate_catalog_omits_models_that_echo_the_key(
    catalog: Catalog,
) -> None:
    candidate = wire.VerifyCandidateCredentialRequest(
        provider_kind="openai_compatible",
        value=PROVIDER_KEY,
        config={"base_url": ENDPOINT},
    )

    result = catalog.api.credentials.list_candidate_credential_field_options(
        workspace_id=WORKSPACE_ID, field_name="model", body=candidate
    )

    assert result.status_code == 200
    assert result.response.json() == {
        "status": "ok",
        "options": [{"value": "public-model", "label": None}],
        "total_count": 1,
        "truncated": False,
        "message": None,
        "curated": False,
    }
    assert len(catalog.seen) == 1
    assert catalog.seen[-1].url == httpx.URL(f"{ENDPOINT}/models")
    assert catalog.seen[-1].headers["Authorization"] == f"Bearer {PROVIDER_KEY}"


async def test_catalogue_exposes_dependent_choices_to_sdk_clients(
    catalog: Catalog,
) -> None:
    candidate = wire.VerifyCandidateCredentialRequest(
        provider_kind="openai_compatible",
        value=PROVIDER_KEY,
        config={"base_url": "https://openrouter.ai/api/v1"},
    )

    result = catalog.api.credentials.list_candidate_credential_field_options(
        workspace_id=WORKSPACE_ID, field_name="model", body=candidate
    )

    choices = result.data.options[0].dependent_choices
    assert len(choices) == 1
    assert choices[0].field == "reasoning_effort"
    assert choices[0].values == ["none", "low"]
    assert choices[0].default_label == "Off"
