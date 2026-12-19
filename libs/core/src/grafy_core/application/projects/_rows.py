"""Row lookups and the audit record the Project operations share.

Each helper stages work inside a unit of work it borrows; the operation that opened
the unit of work commits it.
"""

from uuid import UUID

from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import ActorContext
from grafy_core.domain.projects import Project, ProjectOrganization, UserProjectState
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.projects import ProjectUnitOfWorkPort


async def project_or_raise(
    uow: ProjectUnitOfWorkPort,
    workspace_id: UUID,
    project_id: UUID,
) -> Project:
    project = await uow.projects.get(workspace_id, project_id)
    if project is None:
        raise NotFoundError("Project", str(project_id))
    return project


async def organization_or_new(
    uow: ProjectUnitOfWorkPort,
    *,
    workspace_id: UUID,
    project_id: UUID,
) -> ProjectOrganization:
    organization = await uow.projects.get_organization(
        workspace_id=workspace_id,
        project_id=project_id,
    )
    if organization is None:
        organization = ProjectOrganization(
            workspace_id=workspace_id,
            project_id=project_id,
        )
    return organization


async def user_state_or_new(
    uow: ProjectUnitOfWorkPort,
    *,
    workspace_id: UUID,
    project_id: UUID,
    user_id: UUID,
) -> UserProjectState:
    state = await uow.projects.get_user_state(
        workspace_id=workspace_id,
        project_id=project_id,
        user_id=user_id,
    )
    if state is None:
        state = UserProjectState(
            workspace_id=workspace_id,
            project_id=project_id,
            user_id=user_id,
        )
    return state


async def audit_project_change(
    uow: ProjectUnitOfWorkPort,
    *,
    actor: ActorContext,
    workspace_id: UUID,
    operation: str,
    resource_id: str,
) -> None:
    """Metadata-only shared state changed, so the shared change is auditable."""

    await uow.security_audit.add(
        SecurityAuditEvent(
            actor_kind=SecurityAuditActorKind.AUTHENTICATED,
            user_id=actor.user_id,
            credential_reference=actor.credential_reference,
            workspace_id=workspace_id,
            operation=operation,
            outcome=SecurityAuditOutcome.SUCCESS,
            resource_type="project",
            resource_id=resource_id,
        )
    )
