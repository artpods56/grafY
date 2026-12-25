"""Shared-workspace invitations: issue, list, accept, decline, cancel and expire."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from grafy_core.application.identity.authorization import (
    require_active_user,
    require_workspace_owner,
)
from grafy_core.domain.errors import (
    IdentityInvariantError,
    InvitationRecipientChangedError,
    NotFoundError,
)
from grafy_core.domain.identity import (
    ActorContext,
    User,
    Workspace,
    WorkspaceInvitation,
    WorkspaceInvitationStatus,
    WorkspaceKind,
    WorkspaceMembership,
    WorkspaceRole,
    normalize_user_email,
)
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort

INVITATION_LIFETIME = timedelta(days=7)


@dataclass(frozen=True, slots=True)
class WorkspaceInvitationAcceptance:
    invitation: WorkspaceInvitation
    workspace: Workspace
    membership: WorkspaceMembership


class WorkspaceInvitations:
    """Invitation workflows; each method owns and commits its own transaction."""

    def __init__(self, uow_factory: Callable[[], IdentityUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def resolve_candidate(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        email: str,
    ) -> User:
        async with self._uow_factory() as uow:
            await _require_shared_workspace_for_invitation(
                uow,
                actor=actor,
                workspace_id=workspace_id,
            )
            invitee = await _find_verified_user(uow, email)
            await _require_not_a_member(
                uow, workspace_id=workspace_id, user_id=invitee.id
            )
            return invitee

    async def create(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        email: str,
        role: WorkspaceRole,
        expected_user_id: UUID | None = None,
    ) -> tuple[WorkspaceInvitation, User]:
        """Invite the account that holds the verified address now.

        A caller that confirmed a person with `resolve_candidate` passes their id
        as `expected_user_id`: a verified address can move to another account in
        between, and nothing is created for anyone else.
        """
        now = datetime.now(UTC)
        async with self._uow_factory() as uow:
            await _require_shared_workspace_for_invitation(
                uow,
                actor=actor,
                workspace_id=workspace_id,
            )
            await _expire_due_invitations(
                uow,
                await uow.identity.list_workspace_invitations(workspace_id),
                now=now,
            )
            invitee = await _find_verified_user(uow, email)
            if expected_user_id is not None and invitee.id != expected_user_id:
                raise InvitationRecipientChangedError(
                    "Invitation recipient no longer matches the confirmed user"
                )
            await _require_not_a_member(
                uow, workspace_id=workspace_id, user_id=invitee.id
            )
            invitations = await uow.identity.list_workspace_invitations(workspace_id)
            for existing in invitations:
                if (
                    existing.invitee_user_id == invitee.id
                    and existing.status is WorkspaceInvitationStatus.PENDING
                ):
                    raise IdentityInvariantError(
                        "A pending invitation already exists for this recipient"
                    )
            invitation = WorkspaceInvitation(
                workspace_id=workspace_id,
                invitee_user_id=invitee.id,
                invited_by_user_id=actor.user_id,
                role=WorkspaceRole(role),
                created_at=now,
                updated_at=now,
                expires_at=now + INVITATION_LIFETIME,
            )
            await uow.identity.add_workspace_invitation(invitation)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="workspace.invitation.create",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=workspace_id,
                    resource_type="workspace_invitation",
                    resource_id=str(invitation.id),
                )
            )
            await uow.commit()
            return invitation, invitee

    async def list_for_workspace(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[tuple[WorkspaceInvitation, User]]:
        now = datetime.now(UTC)
        async with self._uow_factory() as uow:
            await require_workspace_owner(
                uow,
                actor=actor,
                workspace_id=workspace_id,
            )
            invitations = await uow.identity.list_workspace_invitations(workspace_id)
            expired = await _expire_due_invitations(uow, invitations, now=now)
            if expired:
                await uow.commit()
            rows: list[tuple[WorkspaceInvitation, User]] = []
            for invitation in invitations:
                if invitation.status is not WorkspaceInvitationStatus.PENDING:
                    continue
                invitee = await uow.identity.get_user(invitation.invitee_user_id)
                if invitee is not None:
                    rows.append((invitation, invitee))
            return rows

    async def list_for_invitee(
        self,
        *,
        actor: ActorContext,
    ) -> list[tuple[WorkspaceInvitation, Workspace, User]]:
        now = datetime.now(UTC)
        async with self._uow_factory() as uow:
            await require_active_user(uow, actor.user_id)
            invitations = await uow.identity.list_workspace_invitations_for_user(
                actor.user_id
            )
            expired = await _expire_due_invitations(uow, invitations, now=now)
            if expired:
                await uow.commit()
            rows: list[tuple[WorkspaceInvitation, Workspace, User]] = []
            for invitation in invitations:
                if invitation.status is not WorkspaceInvitationStatus.PENDING:
                    continue
                workspace = await uow.identity.get_workspace(invitation.workspace_id)
                inviter = await uow.identity.get_user(invitation.invited_by_user_id)
                if workspace is not None and inviter is not None:
                    rows.append((invitation, workspace, inviter))
            return rows

    async def accept(
        self,
        *,
        actor: ActorContext,
        invitation_id: UUID,
    ) -> WorkspaceInvitationAcceptance:
        now = datetime.now(UTC)
        async with self._uow_factory() as uow:
            await require_active_user(uow, actor.user_id)
            invitation = await uow.identity.get_workspace_invitation(invitation_id)
            if invitation is None or invitation.invitee_user_id != actor.user_id:
                raise NotFoundError("Workspace invitation", str(invitation_id))
            workspace = await uow.identity.lock_workspace_for_membership_mutation(
                invitation.workspace_id
            )
            if workspace is None:
                raise NotFoundError("Workspace", str(invitation.workspace_id))
            if invitation.expire_if_due(now=now):
                await _audit_invitation_expiry(uow, invitation)
                await uow.commit()
                raise IdentityInvariantError("Workspace invitation has expired")
            if invitation.status is not WorkspaceInvitationStatus.PENDING:
                raise IdentityInvariantError(
                    "Workspace invitation is no longer pending"
                )
            membership = await uow.identity.get_membership(
                workspace_id=invitation.workspace_id,
                user_id=actor.user_id,
            )
            if membership is None:
                membership = WorkspaceMembership(
                    workspace_id=invitation.workspace_id,
                    user_id=actor.user_id,
                    role=invitation.role,
                )
                await uow.identity.add_membership(membership)
            elif membership.is_active:
                raise IdentityInvariantError("User is already a workspace member")
            else:
                membership.reactivate(role=invitation.role, updated_at=now)
            invitation.accept(accepted_at=now)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="workspace.invitation.accept",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=invitation.workspace_id,
                    resource_type="workspace_invitation",
                    resource_id=str(invitation.id),
                )
            )
            await uow.commit()
            return WorkspaceInvitationAcceptance(invitation, workspace, membership)

    async def decline(
        self,
        *,
        actor: ActorContext,
        invitation_id: UUID,
    ) -> WorkspaceInvitation:
        now = datetime.now(UTC)
        async with self._uow_factory() as uow:
            await require_active_user(uow, actor.user_id)
            invitation = await uow.identity.get_workspace_invitation(invitation_id)
            if invitation is None or invitation.invitee_user_id != actor.user_id:
                raise NotFoundError("Workspace invitation", str(invitation_id))
            await uow.identity.lock_workspace_for_membership_mutation(
                invitation.workspace_id
            )
            if invitation.expire_if_due(now=now):
                await _audit_invitation_expiry(uow, invitation)
                await uow.commit()
                raise IdentityInvariantError("Workspace invitation has expired")
            invitation.decline(declined_at=now)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="workspace.invitation.decline",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=invitation.workspace_id,
                    resource_type="workspace_invitation",
                    resource_id=str(invitation.id),
                )
            )
            await uow.commit()
            return invitation

    async def cancel(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        invitation_id: UUID,
    ) -> WorkspaceInvitation:
        now = datetime.now(UTC)
        async with self._uow_factory() as uow:
            await require_workspace_owner(
                uow,
                actor=actor,
                workspace_id=workspace_id,
            )
            invitation = await uow.identity.get_workspace_invitation(invitation_id)
            if invitation is None or invitation.workspace_id != workspace_id:
                raise NotFoundError("Workspace invitation", str(invitation_id))
            if invitation.expire_if_due(now=now):
                await _audit_invitation_expiry(uow, invitation)
                await uow.commit()
                raise IdentityInvariantError("Workspace invitation has expired")
            invitation.cancel(cancelled_at=now)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="workspace.invitation.cancel",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=workspace_id,
                    resource_type="workspace_invitation",
                    resource_id=str(invitation.id),
                )
            )
            await uow.commit()
            return invitation


async def _require_shared_workspace_for_invitation(
    uow: IdentityUnitOfWorkPort,
    *,
    actor: ActorContext,
    workspace_id: UUID,
) -> Workspace:
    workspace = await uow.identity.lock_workspace_for_membership_mutation(workspace_id)
    if workspace is None:
        raise NotFoundError("Workspace", str(workspace_id))
    await require_workspace_owner(uow, actor=actor, workspace_id=workspace_id)
    if workspace.kind is not WorkspaceKind.SHARED:
        raise IdentityInvariantError("Personal workspace cannot accept invitations")
    return workspace


async def _find_verified_user(uow: IdentityUnitOfWorkPort, email: str) -> User:
    candidates = await uow.identity.find_active_users_by_verified_email(
        normalize_user_email(email)
    )
    if len(candidates) != 1:
        raise NotFoundError("Invitation recipient", "eligible")
    return candidates[0]


async def _require_not_a_member(
    uow: IdentityUnitOfWorkPort,
    *,
    workspace_id: UUID,
    user_id: UUID,
) -> None:
    membership = await uow.identity.get_membership(
        workspace_id=workspace_id,
        user_id=user_id,
    )
    if membership is not None and membership.is_active:
        raise IdentityInvariantError("User is already a workspace member")


async def _expire_due_invitations(
    uow: IdentityUnitOfWorkPort,
    invitations: Sequence[WorkspaceInvitation],
    *,
    now: datetime,
) -> int:
    expired = 0
    for invitation in invitations:
        if not invitation.expire_if_due(now=now):
            continue
        expired += 1
        await _audit_invitation_expiry(uow, invitation)
    return expired


async def _audit_invitation_expiry(
    uow: IdentityUnitOfWorkPort,
    invitation: WorkspaceInvitation,
) -> None:
    await uow.security_audit.add(
        SecurityAuditEvent(
            actor_kind=SecurityAuditActorKind.SYSTEM,
            operation="workspace.invitation.expire",
            outcome=SecurityAuditOutcome.SUCCESS,
            workspace_id=invitation.workspace_id,
            resource_type="workspace_invitation",
            resource_id=str(invitation.id),
        )
    )
