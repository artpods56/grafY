"""Agent keys are write-only, bound to their Agent, and cost `edit_project` (ADR 0021).

The double below stands where the persistence adapters stand: it holds the sealed rows in
a dictionary and honours the same transaction shape, so these assertions are about the
owner's rules — who may set a key, what comes back, what a stale seal does — and not about
SQL. The SQL itself is covered in ``libs/persistence/tests/unit/test_agent_key_persistence.py``.
"""

from copy import deepcopy
from dataclasses import replace
from datetime import UTC, datetime
from typing import Self
from uuid import UUID

import pytest
from grafy_api.features.agents.errors import (
    AgentKeyConfigurationError,
    AgentKeyDeclarationError,
    AgentKeyUnavailableError,
    AgentKeyValueError,
)
from grafy_api.features.agents.keys import AgentKeyService
from grafy_api.ports.agent_model import AgentKeyReadScope
from grafy_core.domain.agent_keys import AGENT_KEY_AAD_VERSION, EncryptedAgentKey
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.graph_documents import (
    CustomAgentModel,
    GraphAgent,
    GraphDocument,
)
from grafy_core.domain.identity import (
    ActorContext,
    CapabilityDeniedError,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.kernel.project import GraphDefinition, ProjectDocument
from grafy_testkit.fakes.projects import (
    IdentityDirectory,
    ProjectStore,
    ProjectTestUnitOfWork,
)
from pydantic import SecretStr

WORKSPACE = UUID(int=501)
PROJECT = UUID(int=502)
EPOCH = UUID(int=503)
AUTHOR = UUID(int=504)
OTHER = UUID(int=505)
GRAPH_ID = "main"
AGENT_ID = "research"
OTHER_AGENT_ID = "someone-else"
SECRET = "sk-agent-very-secret-value"
ENCRYPTION_KEY = SecretStr("QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=")
OTHER_ENCRYPTION_KEY = SecretStr("QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=")


class KeyUnitOfWork(ProjectTestUnitOfWork):
    """A Project transaction with an in-memory Agent key repository."""

    def __init__(self) -> None:
        store = ProjectStore(IdentityDirectory())
        store.heads[WORKSPACE, PROJECT] = ProjectHead(
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            room_epoch=EPOCH,
            collaboration_sequence=4,
            checkpoint_sequence=0,
            checkpoint_revision=1,
            name="Agents",
            document=ProjectDocument(
                graphs=(
                    GraphDefinition(
                        id=GRAPH_ID,
                        name="Main",
                        document=GraphDocument(
                            agents=(
                                GraphAgent(
                                    id=AGENT_ID,
                                    name="Research",
                                    model=CustomAgentModel(
                                        endpoint="https://models.example/v1",
                                        model="gpt-5-mini",
                                    ),
                                ),
                                # A second Agent on the same Graph: the row of one must
                                # not open for the other.
                                GraphAgent(id=OTHER_AGENT_ID, name="Other"),
                            )
                        ),
                    ),
                )
            ),
        )
        super().__init__(store)
        self.agent_keys = self
        self.records: dict[tuple[UUID, UUID, str, str], EncryptedAgentKey] = {}

    @property
    def commits(self) -> int:
        return self.commit_count

    async def __aenter__(self) -> Self:
        self.before = deepcopy(self.records)
        self.committed = False
        return await super().__aenter__()

    async def rollback(self) -> None:
        self.records = self.before
        await super().rollback()

    async def upsert(self, key: EncryptedAgentKey) -> None:
        self.records[(key.workspace_id, key.project_id, key.graph_id, key.agent_id)] = (
            key
        )

    async def get(
        self, workspace_id: UUID, project_id: UUID, graph_id: str, agent_id: str
    ) -> EncryptedAgentKey | None:
        return self.records.get((workspace_id, project_id, graph_id, agent_id))

    async def list_for_graph(
        self, workspace_id: UUID, project_id: UUID, graph_id: str
    ) -> list[EncryptedAgentKey]:
        return [
            record
            for record in self.records.values()
            if record.workspace_id == workspace_id
            and record.project_id == project_id
            and record.graph_id == graph_id
        ]

    async def remove(
        self, workspace_id: UUID, project_id: UUID, graph_id: str, agent_id: str
    ) -> None:
        self.records.pop((workspace_id, project_id, graph_id, agent_id), None)


def access(role: WorkspaceRole, user_id: UUID = AUTHOR) -> WorkspaceAccess:
    return WorkspaceAccess(
        actor=ActorContext(user_id=user_id),
        workspace_id=WORKSPACE,
        membership=WorkspaceMembership(
            workspace_id=WORKSPACE, user_id=user_id, role=role
        ),
    )


def lent(unit_of_work: KeyUnitOfWork) -> AgentKeyReadScope:
    """Lend the existing transaction through the resolver's read-only interface."""
    return unit_of_work


def service(
    unit_of_work: KeyUnitOfWork, encryption_key: SecretStr | None = ENCRYPTION_KEY
) -> AgentKeyService:
    return AgentKeyService(
        unit_of_work_factory=lambda: unit_of_work, encryption_key=encryption_key
    )


async def set_and_read(
    unit_of_work: KeyUnitOfWork, *, role: WorkspaceRole = WorkspaceRole.EDITOR
) -> None:
    await service(unit_of_work).set_key(
        access=access(role),
        project_id=PROJECT,
        graph_id=GRAPH_ID,
        agent_id=AGENT_ID,
        value=SecretStr(SECRET),
    )


def test_the_sealed_record_is_only_material_and_coordinates() -> None:
    """The row cannot be built into something that reads as a credential.

    An empty coordinate, a truncated nonce, another build's binding layout, or no
    ciphertext each make the record unusable, so it is refused where it is written rather
    than at the first send.
    """

    timestamp = datetime(2026, 9, 1, tzinfo=UTC)

    def record(
        *,
        agent_id: str = AGENT_ID,
        aad_version: int = AGENT_KEY_AAD_VERSION,
        nonce: bytes = b"0123456789ab",
        ciphertext: bytes = b"sealed",
        created_at: datetime = timestamp,
    ) -> EncryptedAgentKey:
        return EncryptedAgentKey(
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=agent_id,
            key_id="0123456789abcdef",
            aad_version=aad_version,
            nonce=nonce,
            ciphertext=ciphertext,
            set_by_user_id=AUTHOR,
            created_at=created_at,
            updated_at=timestamp,
        )

    with pytest.raises(ValueError, match="agent_id must not be empty"):
        record(agent_id="   ")
    with pytest.raises(ValueError, match="nonce must be exactly 12 bytes"):
        record(nonce=b"short")
    with pytest.raises(ValueError, match="ciphertext must not be empty"):
        record(ciphertext=b"")
    with pytest.raises(ValueError, match="AAD version"):
        record(aad_version=3)
    with pytest.raises(ValueError, match="timestamps must be timezone-aware"):
        record(created_at=datetime(2026, 9, 1))

    assert SECRET not in repr(record())
    assert "nonce=<redacted>" in repr(record())


@pytest.mark.asyncio
async def test_an_editor_without_manage_secrets_can_give_an_agent_its_key() -> None:
    """The ADR's rule, tested as a rule: an Agent key follows the canvas permission.

    A node secret needs `manage_secrets`; an Agent's key is part of configuring a canvas
    object, so `edit_project` is the whole requirement — and an editor, who cannot touch a
    node secret, is exactly the person ADR 0021 says may set this one.
    """

    editor = access(WorkspaceRole.EDITOR)
    assert editor.membership.grants(WorkspaceCapability.EDIT_PROJECT)
    assert not editor.membership.grants(WorkspaceCapability.MANAGE_SECRETS)

    uow = KeyUnitOfWork()
    await set_and_read(uow)
    assert uow.commits == 1

    resolved = await service(uow).resolve_key(
        uow=lent(uow),
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        graph_id=GRAPH_ID,
        agent_id=AGENT_ID,
    )
    assert resolved.get_secret_value() == SECRET


@pytest.mark.asyncio
async def test_a_viewer_cannot_set_or_clear_an_agents_key() -> None:
    uow = KeyUnitOfWork()

    with pytest.raises(CapabilityDeniedError) as denied:
        await set_and_read(uow, role=WorkspaceRole.VIEWER)
    assert denied.value.capability == "edit_project"
    assert uow.records == {}
    assert uow.commits == 0

    with pytest.raises(CapabilityDeniedError):
        await service(uow).clear_key(
            access=access(WorkspaceRole.VIEWER),
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=AGENT_ID,
        )


@pytest.mark.asyncio
async def test_the_configuration_surface_never_shows_the_key(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """State, repr, the stored record and the log all say a key exists, none says what it is."""

    uow = KeyUnitOfWork()
    owner = service(uow)
    state = await owner.set_key(
        access=access(WorkspaceRole.OWNER),
        project_id=PROJECT,
        graph_id=GRAPH_ID,
        agent_id=AGENT_ID,
        value=SecretStr(SECRET),
    )
    stored = next(iter(uow.records.values()))

    assert state.configured is True
    for surface in (repr(state), str(state), repr(stored), str(stored)):
        assert SECRET not in surface
    assert SECRET not in caplog.text
    assert "nonce=<redacted>" in repr(stored)
    assert uow.commits == 1


@pytest.mark.asyncio
async def test_state_reports_what_this_server_can_actually_use() -> None:
    """A row sealed under another deployment key is not a configured Agent."""

    uow = KeyUnitOfWork()
    await set_and_read(uow)
    assert (
        await service(uow).state(
            access=access(WorkspaceRole.VIEWER),
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=AGENT_ID,
        )
    ).configured is True

    rotated = service(uow, encryption_key=OTHER_ENCRYPTION_KEY)
    state = await rotated.state(
        access=access(WorkspaceRole.VIEWER),
        project_id=PROJECT,
        graph_id=GRAPH_ID,
        agent_id=AGENT_ID,
    )
    assert state.configured is False
    with pytest.raises(AgentKeyUnavailableError, match="cannot be decrypted"):
        await rotated.resolve_key(
            uow=lent(uow),
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=AGENT_ID,
        )


@pytest.mark.asyncio
async def test_clearing_an_agents_key_leaves_the_deployment_default_as_the_only_way_to_answer() -> (
    None
):
    uow = KeyUnitOfWork()
    owner = service(uow)
    await set_and_read(uow)

    cleared = await owner.clear_key(
        access=access(WorkspaceRole.EDITOR),
        project_id=PROJECT,
        graph_id=GRAPH_ID,
        agent_id=AGENT_ID,
    )
    assert cleared.configured is False
    assert uow.records == {}
    with pytest.raises(AgentKeyUnavailableError, match="no configured model key"):
        await owner.resolve_key(
            uow=lent(uow),
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=AGENT_ID,
        )


@pytest.mark.asyncio
async def test_a_seal_copied_beside_another_agent_does_not_open() -> None:
    """The binding is the Agent's coordinates, so a copied row is a foreign row."""

    uow = KeyUnitOfWork()
    await set_and_read(uow)
    ((key, record),) = uow.records.items()
    uow.records[(*key[:3], OTHER_AGENT_ID)] = replace(record, agent_id=OTHER_AGENT_ID)

    with pytest.raises(AgentKeyUnavailableError, match="cannot be decrypted"):
        await service(uow).resolve_key(
            uow=lent(uow),
            workspace_id=WORKSPACE,
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=OTHER_AGENT_ID,
        )


@pytest.mark.asyncio
async def test_a_key_belongs_to_an_agent_that_is_on_the_canvas() -> None:
    uow = KeyUnitOfWork()
    owner = service(uow)

    with pytest.raises(AgentKeyDeclarationError, match="is not on graph"):
        await owner.set_key(
            access=access(WorkspaceRole.OWNER),
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id="removed-agent",
            value=SecretStr(SECRET),
        )
    assert uow.records == {}
    assert uow.commits == 0

    with pytest.raises(NotFoundError, match="Graph not found"):
        await owner.set_key(
            access=access(WorkspaceRole.OWNER),
            project_id=PROJECT,
            graph_id="other-graph",
            agent_id=AGENT_ID,
            value=SecretStr(SECRET),
        )

    with pytest.raises(NotFoundError, match="Project not found"):
        await owner.state(
            access=access(WorkspaceRole.OWNER),
            project_id=UUID(int=509),
            graph_id=GRAPH_ID,
            agent_id=AGENT_ID,
        )


@pytest.mark.parametrize(
    ("value", "message"),
    [("", "must not be empty"), ("   ", "must not be empty"), ("x" * 65_537, "65536")],
)
@pytest.mark.asyncio
async def test_only_a_credential_worth_sealing_is_sealed(
    value: str, message: str
) -> None:
    uow = KeyUnitOfWork()

    with pytest.raises(AgentKeyValueError, match=message):
        await service(uow).set_key(
            access=access(WorkspaceRole.OWNER),
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=AGENT_ID,
            value=SecretStr(value),
        )
    assert uow.records == {}


@pytest.mark.asyncio
async def test_without_a_deployment_key_the_owner_says_so_instead_of_failing_later() -> (
    None
):
    uow = KeyUnitOfWork()
    unconfigured = service(uow, encryption_key=None)

    with pytest.raises(
        AgentKeyConfigurationError, match="GRAFY_CREDENTIAL_ENCRYPTION_KEY"
    ):
        await unconfigured.set_key(
            access=access(WorkspaceRole.OWNER),
            project_id=PROJECT,
            graph_id=GRAPH_ID,
            agent_id=AGENT_ID,
            value=SecretStr(SECRET),
        )

    state = await unconfigured.state(
        access=access(WorkspaceRole.VIEWER),
        project_id=PROJECT,
        graph_id=GRAPH_ID,
        agent_id=AGENT_ID,
    )
    assert state.configured is False
