"""Agent conversation paths, event history and forks (#202).

A mismatched Project, Graph or Agent returns the same 404 as a conversation
in another Workspace. The response must never reveal where the thread lives.
"""

from pathlib import Path

from grafy_client import wire
from grafy_client.errors import error_body

from apps.api.tests.features.agents.integration.route_support import (
    MAIN,
    NOTES,
    RESEARCH,
    SCRIBE,
    WAIT_SECONDS,
    Script,
    settled,
    stage,
)


def test_a_thread_is_opened_read_and_listed_under_its_agent(tmp_path: Path) -> None:
    with stage(tmp_path) as live:
        request = wire.StartAgentConversationRequest(title="The 1667 flood")

        created = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=request,
            headers=live.as_("editor"),
        )

        assert created.status_code == 201, created.text
        thread = created.data
        assert thread.graph_id == MAIN
        assert thread.agent_id == RESEARCH
        assert thread.project_id == live.project
        assert thread.last_sequence == 0
        conversation_id = thread.id

        fetched = live.api.agents.get_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=conversation_id,
            headers=live.as_("editor"),
        )
        assert fetched.status_code == 200, fetched.text
        assert fetched.data.title == "The 1667 flood"

        listed = live.api.agents.list_agent_conversations(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            headers=live.as_("editor"),
        )
        assert listed.status_code == 200, listed.text
        listed_body = listed.data
        assert [item.id for item in listed_body.conversations] == [conversation_id]

        # Another Agent of the same Project has nothing to do with this thread.
        other_agent = live.api.agents.list_agent_conversations(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )
        assert other_agent.data.conversations == []

        wrong_agent = live.api.raw.get(
            live.path(live.scoped(SCRIBE, NOTES) + f"/conversations/{conversation_id}"),
            headers=live.as_("editor"),
        )

        assert wrong_agent.status_code == 404

        empty = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=conversation_id,
            headers=live.as_("editor"),
        )
        assert empty.status_code == 200, empty.text
        empty_body = empty.data
        assert empty_body.events == []
        assert empty_body.last_sequence == 0

        idle = live.api.agents.get_active_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=conversation_id,
            headers=live.as_("editor"),
        )
        assert idle.status_code == 200, idle.text
        assert idle.data is None


def test_a_conversation_is_only_here_when_the_whole_path_matches(
    tmp_path: Path,
) -> None:
    """The same Workspace, the same Project, the wrong card: all of them are 404.

    A Workspace-only lookup would answer these as if the caller had named the right thing, and
    the answer it gives would then be used to read a thread that belongs to another Agent.
    """

    with stage(tmp_path) as live:
        thread_response = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.StartAgentConversationRequest(title=""),
            headers=live.as_("editor"),
        )
        assert thread_response.status_code == 201, thread_response.text
        thread = thread_response.data.id
        script = live.scripted.add(Script(["An answer."]))
        sent = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(
                client_turn_id="client-1", text="Asked here."
            ),
            headers=live.as_("editor"),
        )
        assert sent.status_code == 201, sent.text
        settled(script)

        wrong_project = live.api.raw.get(
            live.path(
                live.scoped(RESEARCH, MAIN) + f"/conversations/{thread}",
                project=live.other_project,
            ),
            headers=live.as_("editor"),
        )
        wrong_graph = live.api.raw.get(
            live.path(live.scoped(SCRIBE, NOTES) + f"/conversations/{thread}"),
            headers=live.as_("editor"),
        )
        wrong_agent = live.api.raw.get(
            live.path(live.scoped(SCRIBE, MAIN) + f"/conversations/{thread}"),
            headers=live.as_("editor"),
        )

        assert wrong_project.status_code == 404
        assert wrong_graph.status_code == 404
        assert wrong_agent.status_code == 404
        # A Project of another Workspace reads the same way, from a member of both.
        headers = live.as_("owner")

        foreign_read = live.api.raw.get(
            live.path(
                live.scoped(RESEARCH, MAIN) + f"/conversations/{thread}",
                project=live.foreign_project,
            ),
            headers=headers,
        )
        wrong_events = live.api.raw.get(
            live.path(
                live.scoped(SCRIBE, NOTES) + f"/conversations/{thread}/events{''}"
            ),
            headers=live.as_("editor"),
        )
        wrong_active = live.api.raw.get(
            live.path(
                live.scoped(SCRIBE, MAIN) + f"/conversations/{thread}/active-turn"
            ),
            headers=live.as_("editor"),
        )
        wrong_send = live.api.raw.post(
            live.path(live.scoped(SCRIBE, NOTES) + f"/conversations/{thread}/turns"),
            json={"client_turn_id": "client-2", "text": "Elsewhere."},
            headers=live.as_("editor"),
        )
        wrong_cancel = live.api.raw.post(
            live.path(live.scoped(SCRIBE, MAIN) + f"/conversations/{thread}/cancel"),
            json={},
            headers=live.as_("editor"),
        )

        assert foreign_read.status_code == 404
        assert wrong_events.status_code == 404
        assert wrong_active.status_code == 404
        assert wrong_send.status_code == 404
        assert wrong_cancel.status_code == 404

        # The write that a body could aim somewhere else: a Stop carrying another thread's
        # turn id is refused rather than stopping that turn. Both threads are the same Agent,
        # so the only difference between them is the conversation in the path.
        elsewhere_response = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.StartAgentConversationRequest(title=""),
            headers=live.as_("editor"),
        )
        assert elsewhere_response.status_code == 201, elsewhere_response.text
        elsewhere = elsewhere_response.data.id
        script_two = live.scripted.add(Script(["Half."], park_after=0))
        running = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=elsewhere,
            body=wire.SendAgentTurnRequest(
                client_turn_id="other-1", text="Second thread."
            ),
            headers=live.as_("editor"),
        )
        assert running.status_code == 201, running.text

        turn_parked = script_two.parked.wait(WAIT_SECONDS)

        assert turn_parked
        running_body = running.data
        turn_id = running_body.id
        refused = live.api.raw.post(
            live.path(live.scoped(RESEARCH, MAIN) + f"/conversations/{thread}/cancel"),
            json={"turn_id": str(turn_id)},
            headers=live.as_("editor"),
        )
        assert refused.status_code == 404, refused.text
        assert running_body.status == "running"

        cancellation = live.api.agents.cancel_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=elsewhere,
            body=wire.CancelAgentTurnRequest(turn_id=turn_id),
            headers=live.as_("editor"),
        )

        assert cancellation.status_code == 200
        script_two.release()


