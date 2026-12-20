"""OpenAI dialing for a resolved Agent model (ADR 0021, issue #202).

The port carries the endpoint, secret and egress rule as data. This adapter is the only
layer that turns them into a pinned transport, an OpenAI client and a pydantic-ai model.
The composition root injects ``resolved_agent_model_turn_model`` into the turn runtime;
Agent application modules do not import this module.
"""

from dataclasses import dataclass

import httpx2
from openai import AsyncOpenAI
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider

from grafy_api.ports.agent_model import AgentTurnModel, ResolvedAgentModel
from grafy_core.providers.egress import EgressPinnedHttpx2Transport


def build_transport(
    resolved: ResolvedAgentModel,
    *,
    transport: httpx2.AsyncBaseTransport | None = None,
) -> httpx2.AsyncBaseTransport:
    """Pin the resolved endpoint's DNS answer and preserve its egress decision.

    Provider SDKs build their own requests, so the pin sits underneath them. A caller may
    pass the inner transport it wants pinned — its own connection limits, or a double in a
    test — and gets the same egress decision either way.
    """

    return EgressPinnedHttpx2Transport(
        policy=resolved.egress_policy, transport=transport
    )


def build_openai_client(resolved: ResolvedAgentModel) -> AsyncOpenAI:
    """An async client for this model. Whoever opens it closes it."""

    return AsyncOpenAI(
        api_key=resolved.api_key.get_secret_value(),
        base_url=resolved.base_url,
        http_client=httpx2.AsyncClient(transport=build_transport(resolved)),
    )


@dataclass(frozen=True, slots=True)
class OwnedAgentChatModel:
    """A dialled model and the client underneath it. `aclose` is idempotent."""

    chat_model: OpenAIChatModel
    client: AsyncOpenAI
    _closed: bool = False

    async def aclose(self) -> None:
        if self._closed:
            return
        object.__setattr__(self, "_closed", True)
        # Closing the SDK client closes the httpx client it was handed, which is the
        # pinned transport too: the whole route to the endpoint goes with it.
        await self.client.close()


def build_owned_chat_model(resolved: ResolvedAgentModel) -> OwnedAgentChatModel:
    """Build a model and the only handle used to hand its connection back."""

    client = build_openai_client(resolved)
    return OwnedAgentChatModel(
        chat_model=OpenAIChatModel(
            resolved.model_name, provider=OpenAIProvider(openai_client=client)
        ),
        client=client,
    )


def resolved_agent_model_turn_model(resolved: ResolvedAgentModel) -> AgentTurnModel:
    """Dial the resolved endpoint and attach its close lifecycle to the turn model."""

    owned = build_owned_chat_model(resolved)
    return AgentTurnModel(chat_model=owned.chat_model, close=owned.aclose)


__all__ = [
    "OwnedAgentChatModel",
    "build_openai_client",
    "build_owned_chat_model",
    "build_transport",
    "resolved_agent_model_turn_model",
]
