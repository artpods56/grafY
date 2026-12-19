"""OIDC identity provisioning and workspace creation."""

from collections.abc import Callable, Sequence

from grafy_core.application.identity.authorization import require_active_user
from grafy_core.domain.errors import IdentityInvariantError, UserDisabledError
from grafy_core.domain.identity import (
    ActorContext,
    IdentityProvisioningResult,
    OidcDomainWorkspaceGrant,
    OidcIdentity,
    User,
    Workspace,
    WorkspaceKind,
    WorkspaceMembership,
    WorkspaceRole,
    normalize_workspace_slug,
)
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort


class WorkspaceProvisioning:
    """Creates users, their personal workspace and shared workspaces.

    Every workspace created here starts with the deployment's default packs enabled,
    and an OIDC sign-in joins each shared workspace its email domain is granted.
    """

    def __init__(
        self,
        uow_factory: Callable[[], IdentityUnitOfWorkPort],
        *,
        domain_workspace_grants: Sequence[OidcDomainWorkspaceGrant],
        default_workspace_pack_slugs: Sequence[str],
    ) -> None:
        self._uow_factory = uow_factory
        self._domain_workspace_grants = tuple(domain_workspace_grants)
        self._default_workspace_pack_slugs = tuple(default_workspace_pack_slugs)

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
        async with self._uow_factory() as uow:
            identity = await uow.identity.get_oidc_identity(
                issuer=issuer,
                subject=subject,
            )
            if identity is not None:
                user = await uow.identity.get_user(identity.user_id)
                if user is None:
                    raise IdentityInvariantError(
                        f"OIDC identity {identity.id} references a missing user"
                    )
                if not user.active:
                    raise UserDisabledError(f"User {user.id} is disabled")
                user.update_profile(
                    email=email,
                    email_verified=email_verified,
                    display_name=display_name,
                )
                personal_workspace = await uow.identity.get_personal_workspace(user.id)
                if personal_workspace is None:
                    personal_workspace = Workspace.personal(owner_user_id=user.id)
                    await self._add_workspace(uow, personal_workspace)
                    await uow.identity.add_membership(
                        WorkspaceMembership(
                            workspace_id=personal_workspace.id,
                            user_id=user.id,
                            role=WorkspaceRole.OWNER,
                        )
                    )
                await self._ensure_domain_workspace_memberships(uow, user)
                await uow.commit()
                return IdentityProvisioningResult(
                    user=user,
                    personal_workspace=personal_workspace,
                )

            user = User(
                email=email,
                email_verified=email_verified,
                display_name=display_name,
            )
            identity = OidcIdentity(
                user_id=user.id,
                issuer=issuer,
                subject=subject,
            )
            personal_workspace = Workspace.personal(owner_user_id=user.id)
            personal_membership = WorkspaceMembership(
                workspace_id=personal_workspace.id,
                user_id=user.id,
                role=WorkspaceRole.OWNER,
            )
            await uow.identity.add_user(user)
            await uow.identity.add_oidc_identity(identity)
            await self._add_workspace(uow, personal_workspace)
            await uow.identity.add_membership(personal_membership)

            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.UNAUTHENTICATED,
                    operation="oidc.identity.provision",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=personal_workspace.id,
                    resource_type="user",
                    resource_id=str(user.id),
                )
            )
            await self._ensure_domain_workspace_memberships(uow, user)
            await uow.commit()
        return IdentityProvisioningResult(
            user=user,
            personal_workspace=personal_workspace,
        )

    async def create_shared_workspace(
        self,
        *,
        actor: ActorContext,
        slug: str,
        name: str,
    ) -> Workspace:
        normalized_slug = normalize_workspace_slug(slug)
        async with self._uow_factory() as uow:
            existing = (
                await uow.identity.lock_workspace_by_slug_for_membership_mutation(
                    normalized_slug
                )
            )
            if existing is not None:
                raise IdentityInvariantError("Workspace slug is already in use")
            await require_active_user(uow, actor.user_id)
            workspace = Workspace.shared(slug=normalized_slug, name=name)
            await self._add_workspace(uow, workspace)
            await uow.identity.add_membership(
                WorkspaceMembership(
                    workspace_id=workspace.id,
                    user_id=actor.user_id,
                    role=WorkspaceRole.OWNER,
                )
            )
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="workspace.create",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=workspace.id,
                )
            )
            await uow.commit()
        return workspace

    async def _add_workspace(
        self, uow: IdentityUnitOfWorkPort, workspace: Workspace
    ) -> None:
        await uow.identity.add_workspace(workspace)
        for slug in self._default_workspace_pack_slugs:
            await uow.workspace_packs.enable(
                workspace.id, slug, enabled_at=workspace.created_at
            )

    async def _ensure_domain_workspace_memberships(
        self,
        uow: IdentityUnitOfWorkPort,
        user: User,
    ) -> None:
        if not self._domain_workspace_grants or user.normalized_email is None:
            return
        for grant in self._domain_workspace_grants:
            if not grant.matches_normalized_email(user.normalized_email):
                continue
            workspace = (
                await uow.identity.lock_workspace_by_slug_for_membership_mutation(
                    grant.workspace_slug
                )
            )
            if workspace is None:
                workspace = Workspace.shared(
                    slug=grant.workspace_slug,
                    name=grant.workspace_name,
                )
                await self._add_workspace(uow, workspace)
            elif workspace.kind is not WorkspaceKind.SHARED:
                raise IdentityInvariantError(
                    f"OIDC domain workspace slug {grant.workspace_slug!r} is not shared"
                )
            membership = await uow.identity.get_membership(
                workspace_id=workspace.id,
                user_id=user.id,
            )
            if membership is not None:
                continue
            owner_count = await uow.identity.count_active_owners(workspace.id)
            role = WorkspaceRole.OWNER if owner_count == 0 else WorkspaceRole.EDITOR
            await uow.identity.add_membership(
                WorkspaceMembership(
                    workspace_id=workspace.id,
                    user_id=user.id,
                    role=role,
                )
            )
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.UNAUTHENTICATED,
                    operation="oidc.domain_workspace.grant",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=workspace.id,
                    resource_type="user",
                    resource_id=str(user.id),
                )
            )
