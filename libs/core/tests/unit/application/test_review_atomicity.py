"""One transaction for a prepared Review table and its collaboration batch."""

import asyncio
from dataclasses import dataclass
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError

from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.collaboration.outcomes import CommandSubmission
from grafy_core.application.collaboration.review import ReviewOriginCommand
from grafy_core.artifacts import ArtifactObject, ArtifactRef, ArtifactRefSequence
from grafy_core.domain.collaboration import (
    AddOriginCommand,
    CommandReceiptOutcome,
    ProjectHead,
    UpdateOriginCommand,
    command_hmac_digest,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
    CollaborationIdempotencyMismatchError,
)
from grafy_core.domain.graph_documents import (
    CanvasNode,
    CanvasOrigin,
    GraphPoint,
)
from grafy_core.domain.identity import ActorContext, Workspace, WorkspaceRole
from grafy_core.domain.security_audit import SecurityAuditOutcome
from grafy_core.kernel.project import CanvasDocument
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.contracts.table import TABLE_DATA
from grafy_persistence import schema
from grafy_persistence.adapters.repositories.identity import SqlIdentityRepository
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.persistence.database import database as _database_fixture

database = _database_fixture
HMAC_KEY = b"review-atomicity-test"


@dataclass
class Registration:
    artifact: ArtifactObject
    calls: int = 0

    async def __call__(self, uow: UnitOfWorkPort) -> ArtifactObject:
        self.calls += 1
        await uow.artifacts.add(self.artifact)
        return self.artifact


@dataclass
class Review:
    service: CollaborationService
    head: ProjectHead
    editor: ActorContext
    reviewer: ActorContext

    def prepare(self, actor: ActorContext) -> Registration:
        return Registration(
            ArtifactObject(
                workspace_id=self.head.workspace_id,
                artifact_type=TABLE_DATA.key.id,
                schema_version=TABLE_DATA.key.schema_version,
                content_type="application/json",
                inline_payload={"rows": []},
                sha256="a" * 64,
                metadata={
                    "authored_by": "user",
                    "authored_by_user_id": str(actor.user_id),
                },
            )
        )

    async def submit(
        self,
        registration: Registration,
        *,
        node_id: str = "review",
        actor: ActorContext | None = None,
    ) -> tuple[CommandSubmission, ReviewOriginCommand]:
        return await self.service.submit_review_decisions(
            actor=actor or self.reviewer,
            workspace_id=self.head.workspace_id,
            project_id=self.head.project_id,
            node_id=node_id,
            observed_sequence=self.head.collaboration_sequence,
            observed_room_epoch=self.head.room_epoch,
            artifact=registration.artifact,
            register_artifact=registration,
        )

    async def edit(
        self,
        registration: Registration,
        command_id: UUID,
        *,
        actor: ActorContext | None = None,
    ) -> CommandSubmission:
        # Proposal and handback both use the exact-sequence editor path.
        command = AddOriginCommand(
            origin=CanvasOrigin(
                id="decision-table",
                to_node="review",
                to_port="decisions",
                value=registration.artifact.ref(),
            )
        )
        return await self.service.submit_commands(
            actor=actor or self.editor,
            workspace_id=self.head.workspace_id,
            project_id=self.head.project_id,
            command_id=command_id,
            observed_sequence=self.head.collaboration_sequence,
            observed_room_epoch=self.head.room_epoch,
            commands=(command,),
            require_exact_sequence=True,
            register_artifact=registration,
        )


@pytest.fixture
async def review(database: Database) -> Review:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    seeder = IdentitySeeder(uow_factory)
    owner = await seeder.user(email="owner@example.test")
    viewer = await seeder.user(email="viewer@example.test")
    workspace = await seeder.workspace()
    await seeder.membership(user=owner, workspace=workspace)
    await seeder.membership(user=viewer, workspace=workspace, role=WorkspaceRole.VIEWER)
    async with uow_factory() as uow:
        membership = await uow.identity.get_membership(
            workspace_id=workspace.id, user_id=viewer.id
        )
        assert membership is not None
        membership.can_submit_decisions = True
        await uow.commit()
    service = CollaborationService(
        uow_factory, command_hmac_key=HMAC_KEY, command_hmac_key_version=3
    )
    editor = ActorContext(user_id=owner.id, credential_reference="session:owner")
    created = await service.create_project(
        actor=editor,
        workspace_id=workspace.id,
        name="Review",
        document=CanvasDocument(
            nodes=(
                CanvasNode(
                    kind="builtin",
                    id="review",
                    operator_id="table.apply_decisions",
                    operator_version=1,
                    position=GraphPoint(x=0, y=0),
                ),
            )
        ),
    )
    return Review(
        service,
        created.head,
        editor,
        ActorContext(user_id=viewer.id, credential_reference="session:reviewer"),
    )


