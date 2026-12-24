import asyncio
import json
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TypedDict
from uuid import UUID

import httpx
import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from grafy_api.bootstrap import application
from grafy_api.features.credentials.dependencies import credential_service
from grafy_api.features.credentials.errors import CredentialRateLimitError
from grafy_api.features.credentials.service import CredentialService
from grafy_api.features.node_secrets.dependencies import node_secret_service
from grafy_api.features.node_secrets.service import NodeSecretService
from grafy_api.shared.auth_dependencies import browser_actor, workspace_actor
from grafy_api.shared.credential_keys import resolve_credential_encryption_key
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.application.project_creation import MAIN_GRAPH_ID
from grafy_core.domain.credentials import (
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.runs import RunTarget
from grafy_core.nodes import NodeExecutionContext
from grafy_core.providers.egress import EgressRejectedError
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import (
    create_db_url,
    db,
    sdk_with_overrides,
    seed_editor_and_second_workspace,
    seed_shared_workspace,
    with_setting_values,
)
from grafy_testkit.api.node_secrets import (
    EmptyInput,
    EmptyOutput,
    SecretTestConfig,
    SecretTestNode,
    encryption_key,
    secret_project,
    secret_registry,
)
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import TEST_USER_ID, WORKSPACE_ID, ActorSwitcher
from grafy_workbench.implementation_identity import RegistryImplementationDigests
from pydantic import SecretStr

EDITOR = UUID(int=2)
OTHER = UUID(int=8)
ENDPOINT = "https://llm.example/v1"
VALUE = "explicit-personal-key"


class NodeAddress(TypedDict):
    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str
    name: str


async def seed(database: Database) -> UUID:
    await seed_shared_workspace(database)
    await seed_editor_and_second_workspace(
        database, editor_id=EDITOR, other_workspace_id=OTHER
    )
    return await secret_project(database)


def services(database: Database) -> tuple[CredentialService, NodeSecretService]:
    registry = secret_registry()

    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    vault = CredentialService(
        unit_of_work_factory=uow_factory,
        plugin_registry=registry,
        encryption_key=encryption_key(),
    )
    secrets = NodeSecretService(
        unit_of_work_factory=uow_factory,
        plugin_registry=registry,
        credentials=vault,
    )
    return vault, secrets


def settings_for(tmp_path: Path, database_url: str) -> Settings:
    return with_setting_values(
        Settings(
            app=AppConfig(
                public_origin="http://testserver",
                workspace=tmp_path,
                database_url=SecretStr(database_url),
            )
        ),
        credential_encryption_key=encryption_key(),
    )


@dataclass
class Vault:
    api: TestSDK
    switcher: ActorSwitcher
    project_id: UUID


@pytest.fixture
async def vault(tmp_path: Path) -> AsyncIterator[Vault]:
    database_url = create_db_url(tmp_path, "vault.sqlite3")
    async with db(database_url) as database:
        project_id = await seed(database)
        credentials, secrets = services(database)
        switcher = ActorSwitcher(TEST_USER_ID)
        with sdk_with_overrides(
            settings=settings_for(tmp_path, database_url),
            overrides={
                browser_actor: switcher.actor,
                workspace_actor: switcher.actor,
                credential_service: lambda: credentials,
                node_secret_service: lambda: secrets,
            },
        ) as api:
            yield Vault(api, switcher, project_id)


async def test_credentials_have_no_personal_endpoint(vault: Vault) -> None:
    legacy = vault.api.raw.get("/v1/me/credentials")

    assert legacy.status_code == 404


async def test_unsupported_verification_requires_explicit_consent(vault: Vault) -> None:
    api = vault.api
    body = {
        "label": "Example",
        "provider_kind": "generic",
        "value": VALUE,
        "verify_config": {"base_url": ENDPOINT},
    }

    rejected = api.raw.post(f"/v1/workspaces/{WORKSPACE_ID}/credentials", json=body)
    listed = api.credentials.list_shared_credentials(workspace_id=WORKSPACE_ID)

    assert rejected.status_code == 422
    failure = rejected.json()
    assert failure["code"] == "credential.verification_failed"
    assert failure["can_save_unverified"] is True
    assert failure["verification"]["status"] == "unsupported"
    assert listed.status_code == 200
    assert listed.response.json() == {"credentials": []}

    saved = api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest.model_validate(
            {**body, "verify": True, "save_if_unverified": True}
        ),
    )
    assert saved.status_code == 201
    assert saved.data.verification_status == "unsupported"
    assert saved.data.key_hint == "••••-key"
    assert VALUE not in saved.text
    assert "scope" not in saved.response.json()

    deleted = api.credentials.delete_shared_credential(
        workspace_id=WORKSPACE_ID, credential_id=saved.data.id
    )

    assert deleted.status_code == 204


