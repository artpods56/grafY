import asyncio
from pathlib import Path

import pytest

from grafy_api.feedback import FeedbackReportView, FeedbackService
from grafy_core.domain.feedback import (
    FeedbackAlreadyLinkedError,
    FeedbackClient,
    FeedbackIssueTrackerError,
    FeedbackIssueTrackerNotConfiguredError,
    FeedbackKind,
    FeedbackRateLimitedError,
    FeedbackReport,
)
from grafy_core.domain.identity import ActorContext
from grafy_core.ports.feedback import FeedbackIssueScreenshot
from grafy_persistence.adapters.repositories.feedback import SqlFeedbackRepository
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_storage.adapters.local import LocalFileObjectStore
from tests.support.factories.identity import IdentitySeeder
from grafy_testkit.persistence.database import database as _database_fixture

database = _database_fixture

CLIENT = FeedbackClient(
    viewport_width=1280,
    viewport_height=800,
    device_pixel_ratio=2,
    user_agent="pytest",
    color_scheme="light",
)
PNG = b"\x89PNG\r\n\x1a\n"


async def test_parallel_submissions_share_the_hourly_limit(
    database: Database, tmp_path: Path
) -> None:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    user = await IdentitySeeder(uow_factory).user()
    service = FeedbackService(
        uow_factory=uow_factory,
        storage=LocalFileObjectStore(tmp_path),
        bucket="feedback-tests",
    )

    async def send() -> FeedbackReport:
        return await service.submit(
            actor=ActorContext(user_id=user.id),
            kind=FeedbackKind.OTHER,
            message="One more report",
            page_path="/",
            client=CLIENT,
            workspace_id=None,
            element=None,
            screenshot=None,
        )

    for _ in range(19):
        await send()
    outcomes = await asyncio.gather(
        send(), send(), send(), send(), return_exceptions=True
    )
    assert sum(isinstance(result, FeedbackReport) for result in outcomes) == 1
    assert sum(isinstance(result, FeedbackRateLimitedError) for result in outcomes) == 3
    assert len(await service.list_reports(status=None, before=None, limit=100)) == 20


@pytest.mark.parametrize("delete_fails", [False, True])
async def test_an_insert_failure_attempts_cleanup_and_preserves_the_insert_error(
    database: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    delete_fails: bool,
) -> None:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    user = await IdentitySeeder(uow_factory).user()
    storage_root = tmp_path / "objects"
    service = FeedbackService(
        uow_factory=uow_factory,
        storage=LocalFileObjectStore(storage_root),
        bucket="feedback-tests",
    )

    async def fail_add(
        _repository: SqlFeedbackRepository, report: FeedbackReport
    ) -> None:
        assert report.screenshot is not None
        assert (
            storage_root / "feedback-tests" / report.screenshot.path
        ).read_bytes() == PNG
        raise RuntimeError("insert failed")

    async def fail_delete(
        _storage: LocalFileObjectStore, _bucket: str, _path: str
    ) -> None:
        raise OSError("delete failed")

    monkeypatch.setattr(SqlFeedbackRepository, "add", fail_add)
    if delete_fails:
        monkeypatch.setattr(LocalFileObjectStore, "delete", fail_delete)

    with pytest.raises(RuntimeError, match="insert failed"):
        await service.submit(
            actor=ActorContext(user_id=user.id),
            kind=FeedbackKind.BUG,
            message="The Run button stays disabled",
            page_path="/projects/new",
            client=CLIENT,
            workspace_id=None,
            element=None,
            screenshot=("image/png", PNG),
        )
    assert len(list(storage_root.rglob("*.png"))) == int(delete_fails)
    assert await service.list_reports(status=None, before=None, limit=10) == []


ISSUE_URL = "https://github.com/octo/private/issues/1"


class FakeIssueTracker:
    """Records ``file_issue`` calls; ``release`` can hold one call mid-flight."""

    def __init__(self, url: str = ISSUE_URL, error: Exception | None = None) -> None:
        self.repository = "octo/private"
        self.url = url
        self.error = error
        self.calls: list[tuple[str, str, FeedbackIssueScreenshot | None]] = []
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()

    async def file_issue(
        self,
        *,
        title: str,
        body: str,
        screenshot: FeedbackIssueScreenshot | None,
    ) -> str:
        self.calls.append((title, body, screenshot))
        self.entered.set()
        await self.release.wait()
        if self.error is not None:
            raise self.error
        return self.url


async def _service_with_report(
    database: Database, tmp_path: Path, tracker: FakeIssueTracker | None
) -> tuple[FeedbackService, FeedbackReport]:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    user = await IdentitySeeder(uow_factory).user()
    service = FeedbackService(
        uow_factory=uow_factory,
        storage=LocalFileObjectStore(tmp_path),
        bucket="feedback-tests",
        issue_tracker=tracker,
    )
    report = await service.submit(
        actor=ActorContext(user_id=user.id),
        kind=FeedbackKind.BUG,
        message="The Run button stays disabled",
        page_path="/projects/new",
        client=CLIENT,
        workspace_id=None,
        element=None,
        screenshot=("image/png", PNG),
    )
    return service, report


