"""Checks that run inside a caller's identity transaction.

Each function reads through the given unit of work and raises instead of returning a
flag, so a workflow states its preconditions as a short list of awaited checks.
"""

from uuid import UUID

from grafy_core.domain.errors import (
    CapabilityDeniedError,
    NotFoundError,
    UserDisabledError,
)
from grafy_core.domain.identity import (
    ActorContext,
    User,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
)
from grafy_core.ports.identity import IdentityRepositoryPort, IdentityUnitOfWorkPort


async def authorize_workspace(
    identity: IdentityRepositoryPort,
    *,
    actor: ActorContext,
    workspace_id: UUID,
    capability: WorkspaceCapability,
) -> WorkspaceAccess:
    """Authorize workspace access through the caller's active transaction."""

    if (
        actor.credential_workspace_id is not None
        and actor.credential_workspace_id != workspace_id
    ):
        raise NotFoundError("Workspace", str(workspace_id))
    workspace = await identity.lock_workspace_for_membership_mutation(workspace_id)
    if workspace is None:
        raise NotFoundError("Workspace", str(workspace_id))
    user = await identity.get_user(actor.user_id)
    if user is None or not user.active:
        raise UserDisabledError(f"User {actor.user_id} is disabled")
    membership = await identity.get_membership(
        workspace_id=workspace_id,
        user_id=actor.user_id,
    )
    if membership is None or not membership.is_active:
        raise NotFoundError("Workspace", str(workspace_id))
    access = WorkspaceAccess(
        actor=actor,
        workspace_id=workspace_id,
        membership=membership,
    )
    access.require(capability)
    return access


async def require_user(uow: IdentityUnitOfWorkPort, user_id: UUID) -> User:
    user = await uow.identity.get_user(user_id)
    if user is None:
        raise NotFoundError("User", str(user_id))
    return user


async def require_active_user(uow: IdentityUnitOfWorkPort, user_id: UUID) -> User:
    user = await require_user(uow, user_id)
    if not user.active:
        raise UserDisabledError(f"User {user.id} is disabled")
    return user


async def require_membership(
    uow: IdentityUnitOfWorkPort,
    *,
    workspace_id: UUID,
    user_id: UUID,
) -> WorkspaceMembership:
    membership = await uow.identity.get_membership(
        workspace_id=workspace_id,
        user_id=user_id,
    )
    if membership is None or not membership.is_active:
        raise NotFoundError("Workspace membership", f"{workspace_id}/{user_id}")
    return membership


async def require_workspace_owner(
    uow: IdentityUnitOfWorkPort,
    *,
    actor: ActorContext,
    workspace_id: UUID,
) -> WorkspaceMembership:
    await require_active_user(uow, actor.user_id)
    membership = await require_membership(
        uow,
        workspace_id=workspace_id,
        user_id=actor.user_id,
    )
    if not membership.grants(WorkspaceCapability.MANAGE_MEMBERS):
        raise CapabilityDeniedError(
            capability=WorkspaceCapability.MANAGE_MEMBERS.value,
            workspace_id=workspace_id,
            user_id=actor.user_id,
        )
    return membership
