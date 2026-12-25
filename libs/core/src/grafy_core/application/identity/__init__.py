"""Identity, workspace membership, invitation, PAT and operator workflows."""

from collections.abc import Callable, Sequence
from uuid import UUID

from grafy_core.application.identity.administration import UserAdministration
from grafy_core.application.identity.invitations import (
    WorkspaceInvitationAcceptance,
    WorkspaceInvitations,
)
from grafy_core.application.identity.memberships import (
    WorkspaceMemberResult,
    WorkspaceMemberships,
)
from grafy_core.application.identity.provisioning import WorkspaceProvisioning
from grafy_core.application.identity.tokens import PersonalAccessTokens
from grafy_core.domain.identity import (
    ActorContext,
    IdentityProvisioningResult,
    OidcDomainWorkspaceGrant,
    PersonalAccessToken,
    User,
    Workspace,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceInvitation,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort


class IdentityService:
    """Application-owned identity, workspace, and membership workflows."""

    def __init__(
        self,
        uow_factory: Callable[[], IdentityUnitOfWorkPort],
        domain_workspace_grants: Sequence[OidcDomainWorkspaceGrant] = (),
        operator_emails: Sequence[str] = (),
        *,
        default_workspace_pack_slugs: Sequence[str] = (),
    ) -> None:
        self._tokens = PersonalAccessTokens(uow_factory)
        self._memberships = WorkspaceMemberships(uow_factory)
        self._invitations = WorkspaceInvitations(uow_factory)
        self._provisioning = WorkspaceProvisioning(
            uow_factory,
            domain_workspace_grants=domain_workspace_grants,
            default_workspace_pack_slugs=default_workspace_pack_slugs,
        )
        self._administration = UserAdministration(
            uow_factory,
            operator_emails=operator_emails,
        )

    # Personal access tokens

    async def authenticate_personal_access_token(
        self,
        *,
        public_prefix: str,
        secret_digest: bytes,
        required_capability: WorkspaceCapability | None = None,
    ) -> WorkspacePatPrincipal:
        return await self._tokens.authenticate(
            public_prefix=public_prefix,
            secret_digest=secret_digest,
            required_capability=required_capability,
        )

    async def create_personal_access_token(
        self,
        *,
        actor: ActorContext,
        token: PersonalAccessToken,
    ) -> PersonalAccessToken:
        return await self._tokens.create(actor=actor, token=token)

    async def list_personal_access_tokens(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[PersonalAccessToken]:
        return await self._tokens.list_for_workspace(
            actor=actor,
            workspace_id=workspace_id,
        )

    async def revoke_personal_access_token(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        token_id: UUID,
    ) -> PersonalAccessToken:
        return await self._tokens.revoke(
            actor=actor,
            workspace_id=workspace_id,
            token_id=token_id,
        )

    # Memberships and authorization

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        return await self._memberships.authorize(
            actor=actor,
            workspace_id=workspace_id,
            capability=capability,
        )

    async def list_workspaces(
        self, *, actor: ActorContext
    ) -> list[tuple[Workspace, WorkspaceMembership]]:
        return await self._memberships.list_workspaces(actor=actor)

    async def list_members(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[tuple[User, WorkspaceMembership]]:
        return await self._memberships.list_members(
            actor=actor,
            workspace_id=workspace_id,
        )

    async def change_member_role(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        user_id: UUID,
        role: WorkspaceRole,
        can_submit_decisions: bool | None = None,
    ) -> WorkspaceMemberResult:
        return await self._memberships.change_role(
            actor=actor,
            workspace_id=workspace_id,
            user_id=user_id,
            role=role,
            can_submit_decisions=can_submit_decisions,
        )

    async def remove_member(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        user_id: UUID,
    ) -> WorkspaceMembership:
        return await self._memberships.remove(
            actor=actor,
            workspace_id=workspace_id,
            user_id=user_id,
        )

    # Invitations

    async def resolve_workspace_invitation_candidate(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        email: str,
    ) -> User:
        return await self._invitations.resolve_candidate(
            actor=actor,
            workspace_id=workspace_id,
            email=email,
        )

    async def create_workspace_invitation(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        email: str,
        role: WorkspaceRole,
        expected_user_id: UUID | None = None,
    ) -> tuple[WorkspaceInvitation, User]:
        return await self._invitations.create(
            actor=actor,
            workspace_id=workspace_id,
            email=email,
            role=role,
            expected_user_id=expected_user_id,
        )

    async def list_workspace_invitations(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[tuple[WorkspaceInvitation, User]]:
        return await self._invitations.list_for_workspace(
            actor=actor,
            workspace_id=workspace_id,
        )

    async def list_my_workspace_invitations(
        self,
        *,
        actor: ActorContext,
    ) -> list[tuple[WorkspaceInvitation, Workspace, User]]:
        return await self._invitations.list_for_invitee(actor=actor)

    async def accept_workspace_invitation(
        self,
        *,
        actor: ActorContext,
        invitation_id: UUID,
    ) -> WorkspaceInvitationAcceptance:
        return await self._invitations.accept(
            actor=actor,
            invitation_id=invitation_id,
        )

    async def decline_workspace_invitation(
        self,
        *,
        actor: ActorContext,
        invitation_id: UUID,
    ) -> WorkspaceInvitation:
        return await self._invitations.decline(
            actor=actor,
            invitation_id=invitation_id,
        )

    async def cancel_workspace_invitation(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        invitation_id: UUID,
    ) -> WorkspaceInvitation:
        return await self._invitations.cancel(
            actor=actor,
            workspace_id=workspace_id,
            invitation_id=invitation_id,
        )

    # Provisioning

    async def provision_oidc_identity(
        self,
        *,
        issuer: str,
        subject: str,
        email: str | None,
        display_name: str | None,
        email_verified: bool = False,
    ) -> IdentityProvisioningResult:
        """Provision or refresh one validated OIDC identity atomically."""
        return await self._provisioning.provision_oidc_identity(
            issuer=issuer,
            subject=subject,
            email=email,
            display_name=display_name,
            email_verified=email_verified,
        )

    async def create_shared_workspace(
        self,
        *,
        actor: ActorContext,
        slug: str,
        name: str,
    ) -> Workspace:
        return await self._provisioning.create_shared_workspace(
            actor=actor,
            slug=slug,
            name=name,
        )

    # Operator user administration

    async def get_user_for_operator(
        self,
        *,
        actor: ActorContext,
        user_id: UUID,
    ) -> User:
        return await self._administration.get_user_for_operator(
            actor=actor,
            user_id=user_id,
        )

    async def disable_user(
        self,
        *,
        user_id: UUID,
        actor: ActorContext | None = None,
    ) -> User:
        """Deactivate a user and revoke every session and token they hold.

        Without an `actor` this is a system action. With one, the actor must be a
        deployment operator other than the user being disabled, and the audit
        trail names them.
        """
        return await self._administration.disable_user(user_id=user_id, actor=actor)

    async def enable_user(self, *, actor: ActorContext, user_id: UUID) -> User:
        """Re-activate a disabled user; the way back from `disable_user`.

        Sessions and tokens revoked by the disable stay revoked, so the user signs
        in again and issues new tokens.
        """
        return await self._administration.enable_user(actor=actor, user_id=user_id)

    async def is_operator(self, actor: ActorContext) -> bool:
        """Whether ``actor`` holds deployment-operator authority right now."""
        return await self._administration.is_operator(actor)
