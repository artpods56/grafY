"""Admission decides everything inside one unit of work (ADR 0021, issue #202).

A send locks its conversation and, under that lock, reads the head, the history and the
Agent's own key, then writes the receipt and the user message. Each read through a second
unit of work would be a second connection waiting under the admission's lock and a read
from another snapshot than the one the turn is admitted on. The in-memory store refuses a
unit of work entered inside another one in the same task, so with the real key owner and
resolver behind the send, a nested read fails loudly here instead of quietly in
production.

A lost race reads the winner's receipt in a transaction of its own, which is only allowed
once the admitting one has closed.
"""

import pytest
from grafy_api.features.agents.keys import AgentKeyService
from grafy_api.features.agents.model_resolution import AgentModelResolver
from grafy_api.ports.agent_model import AgentModelConfigurationError
from grafy_core.domain.agent_turns import AgentTurnStatus
from grafy_core.domain.graph_documents import CustomAgentModel, GraphAgent
from grafy_core.ports.agent_turns import AgentTurnBusyError
from grafy_shared.config import AgentsConfig
from pydantic import SecretStr

from apps.api.tests.features.agents.unit.turn_support import (
    AGENT_ID,
    CUSTOM_ENDPOINT,
    GRAPH_ID,
    INSTRUCTIONS,
    PROJECT,
    ScriptedModel,
    TurnHarness,
)
from apps.api.tests.features.agents.unit.turn_support import (
    no_dangling_turns as no_dangling_turns,  # noqa: F401 - autouse fixture, imported to register
)

ENCRYPTION_KEY = SecretStr("QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=")
AGENT_KEY = "sk-the-agent-pays-for-this-0123"


def with_real_key_owner(harness: TurnHarness) -> AgentKeyService:
    """Put the production key owner and resolver behind the harness's sends.

    The key owner works over the same store and the same key rows as the turn runtime, so
    the only thing that keeps a send from nesting a second unit of work is the borrowed one.
    """

    keys = AgentKeyService(
        unit_of_work_factory=harness.unit_of_work, encryption_key=ENCRYPTION_KEY
    )
    harness.resolver = AgentModelResolver(
        settings=AgentsConfig.model_validate({"_env_file": None}), keys=keys
    )
    harness.restart()
    return keys


async def seal_agent_key(harness: TurnHarness, keys: AgentKeyService) -> None:
    await harness.thread()
    await keys.set_key(
        access=harness.editor,
        project_id=PROJECT,
        graph_id=GRAPH_ID,
        agent_id=AGENT_ID,
        value=SecretStr(AGENT_KEY),
    )


async def test_the_store_refuses_a_unit_of_work_opened_inside_another() -> None:
    """The guard every other test here leans on: nesting in one task is an error."""

    harness = TurnHarness(ScriptedModel(chunks=["unused"]))

    async with harness.unit_of_work():
        with pytest.raises(RuntimeError, match="already entered"):
            async with harness.unit_of_work():
                pass


async def test_an_agents_own_key_is_read_through_the_admitting_transaction() -> None:
    harness = TurnHarness(
        ScriptedModel(chunks=["Paid for by the Agent."]),
        agents=[
            GraphAgent(
                id=AGENT_ID,
                name=AGENT_ID.title(),
                instructions=INSTRUCTIONS,
                model=CustomAgentModel(endpoint=CUSTOM_ENDPOINT, model="gpt-5-mini"),
            )
        ],
    )
    keys = with_real_key_owner(harness)
    await seal_agent_key(harness, keys)

    turn = await harness.send()
    settled = await harness.settle()

    assert turn.model_source == "agent"
    assert turn.model_name == "gpt-5-mini"
    assert settled.status is AgentTurnStatus.COMPLETED
    assert await harness.kinds() == [
        "user_message",
        "assistant_message",
        "turn_outcome",
    ]


async def test_a_send_whose_key_cannot_be_resolved_writes_nothing_and_holds_nothing() -> (
    None
):
    """The failed resolution leaves no receipt, no message and no lock behind it.

    The next send, once the key is in place, is admitted: the admitting transaction the
    failure happened in was released rather than left holding the conversation.
    """

    harness = TurnHarness(
        ScriptedModel(chunks=["Now it can answer."]),
        agents=[
            GraphAgent(
                id=AGENT_ID,
                name=AGENT_ID.title(),
                instructions=INSTRUCTIONS,
                model=CustomAgentModel(endpoint=CUSTOM_ENDPOINT, model="gpt-5-mini"),
            )
        ],
    )
    keys = with_real_key_owner(harness)
    conversation = await harness.thread()

    with pytest.raises(AgentModelConfigurationError, match="needs its own key"):
        await harness.send()

    assert await harness.events() == []
    assert (
        await harness.service.list_turns(
            access=harness.editor, conversation_id=conversation.id
        )
        == []
    )

    await seal_agent_key(harness, keys)
    assert (await harness.send(turn_id="client-2")).is_running
    assert (await harness.settle()).status is AgentTurnStatus.COMPLETED


async def test_a_send_refused_by_another_owners_running_turn_is_answered_as_busy() -> (
    None
):
    """The receipt store refuses the admission; the refusal is explained after it closes.

    A restarted service has no task behind the earlier turn, so only the receipt's busy
    rule can refuse the second send, and the answer — which turn holds the conversation —
    is read in a transaction of its own once the admitting one has rolled back.
    """

    parked = ScriptedModel(chunks=["still going"], park_after=0)
    harness = TurnHarness(parked)
    first = await harness.send("First")
    await parked.parked.wait()
    harness.restart(ScriptedModel(chunks=["never runs"]))

    with pytest.raises(AgentTurnBusyError) as busy:
        await harness.send("Second thought", turn_id="client-2")

    assert busy.value.running_turn_id == first.id
    kinds = await harness.kinds()
    assert kinds == ["user_message"]
    running = await harness.service.list_turns(
        access=harness.editor, conversation_id=first.conversation_id
    )
    assert [turn.id for turn in running] == [first.id]
