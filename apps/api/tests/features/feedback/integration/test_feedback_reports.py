"""HTTP surface of feedback reports: anyone signed in sends one, operators triage."""

import json
from pathlib import Path

import pytest
from grafy_api.adapters.github_feedback import GitHubFeedbackIssueTracker
from grafy_api.features.auth.contracts import IssuedSession
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.domain.identity import WorkspaceRole
from grafy_core.ports.feedback import FeedbackIssueScreenshot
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
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 32
CLIENT = {
    "viewport_width": 1280,
    "viewport_height": 800,
    "device_pixel_ratio": 2,
    "user_agent": "pytest",
    "color_scheme": "dark",
}
ELEMENT = {
    "tag": "button",
    "selector": "main > button:nth-of-type(2)",
    "label": "Run",
    "role": "button",
    "test_id": None,
    "canvas_item_id": "node-1",
    "text": "Run",
    "rect": {"x": 10, "y": 20, "width": 80, "height": 32},
}


BUG_REPORT: dict[str, object] = {
    "kind": "bug",
    "message": "The run button does nothing",
    "page_path": "/workspaces/demo/projects/1",
    "element": ELEMENT,
    "client": CLIENT,
}


def _csrf_headers(issued: IssuedSession) -> dict[str, str]:
    return {"Origin": "http://testserver", "X-CSRF-Token": issued.csrf_value}


def _settings(settings: Settings, database_url: str, tmp_path: Path) -> Settings:
    return with_setting_values(
        settings,
        database_url=SecretStr(database_url),
        operator_emails=(OPERATOR_EMAIL,),
        workspace=tmp_path / "workspace",
    )


async def test_a_member_sends_feedback_and_an_operator_triages_it(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "feedback.sqlite3")
    async with db(database_url) as database:
        app_settings = _settings(settings, database_url, tmp_path)
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        operator = await seeder.user(email=OPERATOR_EMAIL)
        member = await seeder.user(email="member@example.test")
        workspace = await seeder.workspace(slug="history-lab", name="History lab")
        await seeder.membership(
            user=member, workspace=workspace, role=WorkspaceRole.EDITOR
        )
        auth = auth_service(app_settings, database)
        operator_session = await auth.issue_session(operator.id)
        member_session = await auth.issue_session(member.id)

        with sdk_with_overrides(settings=app_settings) as api:
            api.authenticate(member_session)
            sent = api.feedback.submit_feedback(
                data={
                    "report": json.dumps(
                        {**BUG_REPORT, "workspace_id": str(workspace.id)}
                    )
                },
                files={"screenshot": ("shot.png", PNG, "image/png")},
                headers=_csrf_headers(member_session),
            )
            assert sent.status_code == 201, sent.text
            report_id = sent.data.id
            report_path = f"/v1/admin/feedback/{report_id}"

            api.authenticate(operator_session)
            headers = _csrf_headers(operator_session)
            listed = api.feedback.list_feedback_reports()
            assert listed.status_code == 200
            [item] = listed.data.items
            assert item.id == report_id
            assert item.status == "open"
            assert item.reporter is not None
            assert item.workspace is not None
            assert item.element is not None
            assert item.screenshot is not None
            assert item.reporter.email == "member@example.test"
            assert item.workspace.slug == "history-lab"
            assert item.element.canvas_item_id == "node-1"
            assert listed.response.json()["items"][0]["screenshot"] == {
                "content_type": "image/png",
                "byte_size": len(PNG),
            }

            shot = api.feedback.get_feedback_screenshot(report_id=report_id)
            assert shot.status_code == 200
            assert shot.content == PNG
            assert shot.headers["content-type"] == "image/png"
            assert shot.headers["cache-control"] == "private, no-store"
            assert shot.headers["x-content-type-options"] == "nosniff"
            assert shot.headers["content-disposition"] == "inline"

            issue_url = "https://github.com/artpods56/grafY/issues/1"
            resolved = api.feedback.update_feedback_report(
                report_id=report_id,
                body=wire.FeedbackReportUpdate(
                    status="resolved", github_issue_url=issue_url
                ),
                headers=headers,
            )
            assert resolved.status_code == 200
            resolved_body = resolved.data
            assert resolved_body.status == "resolved"
            assert resolved_body.resolved_at is not None
            assert resolved_body.github_issue_url == issue_url
            open_reports = api.feedback.list_feedback_reports(status="open")
            assert open_reports.data.items == []
            resolved_reports = api.feedback.list_feedback_reports(status="resolved")
            assert len(resolved_reports.data.items) == 1

            reopened = api.feedback.update_feedback_report(
                report_id=report_id,
                body=wire.FeedbackReportUpdate(status="open"),
                headers=headers,
            )
            reopened_body = reopened.data
            assert reopened_body.status == "open"
            assert reopened_body.resolved_at is None
            assert reopened_body.github_issue_url == issue_url

            unlinked = api.feedback.update_feedback_report(
                report_id=report_id,
                body=wire.FeedbackReportUpdate(github_issue_url=None),
                headers=headers,
            )
            assert unlinked.data.github_issue_url is None
            not_github = api.raw.patch(
                report_path,
                json={"github_issue_url": "https://example.com/issues/1"},
                headers=headers,
            )
            assert not_github.status_code == 422

            # A row whose object is gone answers 404 rather than failing.
            [stored] = (tmp_path / "workspace").rglob(f"{report_id}.png")
            stored.unlink()

            missing_screenshot = api.raw.get(f"{report_path}/screenshot")

            assert missing_screenshot.status_code == 404
            stored.write_bytes(PNG)

            deleted = api.feedback.delete_feedback_report(
                report_id=report_id, headers=headers
            )
            assert deleted.status_code == 204

            deleted_report = api.raw.get(report_path)
            deleted_screenshot = api.raw.get(f"{report_path}/screenshot")

            assert deleted_report.status_code == 404
            assert deleted_screenshot.status_code == 404
            assert list((tmp_path / "workspace").rglob(f"{report_id}.png")) == []