async def test_sending_without_a_configured_tracker_is_refused(
    database: Database, tmp_path: Path
) -> None:
    service, report = await _service_with_report(database, tmp_path, None)

    assert service.issue_repository is None
    with pytest.raises(FeedbackIssueTrackerNotConfiguredError):
        await service.send_to_issue_tracker(
            report_id=report.id, title="Broken", body="Steps", include_screenshot=True
        )


async def test_a_send_files_the_issue_and_stores_the_link(
    database: Database, tmp_path: Path
) -> None:
    tracker = FakeIssueTracker()
    service, report = await _service_with_report(database, tmp_path, tracker)

    assert service.issue_repository == "octo/private"
    view = await service.send_to_issue_tracker(
        report_id=report.id, title="Broken", body="Steps", include_screenshot=True
    )

    assert view.report.github_issue_url == ISSUE_URL
    [(title, body, screenshot)] = tracker.calls
    assert (title, body) == ("Broken", "Steps")
    assert screenshot is not None
    assert screenshot.filename == f"{report.id}.png"
    assert screenshot.data == PNG
    stored = await service.get_report(report.id)
    assert stored.report.github_issue_url == ISSUE_URL


async def test_a_send_without_the_screenshot_passes_none(
    database: Database, tmp_path: Path
) -> None:
    tracker = FakeIssueTracker()
    service, report = await _service_with_report(database, tmp_path, tracker)

    await service.send_to_issue_tracker(
        report_id=report.id, title="Broken", body="Steps", include_screenshot=False
    )

    [(_title, _body, screenshot)] = tracker.calls
    assert screenshot is None


async def test_a_send_appends_the_operator_instructions_section(
    database: Database, tmp_path: Path
) -> None:
    tracker = FakeIssueTracker()
    service, report = await _service_with_report(database, tmp_path, tracker)

    await service.send_to_issue_tracker(
        report_id=report.id,
        title="Broken",
        body="Steps",
        include_screenshot=False,
        operator_instructions="Run the tiler tests too.",
    )

    [(_title, body, _screenshot)] = tracker.calls
    assert body == (
        "Steps\n"
        "\n"
        "### Operator instructions\n"
        "\n"
        "Written by the operator who sent this report.\n"
        "\n"
        "Run the tiler tests too.\n"
    )


async def test_two_concurrent_sends_file_exactly_one_issue(
    database: Database, tmp_path: Path
) -> None:
    tracker = FakeIssueTracker()
    tracker.release.clear()
    service, report = await _service_with_report(database, tmp_path, tracker)

    first = asyncio.create_task(
        service.send_to_issue_tracker(
            report_id=report.id, title="Broken", body="Steps", include_screenshot=False
        )
    )
    await tracker.entered.wait()
    second = asyncio.create_task(
        service.send_to_issue_tracker(
            report_id=report.id, title="Broken", body="Steps", include_screenshot=False
        )
    )
    tracker.release.set()
    outcomes = await asyncio.gather(first, second, return_exceptions=True)

    assert len(tracker.calls) == 1
    views: list[FeedbackReportView] = []
    refused: list[FeedbackAlreadyLinkedError] = []
    for outcome in outcomes:
        if isinstance(outcome, FeedbackAlreadyLinkedError):
            refused.append(outcome)
        else:
            assert isinstance(outcome, FeedbackReportView)
            views.append(outcome)
    assert len(views) == 1
    assert len(refused) == 1
    assert views[0].report.github_issue_url == ISSUE_URL


async def test_unlinking_the_report_allows_sending_again(
    database: Database, tmp_path: Path
) -> None:
    tracker = FakeIssueTracker()
    service, report = await _service_with_report(database, tmp_path, tracker)
    assert report.reporter_user_id is not None
    await service.send_to_issue_tracker(
        report_id=report.id, title="Broken", body="Steps", include_screenshot=False
    )

    await service.update_report(
        report_id=report.id,
        operator_user_id=report.reporter_user_id,
        status=None,
        github_issue_url=None,
        replace_github_issue_url=True,
    )
    tracker.url = "https://github.com/octo/private/issues/2"
    view = await service.send_to_issue_tracker(
        report_id=report.id, title="Broken", body="Steps", include_screenshot=False
    )

    assert view.report.github_issue_url == "https://github.com/octo/private/issues/2"
    assert len(tracker.calls) == 2


async def test_a_tracker_failure_leaves_the_report_unlinked(
    database: Database, tmp_path: Path
) -> None:
    tracker = FakeIssueTracker(
        error=FeedbackIssueTrackerError("GitHub POST answered 500")
    )
    service, report = await _service_with_report(database, tmp_path, tracker)

    with pytest.raises(FeedbackIssueTrackerError, match="500"):
        await service.send_to_issue_tracker(
            report_id=report.id, title="Broken", body="Steps", include_screenshot=True
        )

    stored = await service.get_report(report.id)
    assert stored.report.github_issue_url is None
