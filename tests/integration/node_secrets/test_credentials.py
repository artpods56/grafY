import asyncio
import json
from dataclasses import replace
from pathlib import Path
from typing import TypedDict
from uuid import UUID

import httpx
import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from grafy_api.credential_keys import resolve_credential_encryption_key
from grafy_api.credentials import CredentialRateLimitError, CredentialService
from grafy_api.node_secrets import NodeSecretService
from grafy_api.services import application
from grafy_api.settings import Settings
from grafy_api.v1.routes.auth.dependencies import browser_actor, workspace_actor
from grafy_api.v1.routes.credentials.dependencies import credential_service
from grafy_api.v1.routes.node_secrets.dependencies import node_secret_service
from grafy_core.application.project_creation import MAIN_GRAPH_ID
from grafy_core.domain.credentials import (
    SharedCredentialBindingMode,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import (
    User,
    Workspace,
    WorkspaceKind,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.domain.runs import RunTarget
from grafy_core.egress import EgressRejectedError
from grafy_core.kernel.implementation_identity import RegistryImplementationDigests
from grafy_core.nodes import NodeExecutionContext
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from pydantic import SecretStr

from tests.integration.node_secrets.test_node_secrets import (
    EmptyInput,
    EmptyOutput,
    SecretTestConfig,
    SecretTestNode,
    _encryption_key,  # pyright: ignore[reportPrivateUsage]
    _secret_project,  # pyright: ignore[reportPrivateUsage]
    _secret_registry,  # pyright: ignore[reportPrivateUsage]
)
from tests.support.identity import TEST_USER_ID, WORKSPACE_ID, ActorSwitcher
from tests.testkit import (
    client_with_overrides,
    create_db_url,
    db,
    seed_shared_workspace,
    with_setting_values,
)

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
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await uow.identity.add_user(
            User(id=EDITOR, email="editor@example.test", display_name="Editor")
        )
        await uow.identity.add_workspace(
            Workspace(id=OTHER, slug="other", name="Other", kind=WorkspaceKind.SHARED)
        )
        await uow.identity.add_membership(
            WorkspaceMembership(
                workspace_id=WORKSPACE_ID, user_id=EDITOR, role=WorkspaceRole.EDITOR
            )
        )
        await uow.identity.add_membership(
            WorkspaceMembership(
                workspace_id=OTHER, user_id=TEST_USER_ID, role=WorkspaceRole.OWNER
            )
        )
        await uow.commit()
    return await _secret_project(database)


def services(database: Database) -> tuple[CredentialService, NodeSecretService]:
    registry = _secret_registry()

    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    vault = CredentialService(
        unit_of_work_factory=uow_factory,
        plugin_registry=registry,
        encryption_key=_encryption_key(),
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
        credential_encryption_key=_encryption_key(),
    )


def test_credential_http_scopes_and_editor_binding(tmp_path: Path) -> None:
    database_url = create_db_url(tmp_path, "vault.sqlite3")

    async def exercise() -> None:
        async with db(database_url) as database:
            project_id = await seed(database)
            vault, secrets = services(database)
            switcher = ActorSwitcher(TEST_USER_ID)
            with client_with_overrides(
                settings=settings_for(tmp_path, database_url),
                overrides={
                    browser_actor: switcher.actor,
                    workspace_actor: switcher.actor,
                    credential_service: lambda: vault,
                    node_secret_service: lambda: secrets,
                },
            ) as client:
                assert client.get("/v1/me/credentials").status_code == 404
                shared = f"/v1/workspaces/{WORKSPACE_ID}/credentials"
                other = f"/v1/workspaces/{OTHER}/credentials"
                node = f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/graphs/{MAIN_GRAPH_ID}/nodes/llm/secrets/api_key"
                body = {
                    "label": "Example",
                    "provider_kind": "generic",
                    "value": VALUE,
                    "verify_config": {"base_url": ENDPOINT},
                }
                rejected = client.post(shared, json=body)
                assert rejected.status_code == 422
                assert rejected.json()["detail"]["can_save_unverified"] is True
                assert (
                    rejected.json()["detail"]["verification"]["status"] == "unsupported"
                )
                assert client.get(shared).json() == {"credentials": []}

                saved = client.post(shared, json={**body, "save_if_unverified": True})
                assert saved.status_code == 201
                assert saved.json()["verification_status"] == "unsupported"
                assert saved.json()["key_hint"] == "••••-key"
                assert VALUE not in saved.text
                assert "scope" not in saved.json()
                assert (
                    client.delete(f"{shared}/{saved.json()['id']}").status_code == 204
                )
                saved_shared = client.post(shared, json={**body, "verify": False})
                assert saved_shared.status_code == 201
                shared_id = saved_shared.json()["id"]
                assert (
                    client.patch(
                        f"{other}/{shared_id}", json={"label": "Foreign"}
                    ).status_code
                    == 404
                )

                foreign = client.post(other, json={**body, "verify": False})
                assert foreign.status_code == 201
                assert (
                    client.put(
                        f"{node}/shared-binding",
                        json={
                            "mode": "credential",
                            "credential_id": foreign.json()["id"],
                            "expected_head_sequence": 0,
                        },
                    ).status_code
                    == 404
                )
                reverified = client.post(f"{shared}/{shared_id}/verify")
                assert reverified.status_code == 200
                assert reverified.json()["verification_status"] == "unsupported"
                assert (
                    client.get(shared).json()["credentials"][0]["verified_at"]
                    is not None
                )

                switcher.as_user(EDITOR)
                assert client.post(shared, json=body).status_code == 403
                assert (
                    client.patch(
                        f"{shared}/{shared_id}", json={"label": "New"}
                    ).status_code
                    == 403
                )
                assert client.delete(f"{shared}/{shared_id}").status_code == 403
                assert client.get(shared).json()["credentials"][0]["id"] == shared_id
                binding = {
                    "mode": "credential",
                    "credential_id": shared_id,
                    "expected_head_sequence": 0,
                }
                applied = client.put(f"{node}/shared-binding", json=binding)
                assert applied.status_code == 200
                assert applied.json()["effective_source"] == "shared_credential"
                assert (
                    client.put(
                        f"{node}/shared-binding",
                        json={**binding, "expected_head_sequence": 1},
                    ).status_code
                    == 409
                )

                switcher.as_user(TEST_USER_ID)
                assert client.delete(f"{shared}/{shared_id}").status_code == 204
                status = client.get(
                    f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/node-secrets"
                )
                assert status.json()["secrets"][0]["shared_credential_missing"] is True
                assert status.json()["secrets"][0]["configured"] is False

    asyncio.run(exercise())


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
        key, _ = resolve_credential_encryption_key(_encryption_key())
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
        assert vault.unseal_record(old_record).get_secret_value() == VALUE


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
            assert (
                await secrets.resolve_secret(
                    **address, dependencies=dependencies, actor_user_id=actor
                )
            ).get_secret_value() == VALUE
            assert (
                (
                    await secrets.status(
                        WORKSPACE_ID, project_id, MAIN_GRAPH_ID
                    )
                )
                .secrets[0]
                .configured
            )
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
        assert (
            await secrets.cache_revision(**address, dependencies=dependencies) != before
        )
        assert (
            await secrets.resolve_secret(
                **address, dependencies=dependencies, actor_user_id=EDITOR
            )
        ).get_secret_value() == "rotated-key"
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
    monkeypatch.setattr(application, "build_application_registry", _secret_registry)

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
            assert await asyncio.wait_for(received, timeout=3) == (EDITOR, VALUE)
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
        encryption_key=_encryption_key(),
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

    unsupported = await vault.verify_candidate(
        provider_kind="s3", value=SecretStr(VALUE)
    )
    assert unsupported.status == "unsupported"
    assert requests == [request]


def test_verification_limit_expires_per_user() -> None:
    elapsed = 0.0

    def clock() -> float:
        return elapsed

    def unused_database() -> SqlAlchemyUnitOfWork:
        raise AssertionError("Rate limiting should not use persistence")

    vault = CredentialService(
        unit_of_work_factory=unused_database,
        plugin_registry=_secret_registry(),
        encryption_key=_encryption_key(),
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
