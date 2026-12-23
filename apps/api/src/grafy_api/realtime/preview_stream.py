"""Bounded in-memory ring buffer and SSE fanout for live node preview frames."""

import asyncio
import base64
import time
import weakref
from collections import OrderedDict, deque
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import partial
from uuid import UUID, uuid4

from grafy_core.nodes.context import NodeExecutionContext
from pydantic import BaseModel, ConfigDict

type NodePreviewKey = tuple[UUID, UUID, str, str]


class NodePreviewFrame(BaseModel):
    """One ephemeral live-preview frame delivered over Server-Sent Events."""

    model_config = ConfigDict(extra="forbid")

    sequence: int
    computation_id: str
    label: str
    detail: str | None = None
    content_type: str
    data_url: str | None = None
    text: str | None = None
    emitted_at: str


@dataclass(slots=True, weakref_slot=True)
class _PreviewEntry:
    sequence: int
    computation_id: str
    label: str
    detail: str | None
    content_type: str
    payload: bytes | NodePreviewFrame
    raw_size: int
    emitted_at: str

    @property
    def frame(self) -> NodePreviewFrame:
        if isinstance(self.payload, NodePreviewFrame):
            return self.payload
        # The first reader replaces the raw payload with the shared wire frame.
        # Keep the original byte charge until the entry leaves the ring.
        data_url = text = None
        if self.content_type.startswith("image/"):
            encoded = base64.b64encode(self.payload).decode("ascii")
            data_url = f"data:{self.content_type};base64,{encoded}"
        else:
            text = self.payload.decode("utf-8", errors="replace")
        self.payload = NodePreviewFrame(
            sequence=self.sequence,
            computation_id=self.computation_id,
            label=self.label,
            detail=self.detail,
            content_type=self.content_type,
            data_url=data_url,
            text=text,
            emitted_at=self.emitted_at,
        )
        return self.payload


# Slow subscribers must not pin frames that fell out of the byte budget.
type _PreviewRef = weakref.ReferenceType[_PreviewEntry]


@dataclass(slots=True)
class _NodePreviewBucket:
    computation_id: str | None = None
    frames: deque[_PreviewEntry] = field(default_factory=deque)
    retained_bytes: int = 0
    subscribers: set[asyncio.Queue[_PreviewRef | None]] = field(default_factory=set)


def _format_sse(event: str, data: str, *, event_id: int | None = None) -> str:
    lines: list[str] = []
    if event_id is not None:
        lines.append(f"id: {event_id}")
    lines.append(f"event: {event}")
    for line in data.splitlines() or [""]:
        lines.append(f"data: {line}")
    return "\n".join(lines) + "\n\n"


