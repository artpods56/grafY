"""Cooperative cancellation for blocking object-store writes."""

import asyncio
from collections.abc import Iterator
from threading import Event

from grafy_core.ports.storage import ReadableStream


def check_cancelled(cancel: Event) -> None:
    if cancel.is_set():
        raise asyncio.CancelledError


def save_chunks(stream: ReadableStream, cancel: Event) -> Iterator[bytes]:
    while True:
        check_cancelled(cancel)
        chunk = stream.read(1024 * 1024)
        check_cancelled(cancel)
        if not chunk:
            return
        yield chunk
