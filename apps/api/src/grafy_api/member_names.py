"""The names of the people a response mentions, resolved on the server.

Who started a Run, who checked an item, who produced an output: anyone who may
read those may read the name, while listing the Workspace's members is the
owner's alone. So the names are resolved here rather than by the client. A person
who is still a member of the Workspace is named the way the Project room names
them; a former member keeps their id and no name, and a client calls them a former
member.
"""

from collections.abc import Callable, Iterable
from uuid import UUID

from grafy_core.ports.identity import IdentityUnitOfWorkPort

from grafy_api.shared.display_names import bounded_display_name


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
        members = {
            membership.user_id
            for membership in await uow.identity.list_memberships(workspace_id)
            if membership.is_active
        }
        for user_id in sorted(wanted, key=str):
            display_name = None
            if user_id in members:
                user = await uow.identity.get_user(user_id)
                if user is not None:
                    display_name = bounded_display_name(
                        user.display_name, user.email or ""
                    )
            names[user_id] = display_name
    return names


__all__ = ["member_display_names"]
