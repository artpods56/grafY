import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from io import BytesIO
from types import TracebackType
from typing import assert_type, override

import pytest
from grafy_core.ports.storage import (
    ChunkReader,
    FileStoragePort,
    FileStreamProtocol,
    SaveFileCommand,
    StoredFile,
    StoredObjectInfo,
)
from grafy_testkit.fakes.transactions import (
    GuardedStorage,
    active_uows,
    guarded_uow,
)

type Call = tuple[str, tuple[object, ...]]


class _Entered:
    pass


class RecordingStorage(FileStoragePort):
    def __init__(self) -> None:
        self.calls: list[Call] = []
        self.stored_file = StoredFile(
            bucket="bucket",
            path="path",
            etag="etag",
            version_id="version",
            byte_size=4,
            sha256="digest",
        )
        self.object_info = StoredObjectInfo(
            bucket="bucket",
            path="path",
            byte_size=4,
            etag="etag",
            version_id="version",
        )

    @override
    async def save(self, command: SaveFileCommand) -> StoredFile:
        self.calls.append(("save", (command,)))
        return self.stored_file

    @override
    async def move(self, bucket: str, source_path: str, destination_path: str) -> None:
        self.calls.append(("move", (bucket, source_path, destination_path)))

    @override
    async def load(self, bucket: str, path: str) -> FileStreamProtocol:
        self.calls.append(("load", (bucket, path)))
        return BytesIO(b"loaded")

    @override
    async def open_chunks(self, bucket: str, path: str) -> ChunkReader:
        self.calls.append(("open_chunks", (bucket, path)))
        return BytesIO(b"chunks")

    @override
    async def stat(self, bucket: str, path: str) -> StoredObjectInfo | None:
        self.calls.append(("stat", (bucket, path)))
        return self.object_info

    @override
    async def load_range(
        self,
        bucket: str,
        path: str,
        start: int,
        end_exclusive: int,
    ) -> bytes:
        self.calls.append(("load_range", (bucket, path, start, end_exclusive)))
        return b"range"

    @override
    async def delete(self, bucket: str, path: str) -> None:
        self.calls.append(("delete", (bucket, path)))


class _FailingEnter:
    async def __aenter__(self) -> _Entered:
        raise RuntimeError("enter failed")

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        del exc_type, exc, traceback
        raise AssertionError("exit must not run after a failed enter")


@asynccontextmanager
async def _fake_uow[T](value: T) -> AsyncIterator[T]:
    yield value


async def _assert_blocked(operation: Callable[[], Awaitable[object]]) -> None:
    with pytest.raises(RuntimeError, match="not allowed inside a unit of work"):
        await operation()


@pytest.mark.asyncio
async def test_violations_never_call_the_delegate() -> None:
    delegate = RecordingStorage()
    storage = GuardedStorage(delegate)

    command = SaveFileCommand(
        bucket="bucket",
        path="path",
        stream=BytesIO(b"data"),
        content_type="text/plain",
        metadata={},
    )

    async with guarded_uow(_fake_uow("uow")):
        assert active_uows.get() == 1
        await _assert_blocked(lambda: storage.save(command))
        await _assert_blocked(lambda: storage.move("bucket", "source", "destination"))
        await _assert_blocked(lambda: storage.load("bucket", "path"))
        await _assert_blocked(lambda: storage.open_chunks("bucket", "path"))
        await _assert_blocked(lambda: storage.stat("bucket", "path"))
        await _assert_blocked(lambda: storage.load_range("bucket", "path", 1, 3))
        await _assert_blocked(lambda: storage.delete("bucket", "path"))

    assert active_uows.get() == 0
    assert delegate.calls == []


@pytest.mark.asyncio
async def test_operations_pass_through_outside_a_uow() -> None:
    delegate = RecordingStorage()
    storage = GuardedStorage(delegate)
    command = SaveFileCommand(
        bucket="bucket",
        path="path",
        stream=BytesIO(b"data"),
        content_type="text/plain",
        metadata={},
    )

    saved = await storage.save(command)
    moved = await storage.move("bucket", "source", "destination")
    loaded = await storage.load("bucket", "path")
    content = loaded.read()
    loaded.close()
    chunks = await storage.open_chunks("bucket", "path")
    chunk_content = chunks.read()
    chunks.close()
    info = await storage.stat("bucket", "path")
    segment = await storage.load_range("bucket", "path", 1, 3)
    deleted = await storage.delete("bucket", "path")

    assert saved is delegate.stored_file
    assert moved is None
    assert content == b"loaded"
    assert chunk_content == b"chunks"
    assert info is delegate.object_info
    assert segment == b"range"
    assert deleted is None
    assert delegate.calls == [
        ("save", (command,)),
        ("move", ("bucket", "source", "destination")),
        ("load", ("bucket", "path")),
        ("open_chunks", ("bucket", "path")),
        ("stat", ("bucket", "path")),
        ("load_range", ("bucket", "path", 1, 3)),
        ("delete", ("bucket", "path")),
    ]


@pytest.mark.asyncio
async def test_nested_exceptions_restore_each_active_count() -> None:
    delegate = RecordingStorage()
    storage = GuardedStorage(delegate)
    outer_value = _Entered()

    with pytest.raises(RuntimeError, match="outer failure"):
        async with guarded_uow(_fake_uow(outer_value)) as outer:
            assert_type(outer, _Entered)
            assert outer is outer_value
            assert active_uows.get() == 1

            with pytest.raises(LookupError, match="inner failure"):
                async with guarded_uow(_fake_uow("inner")) as inner:
                    assert_type(inner, str)
                    assert inner == "inner"
                    assert active_uows.get() == 2
                    raise LookupError("inner failure")

            assert active_uows.get() == 1
            await _assert_blocked(lambda: storage.stat("bucket", "blocked"))
            raise RuntimeError("outer failure")

    assert active_uows.get() == 0
    assert await storage.stat("bucket", "after") is delegate.object_info
    assert delegate.calls == [("stat", ("bucket", "after"))]


@pytest.mark.asyncio
async def test_failed_enter_resets_the_active_count() -> None:
    with pytest.raises(RuntimeError, match="enter failed"):
        async with guarded_uow(_FailingEnter()):
            pytest.fail("a failed enter must not yield")

    assert active_uows.get() == 0


@pytest.mark.asyncio
async def test_active_count_is_isolated_between_tasks() -> None:
    delegate = RecordingStorage()
    storage = GuardedStorage(delegate)
    entered = asyncio.Event()
    release = asyncio.Event()
    attempted = asyncio.Event()

    async def inside_uow() -> None:
        async with guarded_uow(_fake_uow("inside")):
            assert active_uows.get() == 1
            entered.set()
            await release.wait()
            try:
                await _assert_blocked(lambda: storage.stat("bucket", "inside"))
            finally:
                attempted.set()

    async def outside_uow() -> None:
        await entered.wait()
        assert active_uows.get() == 0
        try:
            assert await storage.stat("bucket", "outside") is delegate.object_info
        finally:
            release.set()
        await attempted.wait()

    async with asyncio.TaskGroup() as tasks:
        tasks.create_task(inside_uow())
        tasks.create_task(outside_uow())

    assert active_uows.get() == 0
    assert delegate.calls == [("stat", ("bucket", "outside"))]
