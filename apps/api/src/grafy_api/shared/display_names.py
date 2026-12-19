"""Public name shown for a current member in HTTP and realtime responses."""

from collections.abc import Callable, Iterable
from uuid import UUID

from grafy_core.ports.identity import IdentityUnitOfWorkPort


def bounded_display_name(display_name: str | None, email: str | None) -> str:
    candidate = (display_name or "").strip()
    if candidate == "":
        email = email or ""
        local, separator, _domain = email.partition("@")
        candidate = local if separator else email
    candidate = candidate.strip() or "collaborator"
    return candidate[:160]


async def member_display_names(
    uow_factory: Callable[[], IdentityUnitOfWorkPort],
    *,
    workspace_id: UUID,
    user_ids: Iterable[UUID],
) -> dict[UUID, str | None]:
    """The name of each of ``user_ids``, or None for a former member, in one read."""

    wanted = set(user_ids)
    if not wanted:
        return {}
    names: dict[UUID, str | None] = {}
    async with uow_factory() as uow:
        users = {
            user.id: user
            for user, _membership in await uow.identity.list_members_with_users(
                workspace_id,
                active_only=True,
                user_ids=frozenset(wanted),
            )
        }
        for user_id in sorted(wanted, key=str):
            user = users.get(user_id)
            display_name = None
            if user is not None:
                display_name = bounded_display_name(user.display_name, user.email)
            names[user_id] = display_name
    return names


__all__ = ["bounded_display_name", "member_display_names"]
