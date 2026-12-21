"""Repeated Stop requests for a running Agent turn (#202)."""

from pathlib import Path

from grafy_client import wire

from apps.api.tests.features.agents.integration.route_support import (
    MAIN,
    RESEARCH,
    WAIT_SECONDS,
    Script,
    settled,
    stage,
)


def test_a_stop_is_a_request_and_answering_twice_changes_nothing(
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
        script = live.scripted.add(Script(["Half."], park_after=0))
        sent = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(client_turn_id="client-1", text="Ask"),
            headers=live.as_("editor"),
        )
        assert sent.status_code == 201, sent.text

        turn_parked = script.parked.wait(WAIT_SECONDS)

        assert turn_parked

        first = live.api.agents.cancel_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.CancelAgentTurnRequest(),
            headers=live.as_("editor"),
        )
        assert first.status_code == 200, first.text
        first_body = first.data
        assert first_body.status == "cancelled"
        second = live.api.agents.cancel_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.CancelAgentTurnRequest(),
            headers=live.as_("editor"),
        )
        assert second.status_code == 200, second.text
        assert second.response.json() == first.response.json()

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
            "turn_outcome",
        ]
        assert isinstance(events[1].payload, wire.TurnOutcomePayload)
        assert events[1].payload.outcome == "cancelled"
        script.release()

        # And the thread is free again: the next question is a new turn, not a busy refusal.
        next_script = live.scripted.add(Script(["After the stop."]))
        again = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(client_turn_id="client-2", text="Again?"),
            headers=live.as_("editor"),
        )
        assert again.status_code == 201, again.text
        settled(next_script)
        assert again.data.id != first_body.id
