"""Authorization, the transaction boundary and the audit of every refusal.

A refusal is raised as :class:`Rejected` inside :meth:`CollaborationGuard.transaction`.
The refused transaction rolls back first; only then is the refusal's audit event
committed on its own, and the original error re-raised to the caller.
"""

from collections.abc import AsyncIterator, Callable, Sequence
from contextlib import asynccontextmanager
from uuid import UUID

from grafy_core.application.identity.authorization import authorize_workspace
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CollaborationHeadConflictError,
    CollaborationUncheckpointedError,
    NotFoundError,
    UserDisabledError,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
)
from grafy_core.domain.projects import Project
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.collaboration import CollaborationUnitOfWorkPort


class Rejected(Exception):
    """Carry a refusal past rollback so its audit can commit independently."""

    def __init__(self, reason: Exception, event: SecurityAuditEvent) -> None:
        super().__init__(event.error_code)
        self.reason = reason
        self.event = event


class CollaborationGuard:
    """Opens the unit of work every collaboration operation runs in."""

    def __init__(self, uow_factory: Callable[[], CollaborationUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[CollaborationUnitOfWorkPort]:
        try:
            async with self._uow_factory() as uow:
                yield uow
        except Rejected as rejection:
            # The refused transaction has rolled back and released its locks.
            # Only the refusal may survive, never other pending writes.
            async with self._uow_factory() as uow:
                await uow.security_audit.add(rejection.event)
                await uow.commit()
            raise rejection.reason from None


async def authorize(
    uow: CollaborationUnitOfWorkPort,
    *,
    actor: ActorContext,
    workspace_id: UUID,
    capability: WorkspaceCapability,
    operation: str,
    resource_id: str | None,
) -> WorkspaceAccess:
    try:
        return await authorize_workspace(
            uow.identity,
            actor=actor,
            workspace_id=workspace_id,
            capability=capability,
        )
    except (UserDisabledError, NotFoundError, CapabilityDeniedError) as exc:
        raise reject(
            exc,
            actor=actor,
            workspace_id=workspace_id,
            operation=operation,
            error_code=_rejection_code(exc),
            resource_id=resource_id,
        ) from exc


async def authorize_pair(
    uow: CollaborationUnitOfWorkPort,
    *,
    actor: ActorContext,
    requirements: Sequence[tuple[UUID, WorkspaceCapability]],
    operation: str,
    resource_id: str | None,
) -> None:
    """Authorize both ends of a copy in a stable order, so they cannot deadlock."""

    for workspace_id, capability in sorted(
        requirements, key=lambda requirement: str(requirement[0])
    ):
        await authorize(
            uow,
            actor=actor,
            workspace_id=workspace_id,
            capability=capability,
            operation=operation,
            resource_id=resource_id,
        )


async def project_or_raise(
    uow: CollaborationUnitOfWorkPort,
    workspace_id: UUID,
    project_id: UUID,
) -> Project:
    """Tenancy before anything else: this Workspace has no such Project."""

    project = await uow.projects.get(workspace_id, project_id)
    if project is None:
        raise NotFoundError("Project", str(project_id))
    return project


def head_moved(
    *,
    actor: ActorContext,
    workspace_id: UUID,
    project_id: UUID,
    head: ProjectHead,
    expected_sequence: int,
) -> Rejected:
    return reject(
        CollaborationHeadConflictError(
            workspace_id=workspace_id,
            graph_id=project_id,
            expected_sequence=expected_sequence,
            actual_sequence=head.collaboration_sequence,
            room_epoch=head.room_epoch,
        ),
        actor=actor,
        workspace_id=workspace_id,
        operation="collaboration.head.conflict",
        error_code="head_moved",
        resource_id=str(project_id),
    )


def uncheckpointed(
    *,
    actor: ActorContext,
    workspace_id: UUID,
    project_id: UUID,
    head: ProjectHead,
) -> Rejected:
    return reject(
        CollaborationUncheckpointedError(
            workspace_id=workspace_id,
            graph_id=project_id,
            head_sequence=head.collaboration_sequence,
            checkpoint_sequence=head.checkpoint_sequence,
        ),
        actor=actor,
        workspace_id=workspace_id,
        operation="collaboration.head.uncheckpointed",
        error_code="uncheckpointed_head",
        resource_id=str(project_id),
    )


def reject(
    reason: Exception,
    *,
    actor: ActorContext,
    workspace_id: UUID,
    operation: str,
    error_code: str,
    resource_id: str | None,
) -> Rejected:
    return Rejected(
        reason,
        _audit_event(
            actor=actor,
            workspace_id=workspace_id,
            operation=operation,
            outcome=SecurityAuditOutcome.FAILURE,
            resource_id=resource_id,
            error_code=error_code,
        ),
    )


async def record_success(
    uow: CollaborationUnitOfWorkPort,
    *,
    actor: ActorContext,
    workspace_id: UUID,
    operation: str,
    resource_id: str,
) -> None:
    await uow.security_audit.add(
        _audit_event(
            actor=actor,
            workspace_id=workspace_id,
            operation=operation,
            outcome=SecurityAuditOutcome.SUCCESS,
            resource_id=resource_id,
        )
    )


def _audit_event(
    *,
    actor: ActorContext,
    workspace_id: UUID,
    operation: str,
    outcome: SecurityAuditOutcome,
    resource_id: str | None,
    error_code: str | None = None,
) -> SecurityAuditEvent:
    """Metadata-only: never a command body, a config value or a secret."""

    return SecurityAuditEvent(
        actor_kind=SecurityAuditActorKind.AUTHENTICATED,
        user_id=actor.user_id,
        credential_reference=actor.credential_reference,
        workspace_id=workspace_id,
        operation=operation,
        outcome=outcome,
        resource_type="project",
        resource_id=resource_id,
        error_code=error_code,
    )


def _rejection_code(exc: Exception) -> str:
    if isinstance(exc, UserDisabledError):
        return "disabled_user"
    if isinstance(exc, NotFoundError):
        return "not_found"
    return "capability_denied"