async def _check_rows(
    database: Database,
    review: Review,
    *,
    accepted: CommandSubmission | None = None,
    failures: tuple[str, ...] = (),
) -> None:
    workspace_id = review.head.workspace_id
    project_id = review.head.project_id
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        head = await uow.collaboration.get_head(workspace_id, project_id)
        assert head is not None
        tables = await uow.artifacts.list_by_type(workspace_id, TABLE_DATA.key)
        audits = await uow.security_audit.list_for_workspace(workspace_id, limit=20)
        successes = [
            event
            for event in audits
            if event.outcome is SecurityAuditOutcome.SUCCESS
            and event.operation != "collaboration.project.create"
        ]
        refusals = [
            event.error_code
            for event in audits
            if event.outcome is SecurityAuditOutcome.FAILURE
        ]
        assert refusals == list(failures)
        if accepted is None:
            assert head == review.head
            assert not tables
            assert not successes
        else:
            assert head == accepted.head
            assert head.collaboration_sequence == 1
            assert (
                await uow.collaboration.get_receipt(
                    workspace_id, project_id, accepted.receipt.command_id
                )
                == accepted.receipt
            )
            [table] = tables
            [origin] = head.document.origins
            assert isinstance(origin.value, ArtifactRef)
            assert origin.value.matches(table.ref())
            [success] = successes
            assert success.user_id == accepted.receipt.actor_user_id
            assert success.resource_id == str(project_id)
    async with database.engine.connect() as connection:
        count = await connection.scalar(
            select(func.count()).select_from(schema.project_command_receipts)
        )
        assert count == int(accepted is not None)


async def test_reviewer_can_register_only_a_valid_server_authored_binding(
    database: Database, review: Review
) -> None:
    registration = review.prepare(review.reviewer)
    with pytest.raises(CapabilityDeniedError):
        await review.edit(registration, uuid4(), actor=review.reviewer)
    assert registration.calls == 0
    await _check_rows(database, review, failures=("capability_denied",))

    accepted, command = await review.submit(registration)
    assert registration.calls == 1
    assert accepted.receipt.hmac_key_version == 3
    assert accepted.receipt.command_hmac == command_hmac_digest(
        key=HMAC_KEY,
        key_version=3,
        workspace_id=review.head.workspace_id,
        project_id=review.head.project_id,
        actor_user_id=review.reviewer.user_id,
        room_epoch=review.head.room_epoch,
        observed_sequence=0,
        commands=(command,),
    )
    await _check_rows(
        database, review, accepted=accepted, failures=("capability_denied",)
    )


async def test_personal_access_token_cannot_use_the_browser_review_write(
    database: Database, review: Review
) -> None:
    token = ActorContext(
        user_id=review.editor.user_id,
        credential_reference=f"pat:{uuid4()}",
        credential_workspace_id=review.head.workspace_id,
    )
    registration = review.prepare(token)
    with pytest.raises(CapabilityDeniedError):
        await review.submit(registration, actor=token)
    assert registration.calls == 0
    await _check_rows(database, review, failures=("capability_denied",))


