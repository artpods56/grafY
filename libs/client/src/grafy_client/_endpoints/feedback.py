# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class FeedbackEndpoints(BaseEndpoints):
    async def delete_feedback_report(
        self,
        *,
        report_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "delete_feedback_report",
            "DELETE",
            f"/v1/admin/feedback/{segment(report_id)}",
            type(None),
            headers=headers,
        )

    async def get_feedback_report(
        self,
        *,
        report_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.FeedbackReportResponse]:
        return await self._request(
            "get_feedback_report",
            "GET",
            f"/v1/admin/feedback/{segment(report_id)}",
            wire.FeedbackReportResponse,
            headers=headers,
        )

    async def get_feedback_screenshot(
        self,
        *,
        report_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[bytes]:
        return await self._request(
            "get_feedback_screenshot",
            "GET",
            f"/v1/admin/feedback/{segment(report_id)}/screenshot",
            bytes,
            headers=headers,
        )

    async def list_feedback_reports(
        self,
        *,
        status: wire.FeedbackStatus | None = None,
        before: datetime | str | None = None,
        limit: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.FeedbackReportListResponse]:
        return await self._request(
            "list_feedback_reports",
            "GET",
            "/v1/admin/feedback",
            wire.FeedbackReportListResponse,
            params={"status": status, "before": before, "limit": limit},
            headers=headers,
        )

    async def send_feedback_report_to_github(
        self,
        *,
        report_id: UUID | str,
        body: wire.FeedbackIssueRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.FeedbackReportResponse]:
        return await self._request(
            "send_feedback_report_to_github",
            "POST",
            f"/v1/admin/feedback/{segment(report_id)}/github-issue",
            wire.FeedbackReportResponse,
            body=body,
            headers=headers,
        )

    async def submit_feedback(
        self,
        *,
        data: Mapping[str, str],
        files: Mapping[str, tuple[str, bytes, str]] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.FeedbackReceiptResponse]:
        return await self._request(
            "submit_feedback",
            "POST",
            "/v1/feedback",
            wire.FeedbackReceiptResponse,
            files=files,
            data=data,
            headers=headers,
        )

    async def update_feedback_report(
        self,
        *,
        report_id: UUID | str,
        body: wire.FeedbackReportUpdate,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.FeedbackReportResponse]:
        return await self._request(
            "update_feedback_report",
            "PATCH",
            f"/v1/admin/feedback/{segment(report_id)}",
            wire.FeedbackReportResponse,
            body=body,
            headers=headers,
        )
