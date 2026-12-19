from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import delete

from grafy_core.domain.feedback import (
    FeedbackClient,
    FeedbackElement,
    FeedbackKind,
    FeedbackRect,
    FeedbackReport,
    FeedbackScreenshot,
    FeedbackStatus,
)
from grafy_persistence.database import Database
from grafy_persistence.schema import users, workspaces
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.persistence.database import WORKSPACE_ONE
from grafy_testkit.persistence.database import database as _database_fixture

database = _database_fixture


async def test_feedback_reports_round_trip_and_outlive_context(
    database: Database,
) -> None:
    reporter = await IdentitySeeder(
        lambda: SqlAlchemyUnitOfWork(database.sessions)
    ).user()
    now = datetime(2026, 11, 28, 10, 30, tzinfo=UTC)
    newest = FeedbackReport(
        id=UUID(int=2),
        kind=FeedbackKind.BUG,
        message="The Run button stays disabled",
        page_path="/projects/new",
        client=FeedbackClient(
            viewport_width=1280,
            viewport_height=800,
            device_pixel_ratio=2,
            user_agent="pytest",
            color_scheme="light",
        ),
        element=FeedbackElement(
            tag="button",
            selector="#run",
            rect=FeedbackRect(x=10, y=20, width=80, height=32),
        ),
        screenshot=FeedbackScreenshot("feedback/run.png", "image/png", 200),
        reporter_user_id=reporter.id,
        workspace_id=WORKSPACE_ONE,
        created_at=now,
    )
    older = replace(
        newest,
        id=UUID(int=1),
        created_at=now - timedelta(minutes=30),
        element=None,
        screenshot=None,
    )
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await uow.feedback.lock_reporter(reporter.id)
        await uow.feedback.add(older)
        await uow.feedback.add(newest)
        await uow.commit()

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.feedback.get(newest.id) == newest
        [view] = await uow.feedback.list_page(status=None, before=None, limit=1)
        assert view.report == newest
        assert view.reporter is not None
        assert view.reporter.id == reporter.id
        assert view.workspace is not None
        assert view.workspace.id == WORKSPACE_ONE
        [previous] = await uow.feedback.list_page(
            status=FeedbackStatus.OPEN, before=now, limit=2
        )
        assert previous.report == older
        assert (
            await uow.feedback.count_by_reporter_since(
                reporter.id, now - timedelta(minutes=1)
            )
            == 1
        )
        newest.resolve(by_user_id=reporter.id, at=now + timedelta(minutes=1))
        await uow.feedback.save(newest)
        await uow.commit()

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        [resolved] = await uow.feedback.list_page(
            status=FeedbackStatus.RESOLVED, before=None, limit=2
        )
        assert resolved.report == newest
        newest.reopen()
        await uow.feedback.save(newest)
        await uow.commit()

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.feedback.get(newest.id) == newest
        newest.resolve(by_user_id=reporter.id, at=now + timedelta(minutes=2))
        await uow.feedback.save(newest)
        await uow.commit()

    async with database.engine.begin() as connection:
        await connection.execute(delete(users).where(users.c.id == reporter.id))
        await connection.execute(
            delete(workspaces).where(workspaces.c.id == WORKSPACE_ONE)
        )

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.feedback.get(newest.id) == replace(
            newest,
            reporter_user_id=None,
            workspace_id=None,
            resolved_by_user_id=None,
        )
        page = await uow.feedback.list_page(status=None, before=None, limit=2)
        assert [view.report.id for view in page] == [newest.id, older.id]
        assert all(view.workspace is None and view.reporter is None for view in page)
        await uow.feedback.delete(newest.id)
        await uow.commit()

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        assert await uow.feedback.get(newest.id) is None
