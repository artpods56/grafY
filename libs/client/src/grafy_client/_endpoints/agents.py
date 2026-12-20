# Generated from grafY OpenAPI. Regenerate with scripts/generate_sdk.py.
from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from pydantic import TypeAdapter

from grafy_client import wire
from grafy_client._endpoints.base import ApiResponse, BaseEndpoints, segment


class AgentsEndpoints(BaseEndpoints):
    async def cancel_agent_turn(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        workspace_id: UUID | str,
        conversation_id: UUID | str,
        body: wire.CancelAgentTurnRequest | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentTurnResponse]:
        return await self._request(
            "cancel_agent_turn",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations/{segment(conversation_id)}/cancel",
            wire.AgentTurnResponse,
            body=body,
            headers=headers,
        )

    async def clear_agent_key(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[None]:
        return await self._request(
            "clear_agent_key",
            "DELETE",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/key",
            type(None),
            headers=headers,
        )

    async def fork_agent_conversation(
        self,
        *,
        workspace_id: UUID | str,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        conversation_id: UUID | str,
        body: wire.ForkAgentConversationRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentConversationResponse]:
        return await self._request(
            "fork_agent_conversation",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations/{segment(conversation_id)}/fork",
            wire.AgentConversationResponse,
            body=body,
            headers=headers,
        )

    async def get_active_agent_turn(
        self,
        *,
        workspace_id: UUID | str,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        conversation_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.ActiveAgentTurnResponse | None]:
        return await self._request(
            "get_active_agent_turn",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations/{segment(conversation_id)}/active-turn",
            TypeAdapter[wire.ActiveAgentTurnResponse | None](
                wire.ActiveAgentTurnResponse | None
            ),
            headers=headers,
        )

    async def get_agent_conversation(
        self,
        *,
        workspace_id: UUID | str,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        conversation_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentConversationResponse]:
        return await self._request(
            "get_agent_conversation",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations/{segment(conversation_id)}",
            wire.AgentConversationResponse,
            headers=headers,
        )

    async def get_agent_model(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentModelResponse]:
        return await self._request(
            "get_agent_model",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/model",
            wire.AgentModelResponse,
            headers=headers,
        )

    async def list_agent_conversation_events(
        self,
        *,
        workspace_id: UUID | str,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        conversation_id: UUID | str,
        after_sequence: int | None = None,
        limit: int | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentConversationEventListResponse]:
        return await self._request(
            "list_agent_conversation_events",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations/{segment(conversation_id)}/events",
            wire.AgentConversationEventListResponse,
            params={"after_sequence": after_sequence, "limit": limit},
            headers=headers,
        )

    async def list_agent_conversations(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        workspace_id: UUID | str,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentConversationListResponse]:
        return await self._request(
            "list_agent_conversations",
            "GET",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations",
            wire.AgentConversationListResponse,
            headers=headers,
        )

    async def send_agent_turn(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        workspace_id: UUID | str,
        conversation_id: UUID | str,
        body: wire.SendAgentTurnRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentTurnResponse]:
        return await self._request(
            "send_agent_turn",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations/{segment(conversation_id)}/turns",
            wire.AgentTurnResponse,
            body=body,
            headers=headers,
        )

    async def set_agent_key(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        workspace_id: UUID | str,
        body: wire.SetAgentKeyRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentKeyResponse]:
        return await self._request(
            "set_agent_key",
            "PUT",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/key",
            wire.AgentKeyResponse,
            body=body,
            headers=headers,
        )

    async def start_agent_conversation(
        self,
        *,
        project_id: UUID | str,
        graph_id: str,
        agent_id: str,
        workspace_id: UUID | str,
        body: wire.StartAgentConversationRequest,
        headers: Mapping[str, str] | None = None,
    ) -> ApiResponse[wire.AgentConversationResponse]:
        return await self._request(
            "start_agent_conversation",
            "POST",
            f"/v1/workspaces/{segment(workspace_id)}/projects/{segment(project_id)}/graphs/{segment(graph_id)}/agents/{segment(agent_id)}/conversations",
            wire.AgentConversationResponse,
            body=body,
            headers=headers,
        )