async def test_handback_validates_the_old_origin_before_registering_the_new_table(
    database: Database, review: Review
) -> None:
    first = review.prepare(review.editor)
    submitted = await review.edit(first, uuid4())
    head = submitted.head
    [prior] = head.document.origins
    handback = review.prepare(review.editor)
    handback.artifact.metadata["derived_from_artifact_id"] = str(first.artifact.id)
    updated = prior.model_copy(update={"value": handback.artifact.ref()})

    async def write(expected: CanvasOrigin) -> CommandSubmission:
        return await review.service.submit_commands(
            actor=review.editor,
            workspace_id=head.workspace_id,
            project_id=head.project_id,
            command_id=uuid4(),
            observed_sequence=head.collaboration_sequence,
            observed_room_epoch=head.room_epoch,
            commands=(UpdateOriginCommand(origin=updated, expected_origin=expected),),
            require_exact_sequence=True,
            register_artifact=handback,
        )

    with pytest.raises(CollaborationCommandRejectedError):
        await write(updated)
    assert handback.calls == 0
    await _check_rows(database, review, accepted=submitted)

    accepted = await write(prior)
    assert handback.calls == 1
    assert accepted.head.collaboration_sequence == 2
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        current = await uow.collaboration.get_head(head.workspace_id, head.project_id)
        assert current is not None
        assert current.document.origins == (updated,)
        assert (
            await uow.collaboration.get_receipt(
                head.workspace_id, head.project_id, accepted.receipt.command_id
            )
            == accepted.receipt
        )
        tables = await uow.artifacts.list_by_type(head.workspace_id, TABLE_DATA.key)
        assert {table.id for table in tables} == {
            first.artifact.id,
            handback.artifact.id,
        }


async def test_rejection_commits_only_the_audit_after_rolling_back_pending_writes(
    database: Database, review: Review, monkeypatch: pytest.MonkeyPatch
) -> None:
    pending = review.prepare(review.editor)
    registration = review.prepare(review.reviewer)
    enter = SqlAlchemyUnitOfWork.__aenter__
    opened: list[SqlAlchemyUnitOfWork] = []

    async def with_pending_artifact(uow: SqlAlchemyUnitOfWork) -> SqlAlchemyUnitOfWork:
        await enter(uow)
        opened.append(uow)
        if len(opened) == 1:
            await pending(uow)
        return uow

    with monkeypatch.context() as patched:
        patched.setattr(SqlAlchemyUnitOfWork, "__aenter__", with_pending_artifact)
        with pytest.raises(CollaborationCommandRejectedError, match="cannot accept"):
            await review.submit(registration, node_id="missing")
    assert pending.calls == 1
    assert registration.calls == 0
    assert len(opened) == 2 and opened[0] is not opened[1]
    await _check_rows(database, review, failures=("invalid_review_target",))


@pytest.mark.parametrize("human", [True, False])
async def test_failure_after_staging_rolls_back_table_head_receipt_and_audit(
    database: Database, review: Review, monkeypatch: pytest.MonkeyPatch, human: bool
) -> None:
    registration = review.prepare(review.reviewer if human else review.editor)
    artifact_id = registration.artifact.id

    async def fail_commit(uow: SqlAlchemyUnitOfWork) -> None:
        head = await uow.collaboration.get_head(
            review.head.workspace_id, review.head.project_id
        )
        assert head is not None and head.collaboration_sequence == 1
        assert await uow.artifacts.get(head.workspace_id, artifact_id) is not None
        audit = await uow.security_audit.list_for_workspace(head.workspace_id, limit=10)
        assert len(audit) == 2
        raise RuntimeError("late commit failure")

    monkeypatch.setattr(SqlAlchemyUnitOfWork, "commit", fail_commit)
    with pytest.raises(RuntimeError, match="late commit failure"):
        if human:
            await review.submit(registration)
        else:
            await review.edit(registration, uuid4())
    assert registration.calls == 1
    await _check_rows(database, review)


@pytest.mark.parametrize("database", ["sqlite"], indirect=True)
async def test_sqlite_head_lock_also_serializes_writers_without_membership_lock(
    database: Database, review: Review
) -> None:
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert (
            await uow.collaboration.lock_head(
                review.head.workspace_id, review.head.project_id
            )
            == review.head
        )
        async with database.engine.connect() as competitor:
            await competitor.exec_driver_sql("PRAGMA busy_timeout=0")
            with pytest.raises(OperationalError, match="database is locked"):
                await competitor.exec_driver_sql("BEGIN IMMEDIATE")


