"""Agent turn receipts, room events and admission rules (#202).

Repeating the same turn id and text reuses the turn. Changing the text conflicts,
and a busy conversation identifies the turn already running.
"""

from pathlib import Path

from grafy_client import wire
from grafy_client.errors import error_body

from apps.api.tests.features.agents.integration.route_support import (
    DEPLOYMENT_KEY,
    MAIN,
    RESEARCH,
    WAIT_SECONDS,
    Script,
    settled,
    stage,
)


def test_a_send_answers_a_receipt_and_the_answer_arrives_in_the_events(
    tmp_path: Path,
) -> None:
    """The route is the admission, the events are the answer, the room is the middle."""

    with stage(tmp_path) as live:
        room = live.room()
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
        script = live.scripted.add(Script(["The diary says ", "it rained."]))

        sent = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(
                client_turn_id="client-1", text="What did the diary say?"
            ),
            headers=live.as_("editor"),
        )
        assert sent.status_code == 201, sent.text
        receipt = sent.data
        assert receipt.status == "running"
        assert receipt.client_turn_id == "client-1"
        assert receipt.user_message_sequence == 1
        assert receipt.model_name == "llama-4"
        assert receipt.model_source == "deployment"
        # The receipt is not the answer, and never carries the question's text or a credential.
        assert "text" not in sent.response.json()
        assert "What did the diary say?" not in sent.text
        assert DEPLOYMENT_KEY not in sent.text

        started = room.until("agent.turn.started")
        assert started["turn"]["turn_id"] == str(receipt.id)
        finished = room.until("agent.turn.finished")
        assert finished["turn_id"] == str(receipt.id)
        assert finished["outcome"] == "completed"

        settled(script)
        events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=live.as_("editor"),
        ).data.events
        assert [event.payload.kind for event in events] == [
            "user_message",
            "assistant_message",
            "turn_outcome",
        ]
        assert isinstance(events[1].payload, wire.AssistantMessagePayload)
        assert events[1].payload.text == "The diary says it rained."
        assert isinstance(events[2].payload, wire.TurnOutcomePayload)
        assert events[2].payload.outcome == "completed"

        active_after_send = live.api.agents.get_active_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=live.as_("editor"),
        )

        assert active_after_send.data is None


def test_a_repeated_send_answers_the_turn_it_already_made(tmp_path: Path) -> None:
    """One client turn id is one turn: no second question, no second event, no second call."""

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
        script = live.scripted.add(Script(["One answer."]))
        first = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(
                client_turn_id="client-1", text="What happened?"
            ),
            headers=live.as_("editor"),
        )
        assert first.status_code == 201, first.text
        settled(script)

        again = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(
                client_turn_id="client-1", text="What happened?"
            ),
            headers=live.as_("editor"),
        )
        assert again.status_code == 201, again.text
        assert again.data.id == first.data.id
        assert script.calls == 1

        events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=live.as_("editor"),
        ).data.events
        assert [event.payload.kind for event in events] == [
            "user_message",
            "assistant_message",
            "turn_outcome",
        ]
        assert isinstance(events[0].payload, wire.UserMessagePayload)
        assert events[0].payload.text == "What happened?"


def test_the_same_turn_id_with_different_text_is_a_conflict(tmp_path: Path) -> None:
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
        first = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(
                client_turn_id="client-1", text="What happened?"
            ),
            headers=live.as_("editor"),
        )
        settled(script)
        assert first.status_code == 201, first.text
        first_body = first.data

        mutated = live.api.raw.post(
            live.path(live.scoped(RESEARCH, MAIN) + f"/conversations/{thread}/turns"),
            json={"client_turn_id": "client-1", "text": "What happened? Be thorough."},
            headers=live.as_("editor"),
        )
        assert mutated.status_code == 409, mutated.text
        detail = error_body(mutated).detail
        assert isinstance(detail, dict)
        assert detail["code"] == "agent_turn_id_reused"
        assert detail["turn_id"] == str(first_body.id)
        assert script.calls == 1
        events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=live.as_("editor"),
        ).data.events
        assert len(events) == 3


def test_a_second_question_to_a_busy_conversation_names_the_turn_it_would_have_run_behind(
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
        parked = live.scripted.add(Script(["Half an answer."], park_after=0))
        first = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(client_turn_id="client-1", text="First"),
            headers=live.as_("editor"),
        )
        assert first.status_code == 201, first.text
        first_body = first.data

        turn_parked = parked.parked.wait(WAIT_SECONDS)

        assert turn_parked

        busy = live.api.raw.post(
            live.path(live.scoped(RESEARCH, MAIN) + f"/conversations/{thread}/turns"),
            json={"client_turn_id": "client-2", "text": "Second"},
            headers=live.as_("editor"),
        )
        assert busy.status_code == 409, busy.text
        detail = error_body(busy).detail
        assert isinstance(detail, dict)
        assert detail["code"] == "agent_conversation_busy"
        assert detail["turn_id"] == str(first_body.id)
        assert parked.calls == 1

        in_flight = live.api.agents.get_active_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=live.as_("editor"),
        )
        assert in_flight.status_code == 200, in_flight.text
        body = in_flight.data
        assert body is not None
        assert body.turn.id == first_body.id
        assert body.partial_text == ""
        assert body.message_id is not None

        stopped = live.api.agents.cancel_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.CancelAgentTurnRequest(),
            headers=live.as_("editor"),
        )
        assert stopped.status_code == 200, stopped.text
        stopped_body = stopped.data
        assert stopped_body.id == first_body.id
        assert stopped_body.status == "cancelled"
        parked.release()
