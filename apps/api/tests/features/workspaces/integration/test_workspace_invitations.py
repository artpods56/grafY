"""An invitation goes to the account the owner confirmed, or to nobody."""

from pathlib import Path
from uuid import UUID

from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.application.identity import IdentityService
from grafy_core.domain.identity import WorkspaceKind, WorkspaceRole
from grafy_core.domain.security_audit import SecurityAuditEvent, SecurityAuditOutcome
from grafy_persistence import schema
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.api.app import (
    app_with_overrides,
    auth_service,
    create_db_url,
    db,
    with_setting_values,
)
from grafy_testkit.api.sdk import asgi_client
from grafy_testkit.factories.identity import IdentitySeeder
from pydantic import SecretStr
from sqlalchemy import select


async def test_lookup_names_the_account_that_the_invitation_is_bound_to(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "invitation-confirmed.sqlite3")
    async with db(database_url) as database:
        app_settings = with_setting_values(
            settings, database_url=SecretStr(database_url)
        )
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        owner = await seeder.user(email="owner@example.test", display_name="Owner")
        alex = await seeder.user(email="shared@example.test", display_name="Alex")
        workspace = await seeder.workspace(slug="team", kind=WorkspaceKind.SHARED)
        await seeder.membership(user=owner, workspace=workspace)
        issued = await auth_service(app_settings, database).issue_session(owner.id)
        app = app_with_overrides(settings=app_settings)

        async with app.router.lifespan_context(app):
            async with asgi_client(
                app, session=issued, headers={"Origin": "http://testserver"}
            ) as client:
                lookup = await client.endpoints.workspaces.resolve_invitation_candidate(
                    workspace_id=workspace.id,
                    body=wire.WorkspaceInvitationCandidateRequest(
                        email="shared@example.test"
                    ),
                )

                created = await client.endpoints.workspaces.create_workspace_invitation(
                    workspace_id=workspace.id,
                    body=wire.WorkspaceInvitationCreateRequest(
                        email="shared@example.test",
                        role="editor",
                        expected_user_id=lookup.data.recipient.user_id,
                    ),
                )

        assert lookup.data.recipient.user_id == alex.id
        assert created.status_code == 201
        # Only the lookup names the account id; invitation rows do not.
        assert created.response.json()["recipient"] == {
            "email": "shared@example.test",
            "display_name": "Alex",
        }
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            stored = await uow.identity.list_workspace_invitations(workspace.id)
        assert [item.invitee_user_id for item in stored] == [alex.id]


async def test_invitation_is_refused_after_the_verified_email_is_reassigned(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "invitation-reassigned.sqlite3")
    async with db(database_url) as database:
        app_settings = with_setting_values(
            settings, database_url=SecretStr(database_url)
        )
        identity = IdentityService(lambda: SqlAlchemyUnitOfWork(database.sessions))
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        owner = await seeder.user(email="owner@example.test", display_name="Owner")
        workspace = await seeder.workspace(slug="team", kind=WorkspaceKind.SHARED)
        await seeder.membership(user=owner, workspace=workspace)
        alex = await identity.provision_oidc_identity(
            issuer="https://issuer.example.test",
            subject="alex",
            email="shared@example.test",
            display_name="Alex",
            email_verified=True,
        )
        issued = await auth_service(app_settings, database).issue_session(owner.id)
        app = app_with_overrides(settings=app_settings)

        async with app.router.lifespan_context(app):
            async with asgi_client(
                app, session=issued, headers={"Origin": "http://testserver"}
            ) as client:
                lookup = await client.endpoints.workspaces.resolve_invitation_candidate(
                    workspace_id=workspace.id,
                    body=wire.WorkspaceInvitationCandidateRequest(
                        email="shared@example.test"
                    ),
                )
                await identity.provision_oidc_identity(
                    issuer="https://issuer.example.test",
                    subject="alex",
                    email="alex.moved@example.test",
                    display_name="Alex",
                    email_verified=True,
                )
                blair = await identity.provision_oidc_identity(
                    issuer="https://issuer.example.test",
                    subject="blair",
                    email="shared@example.test",
                    display_name="Blair",
                    email_verified=True,
                )

                refused = await client.raw.post(
                    f"/v1/workspaces/{workspace.id}/invitations",
                    json={
                        "email": "shared@example.test",
                        "role": "owner",
                        "expected_user_id": str(lookup.data.recipient.user_id),
                    },
                )

        assert lookup.data.recipient.user_id == alex.user.id
        assert refused.status_code == 409
        problem = error_body(refused)
        assert problem.code == "identity.invitation_recipient_changed"
        assert problem.detail == (
            "This email no longer belongs to the person you confirmed"
        )
        assert str(blair.user.id) not in refused.text
        assert "Blair" not in refused.text
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            stored = await uow.identity.list_workspace_invitations(workspace.id)
        assert stored == []
        async with database.sessions() as session:
            audited = [
                (event.outcome, event.error_code)
                for event in await session.scalars(
                    select(SecurityAuditEvent).where(
                        schema.security_audit_events.c.operation
                        == "workspace.invitation.create"
                    )
                )
            ]
        assert audited == [(SecurityAuditOutcome.FAILURE, "identity_invariant")]


async def test_non_owner_cannot_probe_who_holds_an_address(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "invitation-non-owner.sqlite3")
    async with db(database_url) as database:
        app_settings = with_setting_values(
            settings, database_url=SecretStr(database_url)
        )
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        editor = await seeder.user(email="editor@example.test", display_name="Editor")
        await seeder.user(email="shared@example.test", display_name="Alex")
        workspace = await seeder.workspace(slug="team", kind=WorkspaceKind.SHARED)
        await seeder.membership(
            user=editor, workspace=workspace, role=WorkspaceRole.EDITOR
        )
        issued = await auth_service(app_settings, database).issue_session(editor.id)
        app = app_with_overrides(settings=app_settings)

        async with app.router.lifespan_context(app):
            async with asgi_client(
                app, session=issued, headers={"Origin": "http://testserver"}
            ) as client:
                denied = await client.raw.post(
                    f"/v1/workspaces/{workspace.id}/invitations",
                    json={
                        "email": "shared@example.test",
                        "role": "viewer",
                        "expected_user_id": str(UUID(int=999)),
                    },
                )

        assert denied.status_code == 403
        assert error_body(denied).code == "identity.capability_denied"
