"""Feedback reports: anyone signed in sends one, operators triage them.

A report is about the app, not about Workspace data, so it belongs to the
deployment. The routes decide who may call what: sending needs a browser
session, everything else needs operator authority. An operator can also hand a
report to the deployment's private issue tracker, which files it as an issue
for an agent to pick up.
"""

import asyncio
import io
from collections.abc import Callable, Sequence
from contextlib import AbstractAsyncContextManager
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import structlog

from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.feedback import (
    FeedbackAlreadyLinkedError,
    FeedbackClient,
    FeedbackElement,
    FeedbackIssueTrackerNotConfiguredError,
    FeedbackKind,
    FeedbackRateLimitedError,
    FeedbackReport,
    FeedbackScreenshot,
    FeedbackScreenshotError,
    FeedbackStatus,
)
from grafy_core.domain.identity import ActorContext
from grafy_core.ports.feedback import (
    FeedbackIssueScreenshot,
    FeedbackIssueTrackerPort,
    FeedbackReportView,
    FeedbackUnitOfWorkPort,
)
from grafy_core.ports.storage import FileStoragePort, SaveFileCommand

logger = structlog.get_logger(__name__)

MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024
REPORTS_PER_HOUR = 20

# Content type -> (leading bytes, stored file extension).
_SCREENSHOT_FORMATS = {
    "image/png": (b"\x89PNG\r\n\x1a\n", "png"),
    "image/jpeg": (b"\xff\xd8\xff", "jpg"),
}

OPERATOR_INSTRUCTIONS_HEADING = "### Operator instructions"


def issue_body_with_operator_instructions(body: str, *, instructions: str) -> str:
    """Append the operator's instructions to an issue body as their own section.

    The reporter's text sits fenced inside ``body`` and is data to the agent
    that picks the issue up. This section is the one channel the agent may
    follow, and only the operator send route can place text in it.
    """

    return (
        f"{body}\n"
        "\n"
        f"{OPERATOR_INSTRUCTIONS_HEADING}\n"
        "\n"
        "Written by the operator who sent this report.\n"
        "\n"
        f"{instructions}\n"
    )