class NodePreviewHub:
    """Ephemeral per-node ring buffer with opt-in SSE subscribers.

    Both frame counts and raw payload bytes are bounded. Nothing
    is persisted to disk or the database: frames live only long enough for a
    user to watch a running node or inspect the most recent frames right after
    it finishes. Slow subscribers drop their own oldest queued frames and never
    backpressure node execution.
    """

    def __init__(
        self,
        *,
        max_nodes: int = 64,
        max_frames_per_node: int = 16,
        max_total_bytes: int = 32 * 1024 * 1024,
        max_bytes_per_node: int = 8 * 1024 * 1024,
        subscriber_queue_size: int = 32,
        keepalive_seconds: float = 15.0,
    ) -> None:
        self._max_nodes = max(1, max_nodes)
        self._max_frames_per_node = max(1, max_frames_per_node)
        self._max_total_bytes = max(0, max_total_bytes)
        self._max_bytes_per_node = min(
            self._max_total_bytes, max(0, max_bytes_per_node)
        )
        self._total_bytes = 0
        self._subscriber_queue_size = max(1, subscriber_queue_size)
        self._keepalive_seconds = max(0.1, keepalive_seconds)
        self._buckets: OrderedDict[NodePreviewKey, _NodePreviewBucket] = OrderedDict()
        self._closed = False

    def _get_or_create_bucket(self, key: NodePreviewKey) -> _NodePreviewBucket:
        bucket = self._buckets.get(key)
        if bucket is not None:
            self._buckets.move_to_end(key)
            return bucket
        bucket = _NodePreviewBucket()
        self._buckets[key] = bucket
        self._evict_if_needed(keep_key=key)
        return bucket

    def _evict_if_needed(self, *, keep_key: NodePreviewKey) -> None:
        while (
            len(self._buckets) > self._max_nodes
            or self._total_bytes > self._max_total_bytes
        ):
            victim: NodePreviewKey | None = None
            for candidate, bucket in self._buckets.items():
                if candidate == keep_key:
                    continue
                if not bucket.subscribers:
                    victim = candidate
                    break
            if victim is None:
                for candidate in self._buckets:
                    if candidate != keep_key:
                        victim = candidate
                        break
            if victim is None:
                break
            removed = self._buckets.pop(victim)
            self._total_bytes -= removed.retained_bytes
            removed.frames.clear()
            for queue in list(removed.subscribers):
                self._enqueue_lossy(queue, None)

    @staticmethod
    def _enqueue_lossy(
        queue: asyncio.Queue[_PreviewRef | None],
        item: _PreviewRef | None,
    ) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(item)
        except asyncio.QueueFull:
            pass

    def publish(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        computation_id: str,
        sequence: int,
        label: str,
        content_type: str,
        data: bytes,
        detail: str | None = None,
    ) -> bool:
        if self._closed or len(data) > self._max_bytes_per_node:
            return False

        key: NodePreviewKey = (workspace_id, project_id, graph_id, node_id)
        bucket = self._get_or_create_bucket(key)
        if bucket.computation_id != computation_id:
            bucket.computation_id = computation_id
            self._total_bytes -= bucket.retained_bytes
            bucket.retained_bytes = 0
            bucket.frames.clear()
        entry = _PreviewEntry(
            sequence=sequence,
            computation_id=computation_id,
            label=label,
            detail=detail,
            content_type=content_type,
            payload=data,
            raw_size=len(data),
            emitted_at=datetime.now(UTC).isoformat(),
        )
        bucket.frames.append(entry)
        bucket.retained_bytes += len(data)
        self._total_bytes += len(data)
        while (
            len(bucket.frames) > self._max_frames_per_node
            or bucket.retained_bytes > self._max_bytes_per_node
        ):
            size = bucket.frames.popleft().raw_size
            bucket.retained_bytes -= size
            self._total_bytes -= size
        self._evict_if_needed(keep_key=key)

        for queue in bucket.subscribers:
            self._enqueue_lossy(queue, weakref.ref(entry))
        return True

    def snapshot(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
    ) -> list[NodePreviewFrame]:
        key: NodePreviewKey = (workspace_id, project_id, graph_id, node_id)
        bucket = self._buckets.get(key)
        if bucket is None:
            return []
        return [entry.frame for entry in bucket.frames]

    async def subscribe(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
    ) -> AsyncIterator[str]:
        if self._closed:
            return

        key: NodePreviewKey = (workspace_id, project_id, graph_id, node_id)
        bucket = self._get_or_create_bucket(key)
        queue: asyncio.Queue[_PreviewRef | None] = asyncio.Queue(
            maxsize=self._subscriber_queue_size
        )
        initial_frames = deque(weakref.ref(entry) for entry in bucket.frames)
        bucket.subscribers.add(queue)
        try:
            yield _format_sse("ready", "{}")
            while not self._closed:
                if initial_frames:
                    ref = initial_frames.popleft()
                else:
                    try:
                        ref = await asyncio.wait_for(
                            queue.get(), timeout=self._keepalive_seconds
                        )
                    except TimeoutError:
                        yield ": keepalive\n\n"
                        continue
                if ref is None:
                    break
                entry = ref()
                if entry is None:
                    continue
                chunk = _format_sse(
                    "frame", entry.frame.model_dump_json(), event_id=entry.sequence
                )
                del entry
                yield chunk
                del chunk
        finally:
            bucket.subscribers.discard(queue)
            if not bucket.subscribers and not bucket.frames:
                if self._buckets.get(key) is bucket:
                    del self._buckets[key]

    async def shutdown(self) -> None:
        self._closed = True
        for bucket in list(self._buckets.values()):
            for queue in list(bucket.subscribers):
                self._enqueue_lossy(queue, None)
            bucket.subscribers.clear()
            bucket.frames.clear()
        self._buckets.clear()
        self._total_bytes = 0


class ProjectNodePreview:
    """``NodePreviewReporter`` that publishes one node computation into a hub."""

    def __init__(
        self,
        hub: NodePreviewHub,
        *,
        interval: float = 0.25,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if interval < 0:
            raise ValueError("Preview interval must not be negative")
        self._interval = interval
        self._clock = clock
        self._sent_at: float | None = None
        self._pending: partial[bool] | None = None
        self._stopped = False
        self._hub = hub
        self._computation_id = str(uuid4())
        self._sequence = 0

    async def report_preview(
        self,
        context: NodeExecutionContext,
        label: str,
        *,
        content_type: str,
        data: bytes,
        detail: str | None = None,
    ) -> None:
        if (
            self._stopped
            or context.project_id is None
            or context.graph_id is None
            or context.node_id is None
        ):
            return
        # No await between sampling and publishing. All mapped invocations
        # share this slot, even when nobody is currently watching the node.
        self._pending = partial(
            self._hub.publish,
            workspace_id=context.workspace_id,
            project_id=context.project_id,
            graph_id=context.graph_id,
            node_id=context.node_id,
            computation_id=self._computation_id,
            label=label,
            detail=detail,
            content_type=content_type,
            data=data,
        )
        if self._sent_at is None or self._clock() >= self._sent_at + self._interval:
            self._flush()

    def _flush(self) -> None:
        publish, self._pending = self._pending, None
        if publish is not None and publish(sequence=self._sequence + 1):
            self._sequence += 1
            self._sent_at = self._clock()

    async def finish(self) -> None:
        self._stopped = True
        self._flush()

    async def stop(self) -> None:
        self._stopped = True
        self._pending = None


__all__ = [
    "NodePreviewFrame",
    "NodePreviewHub",
    "NodePreviewKey",
    "ProjectNodePreview",
]
