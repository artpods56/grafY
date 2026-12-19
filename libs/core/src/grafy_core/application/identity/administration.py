"""Deployment-operator user administration: disable, enable and look up users."""

from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from uuid import UUID

from grafy_core.application.identity.authorization import require_user
from grafy_core.application.identity.tokens import revoke_personal_access_token
from grafy_core.domain.errors import OperatorRequiredError, OperatorSelfDisableError
from grafy_core.domain.identity import ActorContext, User, normalize_user_email
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.identity import IdentityUnitOfWorkPort


class UserAdministration:
    """Operator authority and the user lifecycle it controls.

    Deployment operators may disable and re-enable any user. An operator is
    recognised by the issuer-asserted email on an active account; the
    `email_verified` claim is not required.
    """

    def __init__(
        self,
        uow_factory: Callable[[], IdentityUnitOfWorkPort],
        *,
        operator_emails: Sequence[str],
    ) -> None:
        self._uow_factory = uow_factory
        self._operator_emails = frozenset(
            normalize_user_email(email) for email in operator_emails
        )

    async def get_user_for_operator(
        self,
        *,
        actor: ActorContext,
        user_id: UUID,
    ) -> User:
        async with self._uow_factory() as uow:
            await self._require_operator(uow, actor)
            return await require_user(uow, user_id)

    async def disable_user(
        self,
        *,
        user_id: UUID,
        actor: ActorContext | None = None,
    ) -> User:
        actor_kind = (
            SecurityAuditActorKind.SYSTEM
            if actor is None
            else SecurityAuditActorKind.AUTHENTICATED
        )
        async with self._uow_factory() as uow:
            if actor is not None:
                await self._require_operator(uow, actor)
                if actor.user_id == user_id:
                    raise OperatorSelfDisableError(
                        f"Operator {user_id} cannot disable their own account"
                    )
            user = await require_user(uow, user_id)
            user.active = False
            user.updated_at = datetime.now(UTC)
            for session in await uow.identity.list_auth_sessions_for_user(user_id):
                if session.is_revoked:
                    continue
                session.revoke()
                await uow.security_audit.add(
                    SecurityAuditEvent(
                        actor_kind=actor_kind,
                        user_id=None if actor is None else actor.user_id,
                        credential_reference=(
                            None if actor is None else actor.credential_reference
                        ),
                        operation="credential.session.revoke",
                        outcome=SecurityAuditOutcome.SUCCESS,
                        resource_type="auth_session",
                        resource_id=str(session.id),
                    )
                )
            for token in await uow.identity.list_personal_access_tokens_for_user(
                user_id
            ):
                await revoke_personal_access_token(
                    uow,
                    token,
                    actor_kind=actor_kind,
                    actor=actor,
                )
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=actor_kind,
                    user_id=None if actor is None else actor.user_id,
                    credential_reference=(
                        None if actor is None else actor.credential_reference
                    ),
                    operation="user.disable",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    resource_type="user",
                    resource_id=str(user_id),
                )
            )
            await uow.commit()
        return user

    async def enable_user(self, *, actor: ActorContext, user_id: UUID) -> User:
        async with self._uow_factory() as uow:
            await self._require_operator(uow, actor)
            user = await require_user(uow, user_id)
            if not user.active:
                user.active = True
                user.updated_at = datetime.now(UTC)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.AUTHENTICATED,
                    user_id=actor.user_id,
                    credential_reference=actor.credential_reference,
                    operation="user.enable",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    resource_type="user",
                    resource_id=str(user_id),
                )
            )
            await uow.commit()
        return user

    async def is_operator(self, actor: ActorContext) -> bool:
        async with self._uow_factory() as uow:
            return await self._is_operator(uow, actor)

    async def _is_operator(
        self,
        uow: IdentityUnitOfWorkPort,
        actor: ActorContext,
    ) -> bool:
        # A workspace-bound PAT never carries operator authority.
        if actor.credential_workspace_id is not None:
            return False
        user = await uow.identity.get_user(actor.user_id)
        if user is None or not user.active:
            return False
        return user.normalized_email in self._operator_emails

    async def _require_operator(
        self,
        uow: IdentityUnitOfWorkPort,
        actor: ActorContext,
    ) -> None:
        if not await self._is_operator(uow, actor):
            raise OperatorRequiredError(f"User {actor.user_id} is not an operator")