async def test_credentials_cannot_be_updated_or_bound_from_another_workspace(
    vault: Vault,
) -> None:
    api = vault.api
    request = wire.CreateCredentialRequest(
        label="Example",
        provider_kind="generic",
        value=VALUE,
        verify=False,
        save_if_unverified=False,
        verify_config={"base_url": ENDPOINT},
    )
    shared = api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID, body=request
    )
    shared_id = shared.data.id
    project_id = vault.project_id
    foreign = api.credentials.create_shared_credential(workspace_id=OTHER, body=request)

    foreign_update = api.raw.patch(
        f"/v1/workspaces/{OTHER}/credentials/{shared_id}",
        json={"label": "Foreign"},
    )
    foreign_binding = api.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/graphs/{MAIN_GRAPH_ID}/nodes/llm/secrets/api_key/shared-binding",
        json={
            "mode": "credential",
            "credential_id": str(foreign.data.id),
            "expected_head_sequence": 0,
        },
    )

    assert shared.status_code == 201
    assert foreign.status_code == 201
    assert foreign_update.status_code == 404
    assert foreign_binding.status_code == 404


async def test_reverification_is_visible_in_the_credential_listing(
    vault: Vault,
) -> None:
    api = vault.api
    shared = api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            label="Example",
            provider_kind="generic",
            value=VALUE,
            verify=False,
            save_if_unverified=False,
            verify_config={"base_url": ENDPOINT},
        ),
    )
    shared_id = shared.data.id

    reverified = api.credentials.verify_saved_shared_credential(
        workspace_id=WORKSPACE_ID, credential_id=shared_id
    )
    listed = api.credentials.list_shared_credentials(workspace_id=WORKSPACE_ID)

    assert reverified.status_code == 200
    assert reverified.data.verification_status == "unsupported"
    assert listed.status_code == 200
    assert listed.data.credentials[0].verified_at is not None


async def test_editors_can_list_but_cannot_manage_credentials(vault: Vault) -> None:
    api = vault.api
    shared = api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            label="Example",
            provider_kind="generic",
            value=VALUE,
            verify=False,
            save_if_unverified=False,
            verify_config={"base_url": ENDPOINT},
        ),
    )
    shared_id = shared.data.id
    body = {
        "label": "Example",
        "provider_kind": "generic",
        "value": VALUE,
        "verify_config": {"base_url": ENDPOINT},
    }
    vault.switcher.as_user(EDITOR)

    editor_create = api.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials", json=body
    )
    editor_update = api.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/{shared_id}",
        json={"label": "New"},
    )
    editor_delete = api.raw.delete(
        f"/v1/workspaces/{WORKSPACE_ID}/credentials/{shared_id}"
    )
    listed = api.credentials.list_shared_credentials(workspace_id=WORKSPACE_ID)

    assert editor_create.status_code == 403
    assert editor_update.status_code == 403
    assert editor_delete.status_code == 403
    assert listed.status_code == 200
    assert listed.data.credentials[0].id == shared_id


async def test_editor_binding_checks_the_head_and_tracks_owner_deletion(
    vault: Vault,
) -> None:
    api = vault.api
    shared = api.credentials.create_shared_credential(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateCredentialRequest(
            label="Example",
            provider_kind="generic",
            value=VALUE,
            verify=False,
            save_if_unverified=False,
            verify_config={"base_url": ENDPOINT},
        ),
    )
    shared_id = shared.data.id
    project_id = vault.project_id
    vault.switcher.as_user(EDITOR)
    binding = {
        "mode": "credential",
        "credential_id": str(shared_id),
        "expected_head_sequence": 0,
    }

    applied = api.node_secrets.set_shared_binding(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id=MAIN_GRAPH_ID,
        node_id="llm",
        name="api_key",
        body=wire.SharedCredentialBindingRequest.model_validate(binding),
    )
    assert applied.status_code == 200
    assert applied.data.effective_source == "shared_credential"

    stale_binding = api.raw.put(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/graphs/{MAIN_GRAPH_ID}/nodes/llm/secrets/api_key/shared-binding",
        json={**binding, "expected_head_sequence": 1},
    )

    assert stale_binding.status_code == 409

    vault.switcher.as_user(TEST_USER_ID)

    owner_delete = api.credentials.delete_shared_credential(
        workspace_id=WORKSPACE_ID, credential_id=shared_id
    )

    status = api.node_secrets.get_node_secret_status(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )

    assert owner_delete.status_code == 204
    assert status.status_code == 200
    assert status.data.secrets[0].shared_credential_missing is True
    assert status.data.secrets[0].configured is False


