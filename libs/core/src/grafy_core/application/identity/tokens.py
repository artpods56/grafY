"""Personal access token issue, authentication, listing and revocation."""

import hmac
from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID

from grafy_core.application.identity.authorization import (
    require_active_user,
    require_membership,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CredentialAuthenticationError,
    IdentityInvariantError,
    NotFoundError,
)
from grafy_core.domain.identity import (
    PAT_ALLOWED_CAPABILITIES,
    PAT_CREDENTIAL_PREFIX,
    ActorContext,
    PersonalAccessToken,
    WorkspaceCapability,
    WorkspacePatPrincipal,
)
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort


class PersonalAccessTokens:
    """Workflows over the PATs a user holds in one workspace."""

    def __init__(self, uow_factory: Callable[[], IdentityUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def authenticate(
        self,
        *,
        public_prefix: str,
        secret_digest: bytes,
        required_capability: WorkspaceCapability | None = None,
    ) -> WorkspacePatPrincipal:
        now = datetime.now(UTC)
        async with self._uow_factory() as uow:
            token = await uow.identity.get_personal_access_token_by_prefix(
                public_prefix
            )
            if (
                token is None
                or not hmac.compare_digest(token.secret_digest, secret_digest)
                or token.is_revoked
                or token.expires_at <= now
            ):
                raise CredentialAuthenticationError()
            user = await uow.identity.get_user(token.user_id)
            membership = await uow.identity.get_membership(
                workspace_id=token.workspace_id,
                user_id=token.user_id,
            )
            if (
                user is None
                or not user.active
                or membership is None
                or not membership.is_active
            ):
                raise CredentialAuthenticationError()
            capabilities = frozenset(token.scopes).intersection(membership.capabilities)
            principal = WorkspacePatPrincipal(
                actor=ActorContext(
                    user_id=token.user_id,
                    credential_reference=f"{PAT_CREDENTIAL_PREFIX}{token.id}",
                    credential_workspace_id=token.workspace_id,
                ),
                workspace_id=token.workspace_id,
                capabilities=frozenset(capabilities),
                token_id=token.id,
            )
            if required_capability is not None:
                principal.require(required_capability)
            token.last_used_at = now
            await uow.commit()
            return principal

    async def create(
        self,
        *,
        actor: ActorContext,
        token: PersonalAccessToken,
    ) -> PersonalAccessToken:
        async with self._uow_factory() as uow:
            await require_active_user(uow, actor.user_id)
            if token.user_id != actor.user_id:
                raise IdentityInvariantError(
                    "PAT owner must match the authenticated user"
                )
            if not set(token.scopes).issubset(PAT_ALLOWED_CAPABILITIES):
                raise IdentityInvariantError(
                    "Personal access token scope is not available"
                )
            membership = await require_membership(
                uow,
                workspace_id=token.workspace_id,
                user_id=actor.user_id,
            )
            if not set(token.scopes).issubset(membership.capabilities):
                raise CapabilityDeniedError(
                    capability="personal_access_token_scope",
                    workspace_id=token.workspace_id,
                    user_id=actor.user_id,
                )
            await uow.identity.add_personal_access_token(token)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="credential.pat.create",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=token.workspace_id,
                    resource_type="personal_access_token",
                    resource_id=str(token.id),
                )
            )
            await uow.commit()
            return token

    async def list_for_workspace(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
    ) -> list[PersonalAccessToken]:
        async with self._uow_factory() as uow:
            await require_active_user(uow, actor.user_id)
            membership = await require_membership(
                uow,
                workspace_id=workspace_id,
                user_id=actor.user_id,
            )
            if not membership.grants(WorkspaceCapability.VIEW_PROJECT):
                raise CapabilityDeniedError(
                    capability=WorkspaceCapability.VIEW_PROJECT.value,
                    workspace_id=workspace_id,
                    user_id=actor.user_id,
                )
            return await uow.identity.list_personal_access_tokens_for_user_workspace(
                user_id=actor.user_id,
                workspace_id=workspace_id,
            )

    async def revoke(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        token_id: UUID,
    ) -> PersonalAccessToken:
        async with self._uow_factory() as uow:
            await require_active_user(uow, actor.user_id)
            membership = await require_membership(
                uow,
                workspace_id=workspace_id,
                user_id=actor.user_id,
            )
            if not membership.grants(WorkspaceCapability.VIEW_PROJECT):
                raise CapabilityDeniedError(
                    capability=WorkspaceCapability.VIEW_PROJECT.value,
                    workspace_id=workspace_id,
                    user_id=actor.user_id,
                )
            token = await uow.identity.get_personal_access_token_for_user_workspace(
                token_id=token_id,
                user_id=actor.user_id,
                workspace_id=workspace_id,
            )
            if token is None:
                raise NotFoundError("Personal access token", str(token_id))
            token.revoke()
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    workspace_id=workspace_id,
                    resource_type="personal_access_token",
                    resource_id=str(token.id),
                    operation="credential.pat.revoke",
                    outcome=SecurityAuditOutcome.SUCCESS,
                )
            )
            await uow.commit()
            return token


async def revoke_personal_access_token(
    uow: IdentityUnitOfWorkPort,
    token: PersonalAccessToken,
    *,
    actor_kind: SecurityAuditActorKind,
    actor: ActorContext | None = None,
) -> None:
    """Stage a revocation and its audit event; an already revoked token is skipped."""

    if token.is_revoked:
        return
    token.revoke()
    await uow.security_audit.add(
        SecurityAuditEvent(
            actor_kind=actor_kind,
            user_id=None if actor is None else actor.user_id,
            credential_reference=(
                None if actor is None else actor.credential_reference
            ),
            workspace_id=token.workspace_id,
            resource_type="personal_access_token",
            resource_id=str(token.id),
            operation="credential.pat.revoke",
            outcome=SecurityAuditOutcome.SUCCESS,
        )
    )


async def revoke_workspace_pats_exceeding_capabilities(
    uow: IdentityUnitOfWorkPort,
    *,
    actor: ActorContext,
    user_id: UUID,
    workspace_id: UUID,
    remaining_capabilities: frozenset[WorkspaceCapability],
) -> None:
    """Stage revocation of every workspace PAT whose scopes outgrew the membership."""

    tokens = await uow.identity.list_personal_access_tokens_for_user_workspace(
        user_id=user_id,
        workspace_id=workspace_id,
    )
    for token in tokens:
        if set(token.scopes).issubset(remaining_capabilities):
            continue
        await revoke_personal_access_token(
            uow,
            token,
            actor_kind=SecurityAuditActorKind.AUTHENTICATED,
            actor=actor,
        )