async def test_feedback_refuses_bad_screenshots_strangers_workspaces_and_floods(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "feedback-refusals.sqlite3")
    async with db(database_url) as database:
        app_settings = _settings(settings, database_url, tmp_path)
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        member = await seeder.user(email="member@example.test")
        elsewhere = await seeder.workspace(slug="elsewhere", name="Elsewhere")
        auth = auth_service(app_settings, database)
        member_session = await auth.issue_session(member.id)

        with sdk_with_overrides(settings=app_settings) as api:
            api.authenticate(member_session)
            headers = _csrf_headers(member_session)

            mismatched = api.raw.post(
                "/v1/feedback",
                headers=headers,
                data={"report": json.dumps(BUG_REPORT)},
                files={"screenshot": ("shot.png", JPEG, "image/png")},
            )
            unsupported = api.raw.post(
                "/v1/feedback",
                headers=headers,
                data={"report": json.dumps(BUG_REPORT)},
                files={"screenshot": ("shot.gif", b"GIF89a", "image/gif")},
            )

            assert mismatched.status_code == 422
            assert unsupported.status_code == 422
            too_large = PNG + b"\x00" * (2 * 1024 * 1024)

            oversized = api.raw.post(
                "/v1/feedback",
                headers=headers,
                data={"report": json.dumps(BUG_REPORT)},
                files={"screenshot": ("shot.png", too_large, "image/png")},
            )
            foreign = api.raw.post(
                "/v1/feedback",
                headers=headers,
                data={
                    "report": json.dumps(
                        {**BUG_REPORT, "workspace_id": str(elsewhere.id)}
                    )
                },
            )
            blank = api.raw.post(
                "/v1/feedback",
                headers=headers,
                data={"report": json.dumps({**BUG_REPORT, "message": "   "})},
            )
            malformed = api.raw.post(
                "/v1/feedback", headers=headers, data={"report": "not json"}
            )

            assert oversized.status_code == 413
            assert foreign.status_code == 404
            assert blank.status_code == 422
            assert malformed.status_code == 422

            for _ in range(20):
                submitted = api.feedback.submit_feedback(
                    data={"report": json.dumps(BUG_REPORT)}, headers=headers
                )
                assert submitted.status_code == 201

            throttled = api.raw.post(
                "/v1/feedback", headers=headers, data={"report": json.dumps(BUG_REPORT)}
            )

            assert throttled.status_code == 429