def test_a_conversation_of_another_workspace_is_not_here_at_all(tmp_path: Path) -> None:
    with stage(tmp_path) as live:
        headers = live.as_("owner")
        foreign = live.api.agents.start_agent_conversation(
            workspace_id=live.other_workspace,
            project_id=live.foreign_project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.StartAgentConversationRequest(title="Elsewhere"),
            headers=headers,
        )
        assert foreign.status_code == 201, foreign.text
        foreign_id = foreign.data.id

        # The same member, the same Agent name, the other Workspace's path: served.
        fetched = live.api.agents.get_agent_conversation(
            workspace_id=live.other_workspace,
            project_id=live.foreign_project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=foreign_id,
            headers=headers,
        )
        assert fetched.status_code == 200
        # Addressed from this Workspace, it is simply not there.
        foreign_read = live.api.raw.get(
            live.path(live.scoped(RESEARCH, MAIN) + f"/conversations/{foreign_id}"),
            headers=headers,
        )

        assert foreign_read.status_code == 404


def test_the_events_route_resumes_where_a_reader_stopped(tmp_path: Path) -> None:
    with stage(tmp_path) as live:
        thread_response = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.StartAgentConversationRequest(title=""),
            headers=live.as_("editor"),
        )
        assert thread_response.status_code == 201, thread_response.text
        thread = thread_response.data.id
        script = live.scripted.add(Script(["An answer."]))

        sent = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(client_turn_id="client-1", text="Q"),
            headers=live.as_("editor"),
        )

        assert sent.status_code == 201
        settled(script)

        whole = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=live.as_("editor"),
        ).data
        assert whole.last_sequence == 3
        assert [event.sequence for event in whole.events] == [1, 2, 3]

        resumed = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            after_sequence=2,
            headers=live.as_("editor"),
        ).data
        assert [event.sequence for event in resumed.events] == [3]
        assert resumed.next_sequence == 3

        paged = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            limit=2,
            headers=live.as_("editor"),
        ).data
        assert [event.sequence for event in paged.events] == [1, 2]
        assert paged.last_sequence == 3, "a page looked like the whole thread"
        empty = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            after_sequence=99,
            headers=live.as_("editor"),
        ).data
        assert empty.events == []


def test_a_fork_copies_the_prefix_and_refuses_a_sequence_it_does_not_have(
    tmp_path: Path,
) -> None:
    with stage(tmp_path) as live:
        thread_response = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.StartAgentConversationRequest(title=""),
            headers=live.as_("editor"),
        )
        assert thread_response.status_code == 201, thread_response.text
        thread = thread_response.data.id
        script = live.scripted.add(Script(["First answer."]))

        first_send = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(client_turn_id="client-1", text="Q one"),
            headers=live.as_("editor"),
        )

        assert first_send.status_code == 201
        settled(script)

        forked = live.api.agents.fork_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.ForkAgentConversationRequest(
                at_sequence=1, title="Continue from the question"
            ),
            headers=live.as_("editor"),
        )
        assert forked.status_code == 201, forked.text
        copy = forked.data
        assert copy.id != thread
        assert copy.source_conversation_id == thread
        assert copy.source_sequence == 1
        # A fork continues the same Agent in the same Project; it is not a way to move a thread.
        assert copy.project_id == live.project
        assert copy.graph_id == MAIN
        assert copy.agent_id == RESEARCH
        copy_events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=copy.id,
            headers=live.as_("editor"),
        ).data.events
        assert [event.sequence for event in copy_events] == [1]

        second = live.scripted.add(Script(["Second answer."]))

        fork_send = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=copy.id,
            body=wire.SendAgentTurnRequest(client_turn_id="client-1", text="Q two"),
            headers=live.as_("editor"),
        )

        assert fork_send.status_code == 201
        settled(second)
        # The source keeps going untouched.
        source_events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=live.as_("editor"),
        ).data.events
        assert [event.sequence for event in source_events] == [1, 2, 3]
        # And the copy's next turn is built from only what it copied: the answer that arrived
        # after the cut is not in the history the model was given, and the question it was cut at
        # is. That is what "continue from here" has to mean for the model, not only for the list.
        seen_parts = [
            getattr(part, "content", None)
            for message in second.messages[0]
            for part in message.parts
        ]
        assert "Q one" in seen_parts
        assert "First answer." not in seen_parts

        refused = live.api.raw.post(
            live.path(live.scoped() + f"/conversations/{thread}/fork"),
            json={"at_sequence": 99},
            headers=live.as_("editor"),
        )
        assert refused.status_code == 422, refused.text
        detail = error_body(refused).detail
        assert isinstance(detail, dict)
        assert detail["code"] == "agent_fork_sequence_unknown"

        invalid_fork = live.api.raw.post(
            live.path(live.scoped() + f"/conversations/{thread}/fork"),
            json={"at_sequence": 0},
            headers=live.as_("editor"),
        )

        assert invalid_fork.status_code == 422
