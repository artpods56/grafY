from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol
from uuid import UUID

from grafy_core.domain.feedback import FeedbackReport, FeedbackStatus
from grafy_core.domain.identity import User, Workspace
from grafy_core.ports.identity import IdentityUnitOfWorkPort


@dataclass(frozen=True, slots=True)
class FeedbackReportView:
    """A report with the people and Workspace an operator reads it by."""

    report: FeedbackReport
    reporter: User | None
    workspace: Workspace | None


class FeedbackRepositoryPort(Protocol):
    async def lock_reporter(self, reporter_user_id: UUID) -> None:
        """Serialize a reporter's rate check and insert until the transaction ends."""
        ...

    async def add(self, report: FeedbackReport) -> None: ...

    async def get(self, report_id: UUID) -> FeedbackReport | None: ...

    async def save(self, report: FeedbackReport) -> None:
        """Write back the triage fields: status, resolution and the GitHub link."""
        ...

    async def delete(self, report_id: UUID) -> FeedbackReport | None: ...

    async def list_page(
        self,
        *,
        status: FeedbackStatus | None,
        before: datetime | None,
        limit: int,
    ) -> Sequence[FeedbackReportView]:
        """Newest first; ``before`` is an exclusive bound on ``created_at``."""
        ...

    async def count_by_reporter_since(
        self, reporter_user_id: UUID, since: datetime
    ) -> int: ...


class FeedbackUnitOfWorkPort(IdentityUnitOfWorkPort, Protocol):
    @property
    def feedback(self) -> FeedbackRepositoryPort: ...


@dataclass(frozen=True, slots=True)
class FeedbackIssueScreenshot:
    """The screenshot to publish beside an issue; ``filename`` is stable per report."""

    filename: str
    data: bytes


class FeedbackIssueTrackerPort(Protocol):
    """The private tracker an operator hands a report to, for an agent to pick up."""

    @property
    def repository(self) -> str:
        """``owner/name`` of the tracker, shown to the operator before sending."""
        ...

    async def file_issue(
        self,
        *,
        title: str,
        body: str,
        screenshot: FeedbackIssueScreenshot | None,
    ) -> str:
        """File one issue and return its web URL."""
        ...


__all__ = [
    "FeedbackIssueScreenshot",
    "FeedbackIssueTrackerPort",
    "FeedbackReportView",
    "FeedbackRepositoryPort",
    "FeedbackUnitOfWorkPort",
]