async def test_operator_routes_refuse_everyone_else_and_page_newest_first(
    tmp_path: Path, settings: Settings
) -> None:
    database_url = create_db_url(tmp_path, "feedback-operators.sqlite3")
    async with db(database_url) as database:
        app_settings = _settings(settings, database_url, tmp_path)
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        operator = await seeder.user(email=OPERATOR_EMAIL)
        member = await seeder.user(email="member@example.test")
        auth = auth_service(app_settings, database)
        operator_session = await auth.issue_session(operator.id)
        member_session = await auth.issue_session(member.id)

        with sdk_with_overrides(settings=app_settings) as api:
            anonymous_listing = api.raw.get("/v1/admin/feedback")
            anonymous_submit = api.raw.post(
                "/v1/feedback", data={"report": json.dumps(BUG_REPORT)}
            )

            assert anonymous_listing.status_code == 401
            assert anonymous_submit.status_code in {401, 403}

            api.authenticate(member_session)
            headers = _csrf_headers(member_session)
            sent = [
                api.feedback.submit_feedback(
                    data={
                        "report": json.dumps(
                            {**BUG_REPORT, "message": f"report {index}"}
                        )
                    },
                    headers=headers,
                ).data.id
                for index in range(3)
            ]
            report_path = f"/v1/admin/feedback/{sent[0]}"
            member_status = api.admin.get_operator_status()
            assert member_status.response.json() == {"is_operator": False}

            forbidden_listing = api.raw.get("/v1/admin/feedback")
            forbidden_detail = api.raw.get(report_path)
            forbidden_screenshot = api.raw.get(f"{report_path}/screenshot")
            forbidden_update = api.raw.patch(
                report_path, json={"status": "resolved"}, headers=headers
            )
            forbidden_delete = api.raw.delete(report_path, headers=headers)

            assert forbidden_listing.status_code == 403
            assert forbidden_detail.status_code == 403
            assert forbidden_screenshot.status_code == 403
            assert forbidden_update.status_code == 403
            assert forbidden_delete.status_code == 403

            api.authenticate(operator_session)
            operator_status = api.admin.get_operator_status()
            assert operator_status.response.json() == {"is_operator": True}
            first = api.feedback.list_feedback_reports(limit=2).data
            assert [item.id for item in first.items] == [sent[2], sent[1]]
            assert first.next_before is not None
            second = api.feedback.list_feedback_reports(
                limit=2, before=first.next_before
            ).data
            assert [item.id for item in second.items] == [sent[0]]
            assert second.next_before is None


