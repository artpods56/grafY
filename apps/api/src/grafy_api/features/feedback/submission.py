"""Feedback report submission and screenshot cleanup."""

import asyncio
import io
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import structlog

from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.feedback import (
    FeedbackClient,
    FeedbackElement,
    FeedbackKind,
    FeedbackRateLimitedError,
    FeedbackReport,
    FeedbackScreenshot,
    FeedbackScreenshotError,
)
from grafy_core.domain.identity import ActorContext
from grafy_core.ports.feedback import FeedbackUnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort, SaveFileCommand

logger = structlog.get_logger(__name__)

MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024
REPORTS_PER_HOUR = 20

# Content type -> (leading bytes, stored file extension).
_SCREENSHOT_FORMATS = {
    "image/png": (b"\x89PNG\r\n\x1a\n", "png"),
    "image/jpeg": (b"\xff\xd8\xff", "jpg"),
}


class FeedbackSubmission:
    def __init__(
        self,
        *,
        uow_factory: Callable[[], AbstractAsyncContextManager[FeedbackUnitOfWorkPort]],
        storage: FileStoragePort,
        bucket: str,
    ) -> None:
        self._uow_factory = uow_factory
        self._storage = storage
        self._bucket = bucket

    async def submit(
        self,
        *,
        actor: ActorContext,
        kind: FeedbackKind,
        message: str,
        page_path: str,
        client: FeedbackClient,
        workspace_id: UUID | None,
        element: FeedbackElement | None,
        screenshot: tuple[str, bytes] | None,
    ) -> FeedbackReport:
        """Store one report; ``screenshot`` is ``(content_type, bytes)``."""

        report_id = uuid4()
        stored = None
        if screenshot is not None:
            content_type, data = screenshot
            screenshot_format = _SCREENSHOT_FORMATS.get(content_type)
            if screenshot_format is None or not data.startswith(screenshot_format[0]):
                raise FeedbackScreenshotError(
                    f"Screenshot declared as {content_type!r} is not a PNG or JPEG"
                )
            # Reject known failures before uploading. The lock and authoritative
            # checks belong to the insert transaction, after external I/O.
            async with self._uow_factory() as uow:
                await self._check_submission(uow, actor.user_id, workspace_id)
            path = f"feedback/{report_id}.{screenshot_format[1]}"
            await self._storage.save(
                SaveFileCommand(
                    bucket=self._bucket,
                    path=path,
                    stream=io.BytesIO(data),
                    content_type=content_type,
                    metadata={"source": "feedback"},
                )
            )
            stored = FeedbackScreenshot(
                path=path, content_type=content_type, byte_size=len(data)
            )

        commit_started = False
        try:
            async with self._uow_factory() as uow:
                await uow.feedback.lock_reporter(actor.user_id)
                now = await self._check_submission(uow, actor.user_id, workspace_id)
                report = FeedbackReport(
                    id=report_id,
                    kind=kind,
                    message=message,
                    page_path=page_path,
                    client=client,
                    reporter_user_id=actor.user_id,
                    workspace_id=workspace_id,
                    element=element,
                    screenshot=stored,
                    created_at=now,
                )
                await uow.feedback.add(report)
                commit_started = True
                await uow.commit()
        except (Exception, asyncio.CancelledError):
            if stored is not None:
                if commit_started:
                    await self.discard_if_absent(report_id, stored, actor.user_id)
                else:
                    await self.delete_screenshot(report_id, stored)
            raise
        return report

    async def _check_submission(
        self, uow: FeedbackUnitOfWorkPort, user_id: UUID, workspace_id: UUID | None
    ) -> datetime:
        if workspace_id is not None:
            membership = await uow.identity.get_membership(
                workspace_id=workspace_id, user_id=user_id
            )
            if membership is None or not membership.is_active:
                raise NotFoundError("Workspace", str(workspace_id))
        now = datetime.now(UTC)
        recent = await uow.feedback.count_by_reporter_since(
            user_id, now - timedelta(hours=1)
        )
        if recent >= REPORTS_PER_HOUR:
            raise FeedbackRateLimitedError(
                f"User {user_id} sent {recent} reports in the last hour"
            )
        return now

    async def discard_if_absent(
        self, report_id: UUID, screenshot: FeedbackScreenshot, reporter_id: UUID | None
    ) -> None:
        # A failed commit acknowledgement can leave a committed report. Keep
        # its screenshot unless a fresh transaction confirms the row is absent.
        try:
            async with self._uow_factory() as uow:
                if reporter_id is not None:
                    # Wait for the submitting transaction before interpreting absence.
                    await uow.feedback.lock_reporter(reporter_id)
                report = await uow.feedback.get(report_id)
        except Exception:
            logger.exception(
                "feedback_commit_outcome_unknown",
                report_id=str(report_id),
                path=screenshot.path,
            )
            return
        if report is None:
            await self.delete_screenshot(report_id, screenshot)

    async def delete_screenshot(
        self, report_id: UUID, screenshot: FeedbackScreenshot
    ) -> None:
        try:
            await self._storage.delete(self._bucket, screenshot.path)
        except Exception:
            logger.exception(
                "feedback_screenshot_cleanup_failed",
                report_id=str(report_id),
                path=screenshot.path,
            )


__all__ = [
    "MAX_SCREENSHOT_BYTES",
    "REPORTS_PER_HOUR",
    "FeedbackSubmission",
]
