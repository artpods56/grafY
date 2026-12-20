"""Turn admission, shutdown and live receipts share the same Workspace boundary."""

import asyncio
from typing import override
from uuid import UUID

import pytest
from grafy_api.features.agents.context import ContextBlock
from grafy_api.features.agents.errors import AgentTurnStoppingError
from grafy_api.ports.agent_model import AgentKeyReadScope, ResolvedAgentModel
from grafy_core.domain.agent_turns import AgentTurnStatus
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.graph_documents import AgentContextLink, GraphAgent
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceMembership,
    WorkspaceRole,
)

from apps.api.tests.features.agents.unit.turn_support import (
    AUTHOR,
    OTHER_WORKSPACE,
    RESEARCH_AGENT,
    ScriptedModel,
    ScriptedResolver,
    TurnHarness,
    TurnUnitOfWork,
)
from apps.api.tests.features.agents.unit.turn_support import (
    no_dangling_turns as no_dangling_turns,
)


async def test_live_turn_cannot_be_read_or_cancelled_from_another_workspace() -> None:
    foreign_owner = WorkspaceAccess(
        actor=ActorContext(user_id=AUTHOR),
        workspace_id=OTHER_WORKSPACE,
        membership=WorkspaceMembership(
            workspace_id=OTHER_WORKSPACE, user_id=AUTHOR, role=WorkspaceRole.OWNER
        ),
    )
    model = ScriptedModel(chunks=["Only for this Workspace"], park_after=0)
    harness = TurnHarness(model)
    turn = await harness.send()
    await model.parked.wait()

    with pytest.raises(NotFoundError):
        await harness.service.active_turn_snapshot(
            access=foreign_owner, conversation_id=turn.conversation_id
        )
    with pytest.raises(NotFoundError):
        await harness.service.cancel(
            access=foreign_owner, conversation_id=turn.conversation_id
        )
    with pytest.raises(NotFoundError):
        await harness.service.wait_for_turn(
            access=foreign_owner, conversation_id=turn.conversation_id
        )

    snapshot = await harness.service.active_turn_snapshot(
        access=harness.editor, conversation_id=turn.conversation_id
    )
    assert snapshot is not None and snapshot.turn.id == turn.id
    assert (await harness.settle()).status is AgentTurnStatus.COMPLETED


class PausedResolver(ScriptedResolver):
    def __init__(self) -> None:
        super().__init__()
        self.entered = asyncio.Event()
        self.release = asyncio.Event()

    @override
    async def resolve(
        self,
        *,
        uow: AgentKeyReadScope,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        agent: GraphAgent,
    ) -> ResolvedAgentModel:
        self.entered.set()
        await self.release.wait()
        return await super().resolve(
            uow=uow,
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            agent=agent,
        )


async def close_while_paused(harness: TurnHarness, release: asyncio.Event) -> None:
    # Let the send resume at close's first suspension point.
    asyncio.get_running_loop().call_soon(release.set)
    await harness.service.close()


async def test_shutdown_during_resolution_rolls_back_before_starting_a_turn() -> None:
    resolver = PausedResolver()
    harness = TurnHarness(ScriptedModel(chunks=["unused"]), resolver=resolver)
    pending = asyncio.create_task(harness.send())
    await resolver.entered.wait()
    await close_while_paused(harness, resolver.release)
    assert pending.done()
    with pytest.raises(AgentTurnStoppingError):
        await pending
    assert harness.model.calls == 0
    assert harness.service.running_turn_ids == ()
    assert await harness.events() == []
    assert (
        await harness.service.list_turns(
            access=harness.editor, conversation_id=(await harness.thread()).id
        )
        == []
    )


async def test_shutdown_during_commit_interrupts_the_durable_receipt(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    harness = TurnHarness(ScriptedModel(chunks=["unused"]))
    conversation = await harness.thread()
    committed = asyncio.Event()
    release = asyncio.Event()
    commit = TurnUnitOfWork.commit

    async def paused_commit(uow: TurnUnitOfWork) -> None:
        await commit(uow)
        committed.set()
        await release.wait()

    monkeypatch.setattr(TurnUnitOfWork, "commit", paused_commit)
    pending = asyncio.create_task(harness.send_to(conversation.id, "Question"))
    await committed.wait()
    await close_while_paused(harness, release)
    assert pending.done()
    turn = await pending
    assert turn.status is AgentTurnStatus.INTERRUPTED
    assert harness.model.calls == 0
    assert harness.service.running_turn_ids == ()
    assert await harness.kinds() == ["user_message", "turn_outcome"]
    assert await harness.restart().recover_after_restart() == []


async def test_forced_stop_reaps_notifications_created_by_the_last_outcome() -> None:
    entered = asyncio.Event()
    parked = asyncio.Event()

    class PausedContext:
        async def read(self, **_kwargs: object) -> list[ContextBlock]:
            entered.set()
            await parked.wait()
            return []

    link = AgentContextLink(id="c1", kind="card", card_id="artifact-viewer-card-1")
    harness = TurnHarness(
        ScriptedModel(chunks=["unused"]),
        agents=[RESEARCH_AGENT.model_copy(update={"context": (link,)})],
        context_reader=PausedContext(),
    )
    await harness.send()
    await entered.wait()
    await harness.service.wait_for_notifications()
    await harness.service.close(timeout_seconds=0)
    assert harness.model.closed == 1
    assert await harness.kinds() == ["user_message", "turn_outcome"]
    assert not any(
        task.get_name() == "agent-turn-notifications" for task in asyncio.all_tasks()
    )