class FeedbackService:
    def __init__(
        self,
        *,
        uow_factory: Callable[[], AbstractAsyncContextManager[FeedbackUnitOfWorkPort]],
        storage: FileStoragePort,
        bucket: str,
        issue_tracker: FeedbackIssueTrackerPort | None = None,
    ) -> None:
        self._uow_factory = uow_factory
        self._storage = storage
        self._bucket = bucket
        self._issue_tracker = issue_tracker
        # One API process, so one lock serializes sends: a report is linked to
        # exactly one issue even when two operators click at once.
        self._send_lock = asyncio.Lock()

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
                    await self._discard_if_absent(report_id, stored, actor.user_id)
                else:
                    await self._delete_screenshot(report_id, stored)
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

    async def _discard_if_absent(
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
            await self._delete_screenshot(report_id, screenshot)

    async def _delete_screenshot(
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

    async def list_reports(
        self,
        *,
        status: FeedbackStatus | None,
        before: datetime | None,
        limit: int,
    ) -> Sequence[FeedbackReportView]:
        async with self._uow_factory() as uow:
            return await uow.feedback.list_page(
                status=status, before=before, limit=limit
            )

    async def get_report(self, report_id: UUID) -> FeedbackReportView:
        async with self._uow_factory() as uow:
            report = await uow.feedback.get(report_id)
            if report is None:
                raise NotFoundError("Feedback report", str(report_id))
            return await self._view(uow, report)

    async def read_screenshot(self, report_id: UUID) -> tuple[str, bytes]:
        async with self._uow_factory() as uow:
            report = await uow.feedback.get(report_id)
        if report is None or report.screenshot is None:
            raise NotFoundError("Feedback screenshot", str(report_id))
        # The row can outlive its object, for example after the bucket changes.
        if await self._storage.stat(self._bucket, report.screenshot.path) is None:
            raise NotFoundError("Feedback screenshot", str(report_id))
        stream = await self._storage.load(self._bucket, report.screenshot.path)
        with stream:
            data = stream.read()
        return report.screenshot.content_type, data

    async def update_report(
        self,
        *,
        report_id: UUID,
        operator_user_id: UUID,
        status: FeedbackStatus | None,
        github_issue_url: str | None,
        replace_github_issue_url: bool,
    ) -> FeedbackReportView:
        """Resolve, reopen, or link a report to the GitHub issue filed for it.

        ``replace_github_issue_url`` says whether the caller sent the field at all,
        so an absent field leaves the link alone and an explicit ``None`` clears it.
        """

        async with self._uow_factory() as uow:
            report = await uow.feedback.get(report_id)
            if report is None:
                raise NotFoundError("Feedback report", str(report_id))
            if (
                status is FeedbackStatus.RESOLVED
                and report.status is FeedbackStatus.OPEN
            ):
                report.resolve(by_user_id=operator_user_id, at=datetime.now(UTC))
            if (
                status is FeedbackStatus.OPEN
                and report.status is FeedbackStatus.RESOLVED
            ):
                report.reopen()
            if replace_github_issue_url:
                report.github_issue_url = github_issue_url
            await uow.feedback.save(report)
            view = await self._view(uow, report)
            await uow.commit()
        return view

    @property
    def issue_repository(self) -> str | None:
        if self._issue_tracker is None:
            return None
        return self._issue_tracker.repository

    async def send_to_issue_tracker(
        self,
        *,
        report_id: UUID,
        title: str,
        body: str,
        include_screenshot: bool,
        operator_instructions: str = "",
    ) -> FeedbackReportView:
        """File the report as an issue in the tracker and link the report to it.

        The tracker is called outside any open unit of work: a network call must
        not hold a database transaction. The link is written afterwards, in its
        own unit of work, so a failed save never rolls the issue back.
        """

        if self._issue_tracker is None:
            raise FeedbackIssueTrackerNotConfiguredError(
                "No feedback issue tracker is configured on this deployment"
            )
        if operator_instructions:
            body = issue_body_with_operator_instructions(
                body, instructions=operator_instructions
            )
        async with self._send_lock:
            async with self._uow_factory() as uow:
                report = await uow.feedback.get(report_id)
                if report is None:
                    raise NotFoundError("Feedback report", str(report_id))
                if report.github_issue_url is not None:
                    raise FeedbackAlreadyLinkedError(
                        f"Feedback report {report_id} is already linked to "
                        f"{report.github_issue_url}"
                    )
            screenshot = None
            if include_screenshot and report.screenshot is not None:
                # read_screenshot re-reads the report and raises the same
                # NotFoundError when the stored object is gone.
                _content_type, data = await self.read_screenshot(report_id)
                filename = report.screenshot.path.rsplit("/", 1)[-1]
                screenshot = FeedbackIssueScreenshot(filename=filename, data=data)
            issue_url = await self._issue_tracker.file_issue(
                title=title, body=body, screenshot=screenshot
            )
            try:
                async with self._uow_factory() as uow:
                    report = await uow.feedback.get(report_id)
                    if report is None:
                        raise NotFoundError("Feedback report", str(report_id))
                    report.github_issue_url = issue_url
                    await uow.feedback.save(report)
                    view = await self._view(uow, report)
                    await uow.commit()
            except Exception:
                # The issue exists; only the link failed. Keep the URL in the log
                # so an operator can attach it by hand.
                logger.exception(
                    "feedback_issue_link_failed",
                    report_id=str(report_id),
                    issue_url=issue_url,
                )
                raise
            return view

    async def delete_report(self, report_id: UUID) -> None:
        report = None
        try:
            async with self._uow_factory() as uow:
                report = await uow.feedback.delete(report_id)
                if report is None:
                    raise NotFoundError("Feedback report", str(report_id))
                await uow.commit()
        except (Exception, asyncio.CancelledError):
            if report is not None and report.screenshot is not None:
                await self._discard_if_absent(report_id, report.screenshot, None)
            raise
        if report.screenshot is not None:
            await self._delete_screenshot(report_id, report.screenshot)

    async def _view(
        self, uow: FeedbackUnitOfWorkPort, report: FeedbackReport
    ) -> FeedbackReportView:
        reporter = None
        if report.reporter_user_id is not None:
            reporter = await uow.identity.get_user(report.reporter_user_id)
        workspace = None
        if report.workspace_id is not None:
            workspace = await uow.identity.get_workspace(report.workspace_id)
        return FeedbackReportView(report=report, reporter=reporter, workspace=workspace)


__all__ = [
    "MAX_SCREENSHOT_BYTES",
    "REPORTS_PER_HOUR",
    "FeedbackService",
]