def _synchronize_writers(monkeypatch: pytest.MonkeyPatch) -> None:
    # Workspace authorization itself takes the first writer lock.
    barrier = asyncio.Barrier(2)
    lock = SqlIdentityRepository.lock_workspace_for_membership_mutation

    async def lock_together(
        repository: SqlIdentityRepository, workspace_id: UUID
    ) -> Workspace | None:
        await barrier.wait()
        return await lock(repository, workspace_id)

    monkeypatch.setattr(
        SqlIdentityRepository, "lock_workspace_for_membership_mutation", lock_together
    )


async def test_concurrent_editor_retry_registers_once_and_replays_the_receipt(
    database: Database, review: Review, monkeypatch: pytest.MonkeyPatch
) -> None:
    registration = review.prepare(review.editor)
    command_id = uuid4()
    with monkeypatch.context() as patched:
        _synchronize_writers(patched)
        outcomes = await asyncio.gather(
            review.edit(registration, command_id), review.edit(registration, command_id)
        )
    assert {result.receipt.outcome for result in outcomes} == {
        CommandReceiptOutcome.ACCEPTED,
        CommandReceiptOutcome.IDEMPOTENT_REPLAY,
    }
    assert registration.calls == 1
    accepted = next(
        result
        for result in outcomes
        if result.receipt.outcome is CommandReceiptOutcome.ACCEPTED
    )
    changed = review.prepare(review.editor)
    with pytest.raises(CollaborationIdempotencyMismatchError):
        await review.edit(changed, command_id)
    assert changed.calls == 0
    await _check_rows(
        database, review, accepted=accepted, failures=("idempotency_mismatch",)
    )


async def test_concurrent_review_and_editor_cannot_both_advance_the_same_head(
    database: Database, review: Review, monkeypatch: pytest.MonkeyPatch
) -> None:
    human = review.prepare(review.reviewer)
    editor = review.prepare(review.editor)
    _synchronize_writers(monkeypatch)
    outcomes = await asyncio.gather(
        review.submit(human), review.edit(editor, uuid4()), return_exceptions=True
    )
    accepted: list[CommandSubmission] = []
    conflicts: list[CollaborationHeadConflictError] = []
    for outcome in outcomes:
        if isinstance(outcome, CollaborationHeadConflictError):
            conflicts.append(outcome)
        elif isinstance(outcome, BaseException):
            raise outcome
        elif isinstance(outcome, CommandSubmission):
            accepted.append(outcome)
        else:
            accepted.append(outcome[0])
    assert len(conflicts) == len(accepted) == 1
    assert human.calls + editor.calls == 1
    await _check_rows(database, review, accepted=accepted[0], failures=("head_moved",))


async def test_mismatched_registration_rolls_back(
    database: Database, review: Review
) -> None:
    planned = review.prepare(review.reviewer)
    different = review.prepare(review.reviewer)
    with pytest.raises(ValueError, match="does not match"):
        _ = await review.service.submit_review_decisions(
            actor=review.reviewer,
            workspace_id=review.head.workspace_id,
            project_id=review.head.project_id,
            node_id="review",
            observed_sequence=review.head.collaboration_sequence,
            observed_room_epoch=review.head.room_epoch,
            artifact=planned.artifact,
            register_artifact=different,
        )
    assert different.calls == 1
    await _check_rows(database, review)


async def test_a_registered_table_may_arrive_as_an_item_of_a_list(
    database: Database, review: Review
) -> None:
    registration = review.prepare(review.editor)
    tables = ArtifactRefSequence.from_key(
        key=TABLE_DATA.key, item_refs=[registration.artifact.ref()]
    )
    origin = CanvasOrigin(id="tables", to_node="review", to_port="tables", value=tables)

    submitted = await review.service.submit_commands(
        actor=review.editor,
        workspace_id=review.head.workspace_id,
        project_id=review.head.project_id,
        command_id=uuid4(),
        observed_sequence=review.head.collaboration_sequence,
        observed_room_epoch=review.head.room_epoch,
        commands=(AddOriginCommand(origin=origin),),
        register_artifact=registration,
    )

    assert registration.calls == 1
    assert submitted.head.document.origins == (origin,)
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        stored = await uow.artifacts.get(
            review.head.workspace_id, registration.artifact.id
        )
    assert stored is not None
