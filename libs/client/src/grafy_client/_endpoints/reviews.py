# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class ReviewsEndpoints(BaseEndpoints):
    async def handback_review_decision(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        workspace_id: UUID | str,
        body: wire.ReviewHandbackRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ReviewHandbackResponse]:
        return await self._request(
            "handback_review_decision",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/reviews/{segment(node_id)}/decisions/handback",
            wire.ReviewHandbackResponse,
            body=body,
            headers=headers,
        )

    async def list_review_decisions(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        workspace_id: UUID | str,
        status: wire.StatusFilter | None = None,
        record_key: str | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ReviewDecisionsResponse]:
        return await self._request(
            "list_review_decisions",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/reviews/{segment(node_id)}/decisions",
            wire.ReviewDecisionsResponse,
            params={"status": status, "record_key": record_key},
            headers=headers,
        )

    async def propose_review_decisions(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        workspace_id: UUID | str,
        body: wire.ProposeReviewDecisionsRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ProposeReviewDecisionsResponse]:
        return await self._request(
            "propose_review_decisions",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/reviews/{segment(node_id)}/proposals",
            wire.ProposeReviewDecisionsResponse,
            body=body,
            headers=headers,
        )

    async def submit_review_decisions(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        node_id: str,
        workspace_id: UUID | str,
        body: wire.SubmitReviewDecisionsRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.SubmitReviewDecisionsResponse]:
        return await self._request(
            "submit_review_decisions",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/reviews/{segment(node_id)}/decisions",
            wire.SubmitReviewDecisionsResponse,
            body=body,
            headers=headers,
        )
