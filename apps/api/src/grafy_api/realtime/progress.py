from collections import OrderedDict, deque
from collections.abc import Sequence
from dataclasses import dataclass, field
from uuid import UUID

from grafy_core.nodes.context import MAP_ITEMS_PROGRESS_UNIT

from grafy_api.realtime.protocol import (
    InstanceKeyEntry,
    InstancesChangedMessage,
    InstanceStateEntry,
    NodeProgressMessage,
)
from grafy_api.realtime.sessions import RoomKey

# InstanceStateName is fresh, stale, queued, running, or failed. A card shows
# "working" while the instance is queued or running; those two are the active
# ones a joiner still needs progress for.
_ACTIVE_PROGRESS_STATES = frozenset({"queued", "running"})
_PROGRESS_FRAMES_PER_INSTANCE = 20
_PROGRESS_INSTANCES_PER_PROJECT = 128

type _InstanceIdentity = tuple[UUID, str, tuple[str, ...], str, int | None]


def _instance_identity(instance: InstanceKeyEntry) -> _InstanceIdentity:
    return (
        instance.project_id,
        instance.graph_id,
        instance.call_path,
        instance.node_id,
        instance.map_index,
    )


@dataclass(slots=True)
class _ProgressFrame:
    order: int
    message: NodeProgressMessage


@dataclass(slots=True)
class _InstanceProgress:
    """The frames one computation of an instance reported, for the next joiner.

    A mapped step's own count (``unit == "items"`` with an empty invocation path)
    sits in a slot of its own: each item reports its inner frames too, and those
    would push the count out of a buffer this short within a few items.
    """

    computation_id: UUID
    fingerprint: str
    frames: deque[_ProgressFrame] = field(
        default_factory=lambda: deque(maxlen=_PROGRESS_FRAMES_PER_INSTANCE)
    )
    items: _ProgressFrame | None = None

    def append(self, frame: _ProgressFrame) -> None:
        if _is_items_count(frame.message):
            self.items = frame
            return
        self.frames.append(frame)

    def replay(self) -> list[_ProgressFrame]:
        if self.items is None:
            return list(self.frames)
        return [*self.frames, self.items]


def _is_items_count(message: NodeProgressMessage) -> bool:
    return message.unit == MAP_ITEMS_PROGRESS_UNIT and message.invocation_path == ()


@dataclass(slots=True)
class _ProjectProgress:
    """Recent ``node.progress`` frames for one project, oldest frame first per instance."""

    next_order: int = 0
    instances: OrderedDict[_InstanceIdentity, _InstanceProgress] = field(
        default_factory=OrderedDict
    )

    def record(self, message: NodeProgressMessage) -> None:
        identity = _instance_identity(message.instance)
        bucket = self.instances.get(identity)
        if (
            bucket is None
            or bucket.computation_id != message.computation_id
            or bucket.fingerprint != message.fingerprint
        ):
            bucket = _InstanceProgress(
                computation_id=message.computation_id,
                fingerprint=message.fingerprint,
            )
            self.instances[identity] = bucket
        self.instances.move_to_end(identity)
        self.next_order += 1
        bucket.append(_ProgressFrame(order=self.next_order, message=message))
        while len(self.instances) > _PROGRESS_INSTANCES_PER_PROJECT:
            self.instances.popitem(last=False)

    def evict(self, message: InstancesChangedMessage) -> None:
        for entry in message.removed:
            self.instances.pop(_instance_identity(entry), None)
        for entry in message.changed:
            if entry.state not in _ACTIVE_PROGRESS_STATES:
                self.instances.pop(_instance_identity(entry), None)

    def snapshot(
        self, active_instances: Sequence[InstanceStateEntry]
    ) -> tuple[NodeProgressMessage, ...]:
        live: dict[_InstanceIdentity, str] = {}
        for entry in active_instances:
            if entry.state not in _ACTIVE_PROGRESS_STATES:
                continue
            live[_instance_identity(entry)] = entry.fingerprint
        kept: list[_ProgressFrame] = []
        for identity, bucket in list(self.instances.items()):
            fingerprint = live.get(identity)
            if fingerprint is None or bucket.fingerprint != fingerprint:
                del self.instances[identity]
                continue
            kept.extend(bucket.replay())
        kept.sort(key=lambda frame: frame.order)
        return tuple(frame.message for frame in kept)


class RoomProgress:
    """Bounded per-project replay, always accessed under the shared hub lock."""

    def __init__(self) -> None:
        self._progress: dict[RoomKey, _ProjectProgress] = {}

    def record(self, key: RoomKey, message: NodeProgressMessage) -> None:
        self._progress.setdefault(key, _ProjectProgress()).record(message)

    def discard(self, key: RoomKey) -> None:
        self._progress.pop(key, None)

    def clear(self) -> None:
        self._progress.clear()

    def snapshot(
        self,
        workspace_id: UUID,
        project_id: UUID,
        active_instances: Sequence[InstanceStateEntry] = (),
    ) -> tuple[NodeProgressMessage, ...]:
        """Buffered frames for instances that are still queued or running.

        Oldest first. The match is the instance key and, when the snapshot
        carries one, the fingerprint. Anything else is dropped, so a refresh
        does not replay a computation that already finished.
        """

        room = self._progress.get((workspace_id, project_id))
        if room is None:
            return ()
        frames = room.snapshot(active_instances)
        self._drop_progress_if_empty(workspace_id, project_id)
        return frames

    def evict(
        self,
        workspace_id: UUID,
        project_id: UUID,
        message: InstancesChangedMessage,
    ) -> None:
        room = self._progress.get((workspace_id, project_id))
        if room is None:
            return
        room.evict(message)
        self._drop_progress_if_empty(workspace_id, project_id)

    def _drop_progress_if_empty(self, workspace_id: UUID, project_id: UUID) -> None:
        room = self._progress.get((workspace_id, project_id))
        if room is not None and not room.instances:
            self._progress.pop((workspace_id, project_id), None)
