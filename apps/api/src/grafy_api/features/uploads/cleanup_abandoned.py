"""Expire abandoned uploads and reclaim their tracking rows and bytes."""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from grafy_core.domain.uploads import Upload, UploadStatus
from grafy_core.ports.storage import FileStoragePort
from grafy_core.ports.uploads import UploadUnitOfWorkPort

from grafy_api.features.uploads.contracts import (
    StaleTempCleanupPort,
    UploadLifecycleContext,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class CleanupAbandoned:
    storage: FileStoragePort
    lifecycle: UploadLifecycleContext
    uow_factory: Callable[[], UploadUnitOfWorkPort]
    upload_lifetime: timedelta
    upload_target_ttl: timedelta
    upload_receive_timeout: timedelta
    stale_temp_cleanup: StaleTempCleanupPort | None

    async def run(
        self,
        *,
        older_than: timedelta | None = None,
        limit: int = 500,
    ) -> int:
        """Expire abandoned uploads and retry deletion of terminal tracking rows.

        Storage IO runs outside database transactions. A failed object delete
        keeps the terminal row so a later sweep can retry. READY uploads are
        never deleted.
        """

        resolved_older_than = self.upload_lifetime if older_than is None else older_than
        now = datetime.now(UTC)
        pending_before = now - resolved_older_than
        # Retain terminal rows until the signed target and any in-flight receive
        # window have both elapsed, so a late PUT cannot recreate orphan bytes.
        # An explicit shorter ``older_than`` (tests/maintenance) may tighten that
        # grace so reclaim stays useful when the caller asks for immediate sweep.
        deletion_grace = self.upload_target_ttl + self.upload_receive_timeout
        if older_than is not None and older_than < deletion_grace:
            deletion_grace = older_than
        terminal_before = now - deletion_grace
        async with self.uow_factory() as uow:
            candidates = await uow.uploads.list_cleanup_candidates(
                pending_before=pending_before,
                terminal_before=terminal_before,
                limit=limit,
            )

        discarded = 0
        for record in candidates:
            try:
                terminal = record
                if record.status is UploadStatus.PENDING:
                    marked = await self.lifecycle.mark_terminal(
                        record, UploadStatus.EXPIRED
                    )
                    if marked is None:
                        continue
                    terminal = marked
                if terminal.status is UploadStatus.READY:
                    continue
                if terminal.created_at >= terminal_before:
                    continue
                await self._delete_stored_object(terminal)
                async with self.uow_factory() as uow:
                    removed = await uow.uploads.delete_terminal(
                        terminal.workspace_id,
                        terminal.upload_id,
                    )
                    await uow.commit()
                if removed:
                    discarded += 1
            except Exception as error:
                logger.warning(
                    "upload_cleanup_failed operation=cleanup_abandoned "
                    "workspace_id=%s upload_id=%s error_class=%s",
                    record.workspace_id,
                    record.upload_id,
                    type(error).__name__,
                )
                continue

        if self.stale_temp_cleanup is not None:
            _ = self.stale_temp_cleanup.cleanup_stale_temp_files(
                older_than=self.upload_receive_timeout,
                now=now,
            )
        return discarded

    async def _delete_stored_object(self, record: Upload) -> None:
        try:
            await self.storage.delete(record.bucket, record.object_key)
        except FileNotFoundError:
            return


__all__ = ["CleanupAbandoned"]
