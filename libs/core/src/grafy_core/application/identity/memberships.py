"""Workspace membership reads, role changes and removal."""

from collections.abc import Callable
from dataclasses import dataclass
from uuid import UUID

from grafy_core.application.identity.authorization import (
    authorize_workspace,
    require_active_user,
    require_membership,
    require_workspace_owner,
)
from grafy_core.application.identity.tokens import (
    revoke_workspace_pats_exceeding_capabilities,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import (
    ActorContext,
    User,
    Workspace,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
    ensure_last_owner_can_change,
)
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort


@dataclass(frozen=True, slots=True)
class WorkspaceMemberResult:
    user: User
    membership: WorkspaceMembership


class WorkspaceMemberships:
    """Membership workflows; each method owns and commits its own transaction."""

    def __init__(self, uow_factory: Callable[[], IdentityUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        async with self._uow_factory() as uow:
            return await authorize_workspace(
                uow.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=capability,
            )

    async def list_workspaces(
        self, *, actor: ActorContext
    ) -> list[tuple[Workspace, WorkspaceMembership]]:
        async with self._uow_factory() as uow:
            await require_active_user(uow, actor.user_id)
            return await uow.identity.list_active_workspaces(actor.user_id)

    async def list_members(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[tuple[User, WorkspaceMembership]]:
        async with self._uow_factory() as uow:
            await require_workspace_owner(
                uow,
                actor=actor,
                workspace_id=workspace_id,
            )
            return await uow.identity.list_members_with_users(workspace_id)

    async def change_role(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        user_id: UUID,
        role: WorkspaceRole,
        can_submit_decisions: bool | None = None,
    ) -> WorkspaceMemberResult:
        role = WorkspaceRole(role)
        async with self._uow_factory() as uow:
            workspace = await uow.identity.lock_workspace_for_membership_mutation(
                workspace_id
            )
            if workspace is None:
                raise NotFoundError("Workspace", str(workspace_id))
            await require_workspace_owner(
                uow,
                actor=actor,
                workspace_id=workspace_id,
            )
            membership = await require_membership(
                uow,
                workspace_id=workspace_id,
                user_id=user_id,
            )
            user = await uow.identity.get_user(user_id)
            if user is None:
                raise NotFoundError("User", str(user_id))
            memberships = await uow.identity.list_memberships(workspace_id)
            ensure_last_owner_can_change(
                workspace=workspace,
                memberships=memberships,
                target=membership,
                replacement_role=role,
            )
            membership.change_role(role, can_submit_decisions=can_submit_decisions)
            await revoke_workspace_pats_exceeding_capabilities(
                uow,
                actor=actor,
                user_id=user_id,
                workspace_id=workspace_id,
                remaining_capabilities=membership.capabilities,
            )
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="workspace.membership.role_change",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=workspace_id,
                    resource_type="user",
                    resource_id=str(user_id),
                )
            )
            await uow.commit()
        return WorkspaceMemberResult(user, membership)

    async def remove(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        user_id: UUID,
    ) -> WorkspaceMembership:
        async with self._uow_factory() as uow:
            workspace = await uow.identity.lock_workspace_for_membership_mutation(
                workspace_id
            )
            if workspace is None:
                raise NotFoundError("Workspace", str(workspace_id))
            await require_workspace_owner(
                uow,
                actor=actor,
                workspace_id=workspace_id,
            )
            membership = await require_membership(
                uow,
                workspace_id=workspace_id,
                user_id=user_id,
            )
            memberships = await uow.identity.list_memberships(workspace_id)
            ensure_last_owner_can_change(
                workspace=workspace,
                memberships=memberships,
                target=membership,
                removing=True,
            )
            membership.revoke()
            await revoke_workspace_pats_exceeding_capabilities(
                uow,
                actor=actor,
                user_id=user_id,
                workspace_id=workspace_id,
                remaining_capabilities=membership.capabilities,
            )
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="workspace.membership.remove",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=workspace_id,
                    resource_type="user",
                    resource_id=str(user_id),
                )
            )
            await uow.commit()
        return membership
