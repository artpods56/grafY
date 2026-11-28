import asyncio
from pathlib import Path

import pytest

from grafy_api.feedback import FeedbackService
from grafy_core.domain.feedback import (
    FeedbackClient,
    FeedbackKind,
    FeedbackRateLimitedError,
    FeedbackReport,
)
from grafy_core.domain.identity import ActorContext
from grafy_persistence.adapters.repositories.feedback import SqlFeedbackRepository
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_storage.adapters.local import LocalFileObjectStore
from tests.support.factories.identity import IdentitySeeder
from tests.support.persistence import database as _database_fixture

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
