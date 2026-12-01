"""The GitHub adapter that files feedback reports as issues in a private repository.

This module is the only code that knows GitHub's REST protocol for feedback: it
checks the repository is private before any write, uploads the screenshot as a
content blob, then opens the issue labelled for the agent that picks it up.
Error messages name the method, path and status only, never the bearer token.
"""

import base64
from typing import Any, cast

import httpx

from grafy_core.domain.feedback import (
    FeedbackIssueTrackerError,
    FeedbackIssueTrackerPublicError,
)
from grafy_core.ports.feedback import FeedbackIssueScreenshot, FeedbackIssueTrackerPort

API_BASE_URL = "https://api.github.com"
API_VERSION = "2022-11-28"
USER_AGENT = "grafy-feedback"
ISSUE_LABEL = "4agent"
REQUEST_TIMEOUT_SECONDS = 30


def _json_string(payload: Any, *keys: str, method: str, path: str, status: int) -> str:
    """Dig a string out of a JSON body, or fail naming the call that produced it."""

    value: Any = payload
    try:
        for key in keys:
            if not isinstance(value, dict):
                raise TypeError(key)
            value = cast("dict[str, Any]", value)[key]
    except (KeyError, TypeError) as exc:
        raise FeedbackIssueTrackerError(
            f"GitHub {method} {path} answered {status} without {'.'.join(keys)}"
        ) from exc
    if not isinstance(value, str) or not value:
        raise FeedbackIssueTrackerError(
            f"GitHub {method} {path} answered {status} with a non-string {'.'.join(keys)}"
        )
    return value


class GitHubFeedbackIssueTracker(FeedbackIssueTrackerPort):
    """Files one issue per report into the configured private repository."""

    def __init__(
        self,
        *,
        repository: str,
        token: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._repository = repository
        self._token = token
        self._transport = transport

    @property
    def repository(self) -> str:
        return self._repository

    async def file_issue(
        self,
        *,
        title: str,
        body: str,
        screenshot: FeedbackIssueScreenshot | None,
    ) -> str:
        async with httpx.AsyncClient(
            base_url=API_BASE_URL,
            timeout=REQUEST_TIMEOUT_SECONDS,
            transport=self._transport,
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Bearer {self._token}",
                "X-GitHub-Api-Version": API_VERSION,
                "User-Agent": USER_AGENT,
            },
        ) as client:
            default_branch = await self._require_private_repository(client)
            if screenshot is not None:
                path = f"screenshots/{screenshot.filename}"
                blob_sha = await self._upload_screenshot(
                    client, path=path, screenshot=screenshot
                )
                body = self._body_with_screenshot(
                    body,
                    screenshot=screenshot,
                    default_branch=default_branch,
                    path=path,
                    blob_sha=blob_sha,
                )
            return await self._create_issue(client, title=title, body=body)

    async def _require_private_repository(self, client: httpx.AsyncClient) -> str:
        """Return the default branch, refusing any repository that is not private."""

        path = f"/repos/{self._repository}"
        payload = await self._json_response(client, "GET", path, expected_status=200)
        if not isinstance(payload, dict):
            raise FeedbackIssueTrackerError(
                f"GitHub GET {path} answered 200 with a non-object JSON body"
            )
        repository = cast("dict[str, Any]", payload)
        # A report carries a screenshot of someone's screen, so anything but an
        # exactly private repository is refused before any write happens.
        if repository.get("private") is not True:
            raise FeedbackIssueTrackerPublicError(
                f"Repository {self._repository} answered private={repository.get('private')!r}"
            )
        return _json_string(
            repository, "default_branch", method="GET", path=path, status=200
        )

    async def _upload_screenshot(
        self,
        client: httpx.AsyncClient,
        *,
        path: str,
        screenshot: FeedbackIssueScreenshot,
    ) -> str:
        """Upload the screenshot and return its blob sha, reusing an earlier upload."""

        contents_path = f"/repos/{self._repository}/contents/{path}"
        response = await self._send(
            client,
            "PUT",
            contents_path,
            json_body={
                "message": f"Add screenshot {screenshot.filename}",
                "content": base64.b64encode(screenshot.data).decode("ascii"),
            },
        )
        if response.status_code == 422:
            # A previous attempt already uploaded this screenshot; reuse its blob.
            payload = await self._json_response(
                client, "GET", contents_path, expected_status=200
            )
            return _json_string(
                payload, "sha", method="GET", path=contents_path, status=200
            )
        if response.status_code != 201:
            raise FeedbackIssueTrackerError(
                f"GitHub PUT {contents_path} answered {response.status_code}, expected 201"
            )
        payload = self._json_body(response, "PUT", contents_path)
        return _json_string(
            payload, "content", "sha", method="PUT", path=contents_path, status=201
        )

    async def _create_issue(
        self, client: httpx.AsyncClient, *, title: str, body: str
    ) -> str:
        path = f"/repos/{self._repository}/issues"
        response = await self._send(
            client,
            "POST",
            path,
            json_body={"title": title, "body": body, "labels": [ISSUE_LABEL]},
        )
        if response.status_code != 201:
            raise FeedbackIssueTrackerError(
                f"GitHub POST {path} answered {response.status_code}, expected 201"
            )
        payload = self._json_body(response, "POST", path)
        return _json_string(payload, "html_url", method="POST", path=path, status=201)

    def _body_with_screenshot(
        self,
        body: str,
        *,
        screenshot: FeedbackIssueScreenshot,
        default_branch: str,
        path: str,
        blob_sha: str,
    ) -> str:
        return (
            f"{body}\n"
            "\n"
            "### Screenshot\n"
            "\n"
            f"![Screenshot](https://github.com/{self._repository}"
            f"/blob/{default_branch}/{path}?raw=true)\n"
            "\n"
            "Download it with:\n"
            "\n"
            "```bash\n"
            f"gh api repos/{self._repository}/git/blobs/{blob_sha}"
            f" --jq .content | base64 -d > {screenshot.filename}\n"
            "```"
        )

    async def _send(
        self,
        client: httpx.AsyncClient,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
    ) -> httpx.Response:
        try:
            return await client.request(method, path, json=json_body)
        except httpx.HTTPError as exc:
            # The message names the call; the token travels in a header, not the URL.
            raise FeedbackIssueTrackerError(
                f"GitHub {method} {path} did not complete ({type(exc).__name__})"
            ) from exc

    async def _json_response(
        self, client: httpx.AsyncClient, method: str, path: str, *, expected_status: int
    ) -> Any:
        response = await self._send(client, method, path)
        if response.status_code != expected_status:
            raise FeedbackIssueTrackerError(
                f"GitHub {method} {path} answered {response.status_code}, "
                f"expected {expected_status}"
            )
        return self._json_body(response, method, path)

    @staticmethod
    def _json_body(response: httpx.Response, method: str, path: str) -> Any:
        try:
            return response.json()
        except ValueError as exc:
            raise FeedbackIssueTrackerError(
                f"GitHub {method} {path} answered {response.status_code} "
                "with a non-JSON body"
            ) from exc


__all__ = ["GitHubFeedbackIssueTracker"]