async def test_the_issue_tracker_route_is_operator_only_and_409_when_unconfigured(
    tmp_path: Path, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A real token in the environment must not leak into these tests.
    monkeypatch.delenv("GRAFY_FEEDBACK_GITHUB_REPOSITORY", raising=False)
    monkeypatch.delenv("GRAFY_FEEDBACK_GITHUB_TOKEN", raising=False)
    database_url = create_db_url(tmp_path, "feedback-unconfigured.sqlite3")
    async with db(database_url) as database:
        app_settings = with_setting_values(
            _settings(settings, database_url, tmp_path),
            feedback_github_repository=None,
            feedback_github_token=None,
        )
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        operator = await seeder.user(email=OPERATOR_EMAIL)
        member = await seeder.user(email="member@example.test")
        auth = auth_service(app_settings, database)
        operator_session = await auth.issue_session(operator.id)
        member_session = await auth.issue_session(member.id)

        with sdk_with_overrides(settings=app_settings) as api:
            api.authenticate(member_session)
            sent = api.feedback.submit_feedback(
                data={"report": json.dumps(BUG_REPORT)},
                files={"screenshot": ("shot.png", PNG, "image/png")},
                headers=_csrf_headers(member_session),
            )
            assert sent.status_code == 201, sent.text
            report_id = sent.data.id
            report_path = f"/v1/admin/feedback/{report_id}"

            # A member may not file an issue, even with a valid CSRF token.
            refused = api.raw.post(
                f"{report_path}/github-issue",
                json={"title": "Broken", "body": "Steps", "include_screenshot": False},
                headers=_csrf_headers(member_session),
            )
            assert refused.status_code == 403

            api.authenticate(operator_session)
            headers = _csrf_headers(operator_session)
            listed = api.feedback.list_feedback_reports()
            assert listed.status_code == 200
            assert listed.data.issue_repository is None

            unconfigured = api.raw.post(
                f"{report_path}/github-issue",
                json={"title": "Broken", "body": "Steps", "include_screenshot": True},
                headers=headers,
            )
            assert unconfigured.status_code == 409


async def test_a_configured_tracker_files_the_issue_and_the_route_links_the_report(
    tmp_path: Path, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("GRAFY_FEEDBACK_GITHUB_REPOSITORY", raising=False)
    monkeypatch.delenv("GRAFY_FEEDBACK_GITHUB_TOKEN", raising=False)
    database_url = create_db_url(tmp_path, "feedback-github-issue.sqlite3")
    async with db(database_url) as database:
        app_settings = with_setting_values(
            _settings(settings, database_url, tmp_path),
            feedback_github_repository="o/r",
            feedback_github_token=SecretStr("t"),
        )
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        operator = await seeder.user(email=OPERATOR_EMAIL)
        member = await seeder.user(email="member@example.test")
        auth = auth_service(app_settings, database)
        operator_session = await auth.issue_session(operator.id)
        member_session = await auth.issue_session(member.id)

        filed: list[tuple[str, str, FeedbackIssueScreenshot | None]] = []

        async def fake_file_issue(
            self: GitHubFeedbackIssueTracker,
            *,
            title: str,
            body: str,
            screenshot: FeedbackIssueScreenshot | None,
        ) -> str:
            filed.append((title, body, screenshot))
            return "https://github.com/o/r/issues/3"

        monkeypatch.setattr(GitHubFeedbackIssueTracker, "file_issue", fake_file_issue)

        with sdk_with_overrides(settings=app_settings) as api:
            api.authenticate(member_session)
            sent = api.feedback.submit_feedback(
                data={"report": json.dumps(BUG_REPORT)},
                files={"screenshot": ("shot.png", PNG, "image/png")},
                headers=_csrf_headers(member_session),
            )
            assert sent.status_code == 201, sent.text
            report_id = sent.data.id
            report_path = f"/v1/admin/feedback/{report_id}"

            api.authenticate(operator_session)
            headers = _csrf_headers(operator_session)
            listed = api.feedback.list_feedback_reports()
            assert listed.status_code == 200
            assert listed.data.issue_repository == "o/r"

            blank = api.raw.post(
                f"{report_path}/github-issue",
                json={"title": "   ", "body": "Steps", "include_screenshot": False},
                headers=headers,
            )
            assert blank.status_code == 422

            filed_issue = api.feedback.send_feedback_report_to_github(
                report_id=report_id,
                body=wire.FeedbackIssueRequest(
                    title="Broken run button",
                    body="Steps to reproduce",
                    include_screenshot=True,
                    operator_instructions="Check the run button tests first.",
                ),
                headers=headers,
            )
            assert filed_issue.status_code == 200, filed_issue.text
            assert (
                filed_issue.data.github_issue_url == "https://github.com/o/r/issues/3"
            )

            [(title, body, screenshot)] = filed
            assert title == "Broken run button"
            assert body == (
                "Steps to reproduce\n"
                "\n"
                "### Operator instructions\n"
                "\n"
                "Written by the operator who sent this report.\n"
                "\n"
                "Check the run button tests first.\n"
            )
            assert screenshot is not None
            assert screenshot.filename == f"{report_id}.png"
            assert screenshot.data == PNG

            relisted = api.feedback.list_feedback_reports()
            relisted_body = relisted.data
            assert relisted_body.issue_repository == "o/r"
            [item] = relisted_body.items
            assert item.github_issue_url == "https://github.com/o/r/issues/3"
