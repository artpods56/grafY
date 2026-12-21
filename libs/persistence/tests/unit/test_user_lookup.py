from unittest.mock import Mock
from uuid import uuid4

from grafy_core.domain.identity import User
from grafy_persistence.database import Database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.persistence.database import database as _database_fixture
from sqlalchemy import event

database = _database_fixture


async def test_get_users_reads_only_requested_records_in_one_query(
    database: Database,
) -> None:
    active = User(display_name="Ada")
    disabled = User(display_name="Grace", active=False)
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await uow.identity.add_user(active)
        await uow.identity.add_user(disabled)
        await uow.identity.add_user(User(display_name="Other"))
        await uow.commit()
    user_ids = frozenset({active.id, disabled.id, uuid4()})
    executed = Mock()
    event.listen(database.engine.sync_engine, "before_cursor_execute", executed)

    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        users = await uow.identity.get_users(user_ids)

    executed.assert_called_once()
    assert users == {active.id: active, disabled.id: disabled}
