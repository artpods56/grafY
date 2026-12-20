"""HTTP surface of operator-only user disable and re-enable."""

from pathlib import Path

from grafy_api.features.auth.contracts import IssuedSession
from grafy_api.shared.settings import Settings
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.api.app import (
    auth_service,
    create_db_url,
    db,
    sdk_with_overrides,
    with_setting_values,
)
from grafy_testkit.factories.identity import IdentitySeeder
from pydantic import SecretStr

OPERATOR_EMAIL = "ops@example.test"


def _csrf_headers(issued: IssuedSession) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": issued.csrf_value}


def _settings(settings: Settings, database_url: str) -> Settings:
    return with_setting_values(
        settings,
        database_url=SecretStr(database_url),
        operator_emails=(OPERATOR_EMAIL,),
    )


async def test_an_operator_disables_and_re_enables_a_user_over_http(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "admin-users.sqlite3")
    async with db(database_url) as database:
        app_settings = _settings(settings, database_url)
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        operator = await seeder.user(email=OPERATOR_EMAIL)
        target = await seeder.user(email="target@example.test")
        auth = auth_service(app_settings, database)
        operator_session = await auth.issue_session(operator.id)
        target_session = await auth.issue_session(target.id)

        with sdk_with_overrides(settings=app_settings) as api:
            api.authenticate(operator_session)
            headers = _csrf_headers(operator_session)

            seen = api.admin.get_user(user_id=target.id)
            assert seen.status_code == 200
            assert seen.data.active is True

            disabled = api.admin.disable_user(user_id=target.id, headers=headers)
            assert disabled.status_code == 200
            assert disabled.data.id == target.id
            assert disabled.data.active is False

            after_disable = api.admin.get_user(user_id=target.id)

            assert after_disable.data.active is False

            # The disabled user's own session no longer authenticates.
            api.authenticate(target_session)

            expired_session = api.raw.get("/v1/auth/session")

            assert expired_session.status_code == 401

            api.authenticate(operator_session)
            enabled = api.admin.enable_user(user_id=target.id, headers=headers)
            assert enabled.status_code == 200
            assert enabled.data.active is True

            self_disable = api.raw.post(
                f"/v1/admin/users/{operator.id}/disable", headers=headers
            )
            assert self_disable.status_code == 409


async def test_admin_routes_refuse_non_operators_and_anonymous_callers(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "admin-users-denied.sqlite3")
    async with db(database_url) as database:
        app_settings = _settings(settings, database_url)
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        member = await seeder.user(email="member@example.test")
        target = await seeder.user(email="target@example.test")
        auth = auth_service(app_settings, database)
        member_session = await auth.issue_session(member.id)

        with sdk_with_overrides(settings=app_settings) as api:
            anonymous_read = api.raw.get(f"/v1/admin/users/{target.id}")
            anonymous_disable = api.raw.post(f"/v1/admin/users/{target.id}/disable")

            assert anonymous_read.status_code == 401
            assert anonymous_disable.status_code in {401, 403}

            api.authenticate(member_session)
            headers = _csrf_headers(member_session)

            forbidden_read = api.raw.get(f"/v1/admin/users/{target.id}")
            forbidden_disable = api.raw.post(
                f"/v1/admin/users/{target.id}/disable", headers=headers
            )
            forbidden_enable = api.raw.post(
                f"/v1/admin/users/{target.id}/enable", headers=headers
            )

            assert forbidden_read.status_code == 403
            assert forbidden_disable.status_code == 403
            assert forbidden_enable.status_code == 403

        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            stored = await uow.identity.get_user(target.id)
        assert stored is not None and stored.active
