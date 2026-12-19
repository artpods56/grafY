"""Live View inspections share one store, lock, and expiry with PAT presence."""

import asyncio
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from grafy_api.features.view_sessions.contracts import (
    SessionConflict,
    SessionMissing,
    ViewInspection,
)
from grafy_api.realtime.protocol import ViewSessionFocus


type _RoomKey = tuple[UUID, UUID]


class _Presence(Protocol):
    @property
    def inspection(self) -> ViewInspection | None: ...

    @property
    def credential_reference(self) -> str: ...


def inspection_focus(inspection: ViewInspection | None) -> ViewSessionFocus | None:
    """Only the focus pointer travels on the room."""
    if inspection is None:
        return None
    state = inspection.state
    return ViewSessionFocus(
        session_id=state.session_id,
        view_id=state.view_id,
        revision=state.revision,
        pane_id=state.active_pane_id,
    )


@dataclass(frozen=True, slots=True)
class ViewSessionStore:
    """Read the inspection on its presence entry, so revocation removes both."""

    entries: Mapping[_RoomKey, Mapping[UUID, _Presence]]
    lock: asyncio.Lock
    sweep: Callable[[_RoomKey, float], None]
    remove: Callable[[_RoomKey, UUID], None]

    def _lookup(
        self, key: _RoomKey, session_id: UUID, credential_reference: str | None
    ) -> ViewInspection:
        entry = self.entries.get(key, {}).get(session_id)
        if entry is None or entry.inspection is None:
            raise SessionMissing
        if (
            credential_reference is not None
            and entry.credential_reference != credential_reference
        ):
            raise SessionMissing
        return entry.inspection

    def check_revision_locked(
        self, key: _RoomKey, credential_reference: str, inspection: ViewInspection
    ) -> None:
        """Check under the same room lock that publishes the replacement entry."""
        if inspection.state.revision == 1:
            return
        current = self._lookup(key, inspection.state.session_id, credential_reference)
        if current.state.revision + 1 != inspection.state.revision:
            raise SessionConflict("Session changed while updating")

    async def read(
        self, key: _RoomKey, session_id: UUID, credential_reference: str | None
    ) -> ViewInspection:
        async with self.lock:
            self.sweep(key, time.monotonic())
            return self._lookup(key, session_id, credential_reference)

    async def close(
        self, key: _RoomKey, session_id: UUID, credential_reference: str
    ) -> None:
        async with self.lock:
            self.sweep(key, time.monotonic())
            self._lookup(key, session_id, credential_reference)
            self.remove(key, session_id)
