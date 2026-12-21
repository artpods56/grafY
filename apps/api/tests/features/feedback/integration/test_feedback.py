import asyncio
from pathlib import Path

import pytest
from sqlalchemy import event

from grafy_api.features.feedback.service import FeedbackService
from grafy_api.features.feedback.submission import REPORTS_PER_HOUR
from grafy_core.domain.errors import NotFoundError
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
from grafy_core.ports.feedback import FeedbackIssueScreenshot, FeedbackReportView
from grafy_core.ports.storage import SaveFileCommand, StoredFile
from grafy_persistence.adapters.repositories.feedback import SqlFeedbackRepository
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_storage.adapters.local import LocalFileObjectStore
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.fakes.transactions import GuardedStorage, active_uows, guarded_uow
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


def _service(
    database: Database, root: Path, tracker: FakeIssueTracker | None = None
) -> FeedbackService:
    return FeedbackService(
        uow_factory=lambda: guarded_uow(SqlAlchemyUnitOfWork(database.sessions)),
        storage=GuardedStorage(LocalFileObjectStore(root)),
        bucket="feedback-tests",
        issue_tracker=tracker,
    )


@pytest.mark.parametrize("with_screenshot", [False, True])
async def test_parallel_submissions_share_the_hourly_limit(
    database: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    with_screenshot: bool,
) -> None:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    user = await IdentitySeeder(uow_factory).user()
    service = _service(database, tmp_path)

    async def send(screenshot: tuple[str, bytes] | None = None) -> FeedbackReport:
        return await service.submit(
            actor=ActorContext(user_id=user.id),
            kind=FeedbackKind.OTHER,
            message="One more report",
            page_path="/",
            client=CLIENT,
            workspace_id=None,
            element=None,
            screenshot=screenshot,
        )

    for _ in range(REPORTS_PER_HOUR - 1):
        await send()

    # Every upload passes preflight before any of the four inserts can start.
    barrier = asyncio.Barrier(4)
    save = LocalFileObjectStore.save
    saves = 0

    async def stage(
        storage: LocalFileObjectStore, command: SaveFileCommand
    ) -> StoredFile:
        nonlocal saves
        saves += 1
        stored = await save(storage, command)
        if with_screenshot and saves <= 4:
            await barrier.wait()
        return stored

    monkeypatch.setattr(LocalFileObjectStore, "save", stage)
    screenshot = ("image/png", PNG) if with_screenshot else None
    outcomes = await asyncio.gather(
        *(send(screenshot) for _ in range(4)), return_exceptions=True
    )
    assert sum(isinstance(result, FeedbackReport) for result in outcomes) == 1
    assert sum(isinstance(result, FeedbackRateLimitedError) for result in outcomes) == 3
    reports = await service.list_reports(status=None, before=None, limit=100)
    assert len(reports) == REPORTS_PER_HOUR
    assert len(list(tmp_path.rglob("*.png"))) == int(with_screenshot)
    if with_screenshot:
        assert await service.read_screenshot(reports[0].report.id) == ("image/png", PNG)
    with pytest.raises(FeedbackRateLimitedError):
        await send(("image/png", PNG))
    assert saves == (4 if with_screenshot else 0)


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
    service = _service(database, storage_root)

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


