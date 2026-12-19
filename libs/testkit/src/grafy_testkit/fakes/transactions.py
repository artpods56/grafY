"""Test doubles that reject file storage I/O during units of work."""

from collections.abc import AsyncIterator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from contextvars import ContextVar
from typing import override

from grafy_core.ports.storage import (
    ChunkReader,
    FileStoragePort,
    FileStreamProtocol,
    SaveFileCommand,
    StoredFile,
    StoredObjectInfo,
)

__all__ = ["GuardedStorage", "active_uows", "guarded_uow"]

active_uows: ContextVar[int] = ContextVar("active_uows", default=0)


def _require_no_active_uow() -> None:
    if active_uows.get() != 0:
        raise RuntimeError("File storage I/O is not allowed inside a unit of work")


class GuardedStorage(FileStoragePort):
    """Delegate storage operations only while no unit of work is active."""

    def __init__(self, delegate: FileStoragePort) -> None:
        self._delegate = delegate

    @override
    async def save(self, command: SaveFileCommand) -> StoredFile:
        _require_no_active_uow()
        return await self._delegate.save(command)

    @override
    async def move(self, bucket: str, source_path: str, destination_path: str) -> None:
        _require_no_active_uow()
        await self._delegate.move(bucket, source_path, destination_path)

    @override
    async def load(self, bucket: str, path: str) -> FileStreamProtocol:
        _require_no_active_uow()
        return await self._delegate.load(bucket, path)

    @override
    async def open_chunks(self, bucket: str, path: str) -> ChunkReader:
        _require_no_active_uow()
        return await self._delegate.open_chunks(bucket, path)

    @override
    async def stat(self, bucket: str, path: str) -> StoredObjectInfo | None:
        _require_no_active_uow()
        return await self._delegate.stat(bucket, path)

    @override
    async def load_range(
        self,
        bucket: str,
        path: str,
        start: int,
        end_exclusive: int,
    ) -> bytes:
        _require_no_active_uow()
        return await self._delegate.load_range(bucket, path, start, end_exclusive)

    @override
    async def delete(self, bucket: str, path: str) -> None:
        _require_no_active_uow()
        await self._delegate.delete(bucket, path)


@asynccontextmanager
async def guarded_uow[T](
    uow: AbstractAsyncContextManager[T],
) -> AsyncIterator[T]:
    """Mark a real async context manager as an active unit of work."""

    token = active_uows.set(active_uows.get() + 1)
    try:
        async with uow as entered:
            yield entered
    finally:
        active_uows.reset(token)
