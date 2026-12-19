import { request } from "./client";
import type {
  ActiveAgentTurnResponse,
  AgentConversationEventListResponse,
  AgentConversationListResponse,
  AgentConversationResponse,
  AgentKeyResponse,
  AgentModelResponse,
  AgentTurnResponse,
  CancelAgentTurnRequest,
  ForkAgentConversationRequest,
  SendAgentTurnRequest,
  SetAgentKeyRequest,
  StartAgentConversationRequest,
} from "./contract";
export type AgentScope = {
  workspaceId: string;
  projectId: string;
  graphId: string;
  agentId: string;
};
export function agentApi(scope: AgentScope) {
  const root = `/v1/workspaces/${encodeURIComponent(scope.workspaceId)}/projects/${encodeURIComponent(scope.projectId)}/graphs/${encodeURIComponent(scope.graphId)}/agents/${encodeURIComponent(scope.agentId)}`;
  const conversation = (id: string) =>
    `${root}/conversations/${encodeURIComponent(id)}`;
  return {
    list: () =>
      request<AgentConversationListResponse>("GET", `${root}/conversations`),
    create: () =>
      request<AgentConversationResponse>("POST", `${root}/conversations`, {
        body: {
          title: "New conversation",
        } satisfies StartAgentConversationRequest,
      }),
    events: (id: string, after: number) =>
      request<AgentConversationEventListResponse>(
        "GET",
        `${conversation(id)}/events?after_sequence=${after}`,
      ),
    active: (id: string) =>
      request<ActiveAgentTurnResponse | null>(
        "GET",
        `${conversation(id)}/active-turn`,
      ),
    send: (id: string, body: SendAgentTurnRequest) =>
      request<AgentTurnResponse>("POST", `${conversation(id)}/turns`, {
        body,
      }),
    cancel: (id: string, turnId: string) =>
      request<AgentTurnResponse>("POST", `${conversation(id)}/cancel`, {
        body: { turn_id: turnId } satisfies CancelAgentTurnRequest,
      }),
    fork: (id: string, sequence: number) =>
      request<AgentConversationResponse>("POST", `${conversation(id)}/fork`, {
        body: {
          at_sequence: sequence,
        } satisfies ForkAgentConversationRequest,
      }),
    model: () => request<AgentModelResponse>("GET", `${root}/model`),
    key: (key: string) =>
      request<AgentKeyResponse>("PUT", `${root}/key`, {
        body: { value: key } satisfies SetAgentKeyRequest,
      }),
    clearKey: () => request<void>("DELETE", `${root}/key`),
  };
}
