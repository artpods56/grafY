"""The GitHub issue tracker adapter: request order, payloads and failure mapping."""

import base64
import json
from collections.abc import Callable

import httpx
import pytest

from grafy_api.adapters.github_feedback import GitHubFeedbackIssueTracker
from grafy_core.domain.feedback import (
    FeedbackIssueTrackerError,
    FeedbackIssueTrackerPublicError,
)
from grafy_core.ports.feedback import FeedbackIssueScreenshot

REPOSITORY = "octo/private"
TOKEN = "super-secret-token"
DEFAULT_BRANCH = "main"
ISSUE_URL = f"https://github.com/{REPOSITORY}/issues/7"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
SCREENSHOT = FeedbackIssueScreenshot(filename="report-1.png", data=PNG)
CONTENTS_PATH = f"/repos/{REPOSITORY}/contents/screenshots/report-1.png"

Handler = Callable[[httpx.Request], httpx.Response]


def _tracker(
    handler: Handler,
) -> tuple[GitHubFeedbackIssueTracker, list[httpx.Request]]:
    requests: list[httpx.Request] = []

    def recording(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return handler(request)

    tracker = GitHubFeedbackIssueTracker(
        repository=REPOSITORY, token=TOKEN, transport=httpx.MockTransport(recording)
    )
    return tracker, requests


def _github(
    *,
    repo: tuple[int, object] = (
        200,
        {"private": True, "default_branch": DEFAULT_BRANCH},
    ),
    put: tuple[int, object] | None = (201, {"content": {"sha": "blob-sha-1"}}),
    get_contents: tuple[int, object] | None = (200, {"sha": "existing-sha"}),
    post: tuple[int, object] = (201, {"html_url": ISSUE_URL}),
) -> Handler:
    def handle(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.method == "GET" and path == f"/repos/{REPOSITORY}":
            status, payload = repo
            return httpx.Response(status, json=payload)
        if request.method == "PUT" and path == CONTENTS_PATH:
            assert put is not None
            status, payload = put
            return httpx.Response(status, json=payload)
        if request.method == "GET" and path == CONTENTS_PATH:
            assert get_contents is not None
            status, payload = get_contents
            return httpx.Response(status, json=payload)
        if request.method == "POST" and path == f"/repos/{REPOSITORY}/issues":
            status, payload = post
            return httpx.Response(status, json=payload)
        raise AssertionError(f"unexpected request {request.method} {path}")

    return handle


async def test_files_an_issue_with_the_screenshot_uploaded_first() -> None:
    tracker, requests = _tracker(_github())

    url = await tracker.file_issue(
        title="Broken button", body="Steps to reproduce", screenshot=SCREENSHOT
    )

    assert url == ISSUE_URL
    assert [(request.method, request.url.path) for request in requests] == [
        ("GET", f"/repos/{REPOSITORY}"),
        ("PUT", CONTENTS_PATH),
        ("POST", f"/repos/{REPOSITORY}/issues"),
    ]
    for request in requests:
        assert request.headers["Authorization"] == f"Bearer {TOKEN}"
        assert request.headers["Accept"] == "application/vnd.github+json"
        assert request.headers["X-GitHub-Api-Version"] == "2022-11-28"
        assert request.headers["User-Agent"] == "grafy-feedback"
    upload = json.loads(requests[1].content)
    assert upload["message"] == "Add screenshot report-1.png"
    assert base64.b64decode(upload["content"]) == PNG
    issue = json.loads(requests[2].content)
    assert issue["title"] == "Broken button"
    assert issue["labels"] == ["4agent"]
    assert issue["body"] == (
        "Steps to reproduce\n"
        "\n"
        "### Screenshot\n"
        "\n"
        f"![Screenshot](https://github.com/{REPOSITORY}/blob/{DEFAULT_BRANCH}"
        "/screenshots/report-1.png?raw=true)\n"
        "\n"
        "Download it with:\n"
        "\n"
        "```bash\n"
        f"gh api repos/{REPOSITORY}/git/blobs/blob-sha-1"
        " --jq .content | base64 -d > report-1.png\n"
        "```"
    )


async def test_without_a_screenshot_the_upload_is_skipped_and_the_body_unchanged() -> (
    None
):
    tracker, requests = _tracker(_github())

    url = await tracker.file_issue(title="Idea", body="Just text", screenshot=None)

    assert url == ISSUE_URL
    assert [(request.method, request.url.path) for request in requests] == [
        ("GET", f"/repos/{REPOSITORY}"),
        ("POST", f"/repos/{REPOSITORY}/issues"),
    ]
    assert json.loads(requests[1].content)["body"] == "Just text"


@pytest.mark.parametrize(
    "payload",
    [
        {"private": False, "default_branch": DEFAULT_BRANCH},
        {"private": "yes", "default_branch": DEFAULT_BRANCH},
        {"default_branch": DEFAULT_BRANCH},
    ],
    ids=["public", "wrong-typed", "missing"],
)
async def test_a_repository_that_is_not_exactly_private_is_refused_before_any_write(
    payload: object,
) -> None:
    tracker, requests = _tracker(_github(repo=(200, payload)))

    with pytest.raises(FeedbackIssueTrackerPublicError):
        await tracker.file_issue(
            title="Broken button", body="Steps", screenshot=SCREENSHOT
        )

    assert [(request.method, request.url.path) for request in requests] == [
        ("GET", f"/repos/{REPOSITORY}")
    ]


async def test_an_upload_from_an_earlier_attempt_is_reused() -> None:
    tracker, requests = _tracker(
        _github(
            put=(422, {"message": "already exists"}),
            get_contents=(200, {"sha": "existing-sha"}),
        )
    )

    url = await tracker.file_issue(
        title="Broken button", body="Steps", screenshot=SCREENSHOT
    )

    assert url == ISSUE_URL
    assert [(request.method, request.url.path) for request in requests] == [
        ("GET", f"/repos/{REPOSITORY}"),
        ("PUT", CONTENTS_PATH),
        ("GET", CONTENTS_PATH),
        ("POST", f"/repos/{REPOSITORY}/issues"),
    ]
    issue = json.loads(requests[3].content)
    assert "git/blobs/existing-sha" in issue["body"]
    assert "/screenshots/report-1.png?raw=true" in issue["body"]


async def test_a_failed_issue_post_raises_a_tracker_error_without_the_token() -> None:
    tracker, _requests = _tracker(_github(post=(500, {"message": "boom"})))

    with pytest.raises(FeedbackIssueTrackerError) as raised:
        await tracker.file_issue(title="Broken button", body="Steps", screenshot=None)

    message = str(raised.value)
    assert "POST" in message
    assert f"/repos/{REPOSITORY}/issues" in message
    assert "500" in message
    assert TOKEN not in message


async def test_a_transport_error_raises_a_tracker_error_without_the_token() -> None:
    def refused(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    tracker, _requests = _tracker(refused)

    with pytest.raises(FeedbackIssueTrackerError) as raised:
        await tracker.file_issue(title="Broken button", body="Steps", screenshot=None)

    assert isinstance(raised.value.__cause__, httpx.ConnectError)
    assert TOKEN not in str(raised.value)


async def test_an_unexpected_repository_status_is_a_tracker_error() -> None:
    tracker, _requests = _tracker(_github(repo=(404, {"message": "Not Found"})))

    with pytest.raises(FeedbackIssueTrackerError) as raised:
        await tracker.file_issue(title="Broken button", body="Steps", screenshot=None)

    assert "GET" in str(raised.value)
    assert "404" in str(raised.value)


async def test_a_non_json_or_keyless_answer_is_a_tracker_error() -> None:
    def html(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"<html>not json</html>")

    tracker, _requests = _tracker(html)
    with pytest.raises(FeedbackIssueTrackerError, match="non-JSON"):
        await tracker.file_issue(title="Broken button", body="Steps", screenshot=None)

    tracker, _requests = _tracker(_github(post=(201, {})))
    with pytest.raises(FeedbackIssueTrackerError, match="html_url"):
        await tracker.file_issue(title="Broken button", body="Steps", screenshot=None)