@pytest.mark.asyncio
async def test_existing_shared_aad_ciphertext_remains_decryptable(
    tmp_path: Path,
) -> None:
    async with db(create_db_url(tmp_path, "aad.sqlite3")) as database:
        await seed(database)
        vault, _ = services(database)
        credential = await vault.create_shared(
            workspace_id=WORKSPACE_ID,
            created_by_user_id=TEST_USER_ID,
            label="Old key",
            value=SecretStr("placeholder"),
            provider_kind="generic",
            verify=False,
            verify_config={"base_url": ENDPOINT},
        )
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            record = await uow.credentials.get_by_id(credential.id)
        assert record is not None
        key, _ = resolve_credential_encryption_key(encryption_key())
        aad = json.dumps(
            {
                "version": 1,
                "id": str(record.id),
                "scope": "shared",
                "owner_user_id": None,
                "workspace_id": str(WORKSPACE_ID),
                "provider_kind": "generic",
            },
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        ).encode()
        payload = json.dumps(
            {"value": VALUE, "config": {"base_url": ENDPOINT}},
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
        old_record = replace(
            record,
            nonce=b"0123456789ab",
            ciphertext=AESGCM(key).encrypt(b"0123456789ab", payload, aad),
        )

        unsealed = vault.unseal_record(old_record)

        assert unsealed.get_secret_value() == VALUE


@pytest.mark.asyncio
async def test_workspace_resolution_rotation_and_actor_independence(
    tmp_path: Path,
) -> None:
    async with db(create_db_url(tmp_path, "resolution.sqlite3")) as database:
        project_id = await seed(database)
        vault, secrets = services(database)
        address = NodeAddress(
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            graph_id=MAIN_GRAPH_ID,
            node_id="llm",
            name="api_key",
        )
        dependencies = {"base_url": ENDPOINT}
        credential = await vault.create_shared(
            workspace_id=WORKSPACE_ID,
            created_by_user_id=TEST_USER_ID,
            label="Key",
            value=SecretStr(VALUE),
            provider_kind="generic",
            verify=False,
            verify_config=dependencies,
        )
        await secrets.set_shared_binding(
            **address,
            mode=SharedCredentialBindingMode.CREDENTIAL,
            credential_id=credential.id,
            actor_user_id=EDITOR,
            expected_head_sequence=0,
        )
        before = await secrets.cache_revision(**address, dependencies=dependencies)
        for actor in (EDITOR, TEST_USER_ID):
            resolved = await secrets.resolve_secret(
                **address, dependencies=dependencies, actor_user_id=actor
            )
            status_after_binding = await secrets.status(
                WORKSPACE_ID, project_id, MAIN_GRAPH_ID
            )

            assert resolved.get_secret_value() == VALUE
            assert status_after_binding.secrets[0].configured
        with pytest.raises(NotFoundError):
            await vault.update_shared(
                workspace_id=OTHER, credential_id=credential.id, label="Foreign"
            )
        await vault.update_shared(
            workspace_id=WORKSPACE_ID,
            credential_id=credential.id,
            value=SecretStr("rotated-key"),
            verify=False,
        )

        revision_after_rotation = await secrets.cache_revision(
            **address, dependencies=dependencies
        )
        rotated_value = await secrets.resolve_secret(
            **address, dependencies=dependencies, actor_user_id=EDITOR
        )

        assert revision_after_rotation != before
        assert rotated_value.get_secret_value() == "rotated-key"
        await vault.delete_shared(WORKSPACE_ID, credential.id)
        state = (await secrets.status(WORKSPACE_ID, project_id, MAIN_GRAPH_ID)).secrets[
            0
        ]
        assert state.shared_credential_missing and not state.configured


@pytest.mark.asyncio
async def test_run_resolves_workspace_binding(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_url = create_db_url(tmp_path, "credential-run.sqlite3")
    received: asyncio.Future[tuple[UUID | None, str]] = (
        asyncio.get_running_loop().create_future()
    )

    async def read_key(
        context: NodeExecutionContext, config: SecretTestConfig, inputs: EmptyInput
    ) -> EmptyOutput:
        key = await context.secrets.require("api_key")
        received.set_result((context.actor_user_id, key.get_secret_value()))
        return EmptyOutput()

    async def run_node(
        self: SecretTestNode,
        context: NodeExecutionContext,
        config: SecretTestConfig,
        inputs: EmptyInput,
    ) -> EmptyOutput:
        return await read_key(context, config, inputs)

    monkeypatch.setattr(SecretTestNode, "run", run_node)
    monkeypatch.setattr(application, "build_application_registry", secret_registry)

    def digest_fixture(
        registry: object, *, uv_lock: Path
    ) -> RegistryImplementationDigests:
        # The test-only node is not a family package in the production lock.
        return RegistryImplementationDigests(
            {("test.secret-node", 1): "grafy_core.nodes"},
            uv_lock=uv_lock,
        )

    monkeypatch.setattr(RegistryImplementationDigests, "from_registry", digest_fixture)
    async with db(database_url) as database:
        project_id = await seed(database)
        resources = await application.build_app_resources(
            settings=settings_for(tmp_path, database_url),
            database=database,
            owner_lease=None,
        )
        try:
            credential = await resources.credentials.create_shared(
                workspace_id=WORKSPACE_ID,
                created_by_user_id=EDITOR,
                provider_kind="generic",
                label="Run key",
                value=SecretStr(VALUE),
                verify=False,
                verify_config={"base_url": ENDPOINT},
            )
            await resources.node_secrets.set_shared_binding(
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                graph_id=MAIN_GRAPH_ID,
                node_id="llm",
                name="api_key",
                mode=SharedCredentialBindingMode.CREDENTIAL,
                credential_id=credential.id,
                expected_head_sequence=0,
                actor_user_id=EDITOR,
            )
            await resources.runs.start(
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                graph_id=MAIN_GRAPH_ID,
                targets=[RunTarget(node_id="llm")],
                started_by_user_id=EDITOR,
            )

            received_key = await asyncio.wait_for(received, timeout=3)

            assert received_key == (EDITOR, VALUE)
        finally:
            await resources.cleanup()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("provider_kind", "verification_url"),
    [
        ("openai_compatible", "https://api.openai.com/v1/models"),
        ("jev", "https://api.typesafe.ai/v1/models"),
        ("reducto", "https://platform.reducto.ai/jobs?limit=1&exclude_configs=true"),
    ],
)
@pytest.mark.parametrize(
    ("outcome", "expected"),
    [
        (200, "valid"),
        (401, "invalid"),
        (404, "unreachable"),
        ("network", "unreachable"),
        ("egress", "egress_blocked"),
    ],
)
async def test_bearer_key_verifiers_return_sanitized_results(
    provider_kind: str, verification_url: str, outcome: int | str, expected: str
) -> None:
    registry = application.build_application_registry()
    requests: list[httpx.Request] = []

    def transport(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if outcome == "egress":
            raise EgressRejectedError(VALUE)
        if outcome == "network":
            raise httpx.ReadTimeout(VALUE)
        assert isinstance(outcome, int)
        return httpx.Response(outcome, json={"data": [{}, {}], "error": VALUE})

    def unused_database() -> SqlAlchemyUnitOfWork:
        raise AssertionError("Candidate verification should not use persistence")

    vault = CredentialService(
        unit_of_work_factory=unused_database,
        plugin_registry=registry,
        encryption_key=encryption_key(),
        http_client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(transport)
        ),
    )
    result = await vault.verify_candidate(
        provider_kind=provider_kind, value=SecretStr(VALUE)
    )
    (request,) = requests
    assert (request.method, str(request.url)) == ("GET", verification_url)
    assert request.headers["Authorization"] == f"Bearer {VALUE}"
    assert result.status == expected
    assert VALUE not in repr(result)
    assert result.account_hint == (
        "2 models available"
        if provider_kind == "openai_compatible" and expected == "valid"
        else None
    )


@pytest.mark.asyncio
async def test_a_provider_without_a_verifier_is_unsupported() -> None:
    def unused_database() -> SqlAlchemyUnitOfWork:
        raise AssertionError("Candidate verification should not use persistence")

    def unused_client() -> httpx.AsyncClient:
        raise AssertionError("A provider without a verifier should not be contacted")

    vault = CredentialService(
        unit_of_work_factory=unused_database,
        plugin_registry=secret_registry(),
        encryption_key=encryption_key(),
        http_client_factory=unused_client,
    )

    result = await vault.verify_candidate(
        provider_kind="generic", value=SecretStr(VALUE)
    )

    assert result.status == "unsupported"
    assert VALUE not in repr(result)


def test_verification_limit_expires_per_user() -> None:
    elapsed = 0.0

    def clock() -> float:
        return elapsed

    def unused_database() -> SqlAlchemyUnitOfWork:
        raise AssertionError("Rate limiting should not use persistence")

    vault = CredentialService(
        unit_of_work_factory=unused_database,
        plugin_registry=secret_registry(),
        encryption_key=encryption_key(),
        clock=clock,
        verify_limit=2,
    )
    vault.check_verify_rate(TEST_USER_ID)
    vault.check_verify_rate(TEST_USER_ID)
    vault.check_verify_rate(EDITOR)
    with pytest.raises(CredentialRateLimitError):
        vault.check_verify_rate(TEST_USER_ID)
    elapsed = 60.0
    vault.check_verify_rate(TEST_USER_ID)
