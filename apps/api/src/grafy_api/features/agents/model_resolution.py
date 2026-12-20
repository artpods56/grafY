"""Resolve which model an Agent talks to (ADR 0021, issue #202).

Two choices reach this owner from the Graph document, and one from the deployment:

* `DeploymentAgentModel` — the operator's default endpoint, model and key. The endpoint
  may name a private destination, because an operator grant
  (`GRAFY_EGRESS_TRUSTED_DESTINATIONS`) is what makes a destination dialable, and only
  the operator can widen it.
* `CustomAgentModel` — an endpoint and model whoever configured the Agent chose. The
  document already refused a literal private address and a credential-bearing URL when
  the Agent was saved (`grafy_core.providers.egress.validated_public_destination`); at dial time
  the same pinned public-address transport and the same egress restrictions the LLM
  family uses decide whether the name may be reached at all.

Both produce the port's `ResolvedAgentModel` data, which carries the secret and transport
rule together. A separate adapter builds the client and SDK model; nothing here runs a
turn, opens a connection or stores an event.

`resolve` reads an Agent's own key through the unit of work its caller already holds:
a turn resolves while admission has the conversation row locked, and a resolution that
opened its own transaction there would wait on a second connection under that lock.

`describe` exists because the web needs to show *which* model an Agent will use, and a
route that had to reach into a `ResolvedAgentModel` to do it would be one refactor away
from answering with `api_key`.
"""

from typing import Protocol
from uuid import UUID

from grafy_core.domain.graph_documents import (
    DeploymentAgentModel,
    GraphAgent,
)
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.providers.egress import EgressPolicy
from grafy_shared.config import AgentsConfig
from pydantic import SecretStr

from grafy_api.ports import agent_model as agent_model_port

from grafy_api.features.agents.contracts import AgentKeyState, AgentModelDescription
from grafy_api.features.agents.errors import AgentKeyUnavailableError


class AgentKeyReader(Protocol):
    """What resolution needs from the key owner, and nothing more.

    The resolver never holds the key service whole: it asks for one Agent's sealed key when
    an Agent named its own endpoint, and for a configured/unconfigured answer when a surface
    asks what an Agent will use. `AgentKeyService` is that owner; naming the two methods here
    is what keeps a model choice from reaching a set or a clear.
    """

    async def resolve_key(
        self,
        *,
        uow: agent_model_port.AgentKeyReadScope,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        agent_id: str,
    ) -> SecretStr: ...

    async def state(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        graph_id: str,
        agent_id: str,
    ) -> AgentKeyState: ...


class AgentModelResolver:
    def __init__(
        self,
        *,
        settings: AgentsConfig,
        keys: AgentKeyReader,
        egress_policy: EgressPolicy | None = None,
    ) -> None:
        self._settings = settings
        self._keys = keys
        self._egress_policy = egress_policy

    def resolve_deployment_default(self) -> agent_model_port.ResolvedAgentModel:
        """The model an Agent gets when it asks for none of its own."""

        settings = self._settings
        missing = settings.incomplete_default()
        model_name = settings.agent_default_model
        base_url = settings.agent_default_base_url
        api_key = settings.agent_default_api_key
        if missing is not None or base_url is None or api_key is None or not model_name:
            raise agent_model_port.AgentModelConfigurationError(
                "This deployment has no default Agent model: set "
                + (missing or "GRAFY_AGENT_DEFAULT_MODEL")
            )
        return agent_model_port.ResolvedAgentModel(
            source="deployment",
            model_name=model_name,
            base_url=str(base_url),
            api_key=api_key,
            egress_policy=self._egress_policy,
        )

    async def resolve(
        self,
        *,
        uow: agent_model_port.AgentKeyReadScope,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        agent: GraphAgent,
    ) -> agent_model_port.ResolvedAgentModel:
        """The model for one Agent, spending its own key when it has one.

        The key is read through `uow`, the caller's open transaction; the deployment default
        reads nothing from it.
        """

        choice = agent.model
        if isinstance(choice, DeploymentAgentModel):
            return self.resolve_deployment_default()
        try:
            api_key = await self._keys.resolve_key(
                uow=uow,
                workspace_id=workspace_id,
                project_id=project_id,
                graph_id=graph_id,
                agent_id=agent.id,
            )
        except AgentKeyUnavailableError as exc:
            raise agent_model_port.AgentModelConfigurationError(
                f"Agent {agent.id} uses its own endpoint and needs its own key"
            ) from exc
        return agent_model_port.ResolvedAgentModel(
            source="agent",
            model_name=choice.model,
            base_url=choice.endpoint,
            api_key=api_key,
            egress_policy=self._egress_policy,
        )

    async def describe(
        self,
        *,
        access: WorkspaceAccess,
        project_id: UUID,
        graph_id: str,
        agent: GraphAgent,
    ) -> AgentModelDescription:
        """Which model this Agent will use, with nothing secret in the answer.

        The caller's access is required because the answer includes whether the Agent's
        own key is in place, and that is a fact about a Project not everyone can read.
        """

        choice = agent.model
        if isinstance(choice, DeploymentAgentModel):
            base_url = self._settings.agent_default_base_url
            return AgentModelDescription(
                source="deployment",
                model_name=self._settings.agent_default_model or "",
                base_url="" if base_url is None else str(base_url),
                key_configured=self._settings.incomplete_default() is None,
            )
        key_state = await self._keys.state(
            access=access,
            project_id=project_id,
            graph_id=graph_id,
            agent_id=agent.id,
        )
        return AgentModelDescription(
            source="agent",
            model_name=choice.model,
            base_url=choice.endpoint,
            key_configured=key_state.configured,
        )


__all__ = [
    "AgentKeyReader",
    "AgentModelResolver",
]
