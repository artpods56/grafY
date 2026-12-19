"""Model-choice data and ports for Agent turns (ADR 0021, issue #202).

This module only names what resolution returns and what the turn runtime needs. It never
builds a transport, opens a client or constructs an SDK model; those operations belong to
the composition root's adapter. The resolved value keeps the credential as ``SecretStr``
and carries the egress policy beside the endpoint so dialing cannot discard that rule.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal, Protocol
from uuid import UUID

from pydantic import SecretStr
from pydantic_ai.models import Model

from grafy_core.domain.graph_documents import GraphAgent
from grafy_core.egress import EgressPolicy

AgentModelSource = Literal["deployment", "agent"]
"""Whether the endpoint and key came from the deployment or from the Agent itself."""


class AgentModelConfigurationError(RuntimeError):
    """No model can be dialed for this Agent as it and the deployment are configured."""


@dataclass(frozen=True, slots=True)
class ResolvedAgentModel:
    """One endpoint, one model name, one key, and the rule for reaching them."""

    source: AgentModelSource
    model_name: str
    base_url: str
    api_key: SecretStr
    egress_policy: EgressPolicy | None = None
    """``None`` defers to the deployment policy read from the environment, which is how
    a family deep inside an SDK reaches the same authority as one handed a Settings."""


@dataclass(frozen=True, slots=True)
class AgentTurnModel:
    """What the runtime needs from a dialled model, and how to hand it back.

    `close` is optional so a test can hand in a scripted in-process model that owns
    nothing; a model that dials a network always brings one, and every path out of a turn
    calls it.
    """

    chat_model: Model
    close: Callable[[], Awaitable[None]] | None = None

    async def aclose(self) -> None:
        if self.close is not None:
            await self.close()


class AgentModelReader(Protocol):
    """What the turn runtime needs from model resolution, and nothing more.

    A turn resolves one Agent's model to run one turn on it. Naming just `resolve` here is
    what keeps a running conversation from being able to ask the same object what a
    configuration surface would answer, or to reach the key owner behind it.
    """

    async def resolve(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        agent: GraphAgent,
    ) -> ResolvedAgentModel: ...


__all__ = [
    "AgentModelConfigurationError",
    "AgentModelReader",
    "AgentModelSource",
    "AgentTurnModel",
    "ResolvedAgentModel",
]