async def test_membership_is_checked_before_and_after_upload(
    database: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    seeder = IdentitySeeder(uow_factory)
    user = await seeder.user()
    workspace = await seeder.workspace()
    service = _service(database, tmp_path)
    save = LocalFileObjectStore.save
    saved: list[str] = []

    async def revoke_during_upload(
        storage: LocalFileObjectStore, command: SaveFileCommand
    ) -> StoredFile:
        stored = await save(storage, command)
        saved.append(stored.path)
        async with uow_factory() as uow:
            membership = await uow.identity.get_membership(
                workspace_id=workspace.id, user_id=user.id
            )
            assert membership is not None
            membership.revoke()
            await uow.commit()
        return stored

    monkeypatch.setattr(LocalFileObjectStore, "save", revoke_during_upload)

    async def submit() -> FeedbackReport:
        return await service.submit(
            actor=ActorContext(user_id=user.id),
            kind=FeedbackKind.BUG,
            message="Broken",
            page_path="/",
            client=CLIENT,
            workspace_id=workspace.id,
            element=None,
            screenshot=("image/png", PNG),
        )

    with pytest.raises(NotFoundError):
        await submit()
    assert saved == []

    await seeder.membership(user=user, workspace=workspace)
    with pytest.raises(NotFoundError):
        await submit()
    assert len(saved) == 1
    assert not list(tmp_path.rglob("*.png"))
    assert await service.list_reports(status=None, before=None, limit=10) == []


async def test_report_page_loads_people_and_workspaces_in_one_statement(
    database: Database, tmp_path: Path
) -> None:
    def uow_factory() -> SqlAlchemyUnitOfWork:
        return SqlAlchemyUnitOfWork(database.sessions)

    seeder = IdentitySeeder(uow_factory)
    service = _service(database, tmp_path)
    for index in range(3):
        user = await seeder.user(email=f"user{index}@example.test")
        workspace = await seeder.workspace(slug=f"report-{index}")
        await seeder.membership(user=user, workspace=workspace)
        await service.submit(
            actor=ActorContext(user_id=user.id),
            kind=FeedbackKind.BUG,
            message="Broken",
            page_path="/",
            client=CLIENT,
            workspace_id=workspace.id,
            element=None,
            screenshot=None,
        )

    statements: list[str] = []

    def record(_conn: object, _cursor: object, statement: str, *_args: object) -> None:
        statements.append(statement)

    engine = database.engine.sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        page = await service.list_reports(status=None, before=None, limit=10)
    finally:
        event.remove(engine, "before_cursor_execute", record)

    assert len(statements) == 1
    assert len(page) == 3
    for view in page:
        assert view.reporter is not None
        assert view.reporter.id == view.report.reporter_user_id
        assert view.workspace is not None
        assert view.workspace.id == view.report.workspace_id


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
        assert active_uows.get() == 0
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
    service = _service(database, tmp_path, tracker)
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


@pytest.mark.parametrize("committed", [True, False])
async def test_interrupted_commit_only_discards_an_unreferenced_screenshot(
    database: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, committed: bool
) -> None:
    service, first = await _service_with_report(database, tmp_path, None)
    assert first.reporter_user_id is not None
    commit = SqlAlchemyUnitOfWork.commit

    async def interrupt_commit(uow: SqlAlchemyUnitOfWork) -> None:
        if committed:
            await commit(uow)
        raise asyncio.CancelledError

    monkeypatch.setattr(SqlAlchemyUnitOfWork, "commit", interrupt_commit)
    with pytest.raises(asyncio.CancelledError):
        await service.submit(
            actor=ActorContext(user_id=first.reporter_user_id),
            kind=FeedbackKind.BUG,
            message="Another report",
            page_path="/",
            client=CLIENT,
            workspace_id=None,
            element=None,
            screenshot=("image/png", PNG),
        )
    reports = await service.list_reports(status=None, before=None, limit=10)
    assert len(reports) == 1 + int(committed)
    assert len(list(tmp_path.rglob("*.png"))) == len(reports)
    for view in reports:
        assert await service.read_screenshot(view.report.id) == ("image/png", PNG)


async def test_delete_rollback_preserves_the_screenshot(
    database: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, report = await _service_with_report(database, tmp_path, None)

    async def fail_commit(_uow: SqlAlchemyUnitOfWork) -> None:
        raise RuntimeError("commit failed")

    monkeypatch.setattr(SqlAlchemyUnitOfWork, "commit", fail_commit)
    with pytest.raises(RuntimeError, match="commit failed"):
        await service.delete_report(report.id)
    assert await service.read_screenshot(report.id) == ("image/png", PNG)


@pytest.mark.parametrize("delete_fails", [False, True])
async def test_screenshot_cleanup_follows_committed_report_deletion(
    database: Database,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    delete_fails: bool,
) -> None:
    service, report = await _service_with_report(database, tmp_path, None)
    delete = LocalFileObjectStore.delete
    observed: list[FeedbackReport | None] = []

    async def check_row(storage: LocalFileObjectStore, bucket: str, path: str) -> None:
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            observed.append(await uow.feedback.get(report.id))
        if delete_fails:
            raise OSError("delete failed")
        await delete(storage, bucket, path)

    monkeypatch.setattr(LocalFileObjectStore, "delete", check_row)
    await service.delete_report(report.id)
    assert observed == [None]
    assert len(list(tmp_path.rglob("*.png"))) == int(delete_fails)
    with pytest.raises(NotFoundError):
        await service.get_report(report.id)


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


async def test_only_the_winning_delete_cleans_up_the_file(
    database: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, report = await _service_with_report(database, tmp_path, None)
    deleted: list[str] = []
    delete = LocalFileObjectStore.delete

    async def record(storage: LocalFileObjectStore, bucket: str, path: str) -> None:
        deleted.append(path)
        await delete(storage, bucket, path)

    monkeypatch.setattr(LocalFileObjectStore, "delete", record)
    results = await asyncio.gather(
        service.delete_report(report.id),
        service.delete_report(report.id),
        return_exceptions=True,
    )
    assert sum(result is None for result in results) == 1
    assert sum(isinstance(result, NotFoundError) for result in results) == 1
    assert report.screenshot is not None
    assert deleted == [report.screenshot.path]


async def test_delete_losing_commit_acknowledgement_checks_the_row_before_cleanup(
    database: Database, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, report = await _service_with_report(database, tmp_path, None)
    commit = SqlAlchemyUnitOfWork.commit

    async def lose_ack(uow: SqlAlchemyUnitOfWork) -> None:
        await commit(uow)
        raise asyncio.CancelledError

    monkeypatch.setattr(SqlAlchemyUnitOfWork, "commit", lose_ack)
    with pytest.raises(asyncio.CancelledError):
        await service.delete_report(report.id)
    with pytest.raises(NotFoundError):
        await service.get_report(report.id)
    assert not list(tmp_path.rglob("*.png"))
