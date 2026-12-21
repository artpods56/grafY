"""Agent route capabilities for browser sessions and Personal Access Tokens (#202).

Reading requires view_project, opening, forking, sending and stopping require
start_run, and changing the model or key requires edit_project.
"""

from pathlib import Path

from grafy_client import wire

from apps.api.tests.features.agents.integration.route_support import (
    AGENT_KEY,
    MAIN,
    NOTES,
    RESEARCH,
    SCRIBE,
    Script,
    settled,
    stage,
)


def test_reading_a_thread_is_view_project_and_sending_one_is_start_run(
    tmp_path: Path,
) -> None:
    with stage(tmp_path) as live:
        thread_response = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.StartAgentConversationRequest(title=""),
            headers=live.as_("owner"),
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
            headers=live.as_("owner"),
        )

        assert sent.status_code == 201
        settled(script)

        viewer = live.as_("viewer")

        visible_threads = live.api.agents.list_agent_conversations(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            headers=viewer,
        )
        visible_thread = live.api.agents.get_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=viewer,
        )
        visible_events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=viewer,
        )
        visible_turn = live.api.agents.get_active_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=thread,
            headers=viewer,
        )
        visible_model = live.api.agents.get_agent_model(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            headers=viewer,
        )

        assert visible_threads.status_code == 200
        assert visible_thread.status_code == 200
        assert visible_events.status_code == 200
        assert visible_turn.status_code == 200
        assert visible_model.status_code == 200

        refused = live.api.raw.post(
            live.path(live.scoped(RESEARCH, MAIN) + f"/conversations/{thread}/turns"),
            json={"client_turn_id": "client-2", "text": "Q2"},
            headers=viewer,
        )
        assert refused.status_code == 403, refused.text

        forbidden_create = live.api.raw.post(
            live.path(live.scoped(RESEARCH, MAIN) + "/conversations"),
            json={"title": ""},
            headers=viewer,
        )
        forbidden_fork = live.api.raw.post(
            live.path(live.scoped() + f"/conversations/{thread}/fork"),
            json={"at_sequence": 1},
            headers=viewer,
        )
        forbidden_cancel = live.api.raw.post(
            live.path(live.scoped(RESEARCH, MAIN) + f"/conversations/{thread}/cancel"),
            json={},
            headers=viewer,
        )
        forbidden_save = live.api.raw.put(
            live.path(live.scoped(RESEARCH, MAIN) + "/key"),
            json={"value": AGENT_KEY},
            headers=viewer,
        )
        forbidden_remove = live.api.raw.delete(
            live.path(live.scoped(RESEARCH, MAIN) + "/key"), headers=viewer
        )

        assert forbidden_create.status_code == 403
        assert forbidden_fork.status_code == 403
        assert forbidden_cancel.status_code == 403
        assert forbidden_save.status_code == 403
        assert forbidden_remove.status_code == 403
        # An editor, who holds start_run and edit_project, is served by all of them.
        editor = live.as_("editor")

        saved_key = live.api.agents.set_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.SetAgentKeyRequest(value=AGENT_KEY),
            headers=editor,
        )
        removed_key = live.api.agents.clear_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            headers=editor,
        )

        assert saved_key.status_code == 200
        assert removed_key.status_code == 204


def test_a_token_is_served_by_its_scopes_and_refused_by_the_rest(
    tmp_path: Path,
) -> None:
    """Role is not enough: below the route a token's scope is invisible, so the route is the gate.

    Each request is made with a token whose role would allow it, so a 200 can only have come
    from the scope and a 403 can only be about the scope.
    """

    with stage(tmp_path) as live:
        opened_id_response = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            body=wire.StartAgentConversationRequest(title=""),
            headers=live.as_("owner"),
        )
        assert opened_id_response.status_code == 201, opened_id_response.text
        opened_id = opened_id_response.data.id
        script = live.scripted.add(Script(["An answer."]))

        sent = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=opened_id,
            body=wire.SendAgentTurnRequest(client_turn_id="client-1", text="Q"),
            headers=live.as_("owner"),
        )

        assert sent.status_code == 201
        settled(script)

        run_only = live.token("run-only", "start_run")

        forbidden_read = live.api.raw.get(
            live.path(live.scoped(RESEARCH, MAIN) + f"/conversations/{opened_id}"),
            headers=run_only,
        )

        assert forbidden_read.status_code == 403

        reader = live.token("reader", "view_project")

        visible_threads = live.api.agents.list_agent_conversations(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            headers=reader,
        )
        visible_thread = live.api.agents.get_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=opened_id,
            headers=reader,
        )
        visible_events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=opened_id,
            headers=reader,
        )
        visible_model = live.api.agents.get_agent_model(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            headers=reader,
        )
        forbidden_send = live.api.raw.post(
            live.path(
                live.scoped(RESEARCH, MAIN) + f"/conversations/{opened_id}/turns"
            ),
            json={"client_turn_id": "client-2", "text": "Q2"},
            headers=reader,
        )
        forbidden_create = live.api.raw.post(
            live.path(live.scoped(RESEARCH, MAIN) + "/conversations"),
            json={"title": ""},
            headers=reader,
        )
        forbidden_cancel = live.api.raw.post(
            live.path(
                live.scoped(RESEARCH, MAIN) + f"/conversations/{opened_id}/cancel"
            ),
            json={},
            headers=reader,
        )
        forbidden_save = live.api.raw.put(
            live.path(live.scoped(RESEARCH, MAIN) + "/key"),
            json={"value": AGENT_KEY},
            headers=reader,
        )

        assert visible_threads.status_code == 200
        assert visible_thread.status_code == 200
        assert visible_events.status_code == 200
        assert visible_model.status_code == 200
        assert forbidden_send.status_code == 403
        assert forbidden_create.status_code == 403
        assert forbidden_cancel.status_code == 403
        assert forbidden_save.status_code == 403

        sender = live.token(
            "sender",
            "view_project",
            "start_run",
        )
        second = live.scripted.add(Script(["Answered by a token."]))
        sent = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            conversation_id=opened_id,
            body=wire.SendAgentTurnRequest(client_turn_id="client-3", text="Q3"),
            headers=sender,
        )
        assert sent.status_code == 201, sent.text
        settled(second)
        # A token that may send may not therefore configure the card it is sending to.
        key_without_scope = live.api.raw.put(
            live.path(live.scoped(RESEARCH, MAIN) + "/key"),
            json={"value": AGENT_KEY},
            headers=sender,
        )

        assert key_without_scope.status_code == 403

        configurer = live.token(
            "configurer",
            "view_project",
            "edit_project",
        )

        saved_key = live.api.agents.set_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            body=wire.SetAgentKeyRequest(value=AGENT_KEY),
            headers=configurer,
        )
        removed_key = live.api.agents.clear_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=configurer,
        )
        send_without_scope = live.api.raw.post(
            live.path(
                live.scoped(RESEARCH, MAIN) + f"/conversations/{opened_id}/turns"
            ),
            json={"client_turn_id": "client-4", "text": "Q4"},
            headers=configurer,
        )

        assert saved_key.status_code == 200
        assert removed_key.status_code == 204
        assert send_without_scope.status_code == 403
