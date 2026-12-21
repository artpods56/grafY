"""Agent model configuration and write-only keys (#202).

The submitted key must stay out of responses, including failure details.
"""

from pathlib import Path

from grafy_client import wire

from apps.api.tests.features.agents.integration.route_support import (
    AGENT_KEY,
    DEPLOYMENT_KEY,
    MAIN,
    NOTES,
    RESEARCH,
    SCRIBE,
    Script,
    settled,
    stage,
)


def test_the_model_configuration_is_readable_and_the_key_write_only(
    tmp_path: Path,
) -> None:
    with stage(tmp_path) as live:
        deployment = live.api.agents.get_agent_model(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=MAIN,
            agent_id=RESEARCH,
            headers=live.as_("editor"),
        )
        assert deployment.status_code == 200, deployment.text
        assert deployment.response.json() == {
            "source": "deployment",
            "model_name": "llama-4",
            "base_url": "https://models.example/v1",
            "key_configured": True,
        }
        assert DEPLOYMENT_KEY not in deployment.text

        own = live.api.agents.get_agent_model(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )
        assert own.status_code == 200, own.text
        own_body = own.data
        assert own_body.source == "agent"
        assert own_body.key_configured is False

        stored = live.api.agents.set_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            body=wire.SetAgentKeyRequest(value=AGENT_KEY),
            headers=live.as_("editor"),
        )
        assert stored.status_code == 200, stored.text
        assert stored.response.json() == {
            "agent_id": SCRIBE,
            "configured": True,
        }
        assert AGENT_KEY not in stored.text

        model_after_save = live.api.agents.get_agent_model(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )

        assert AGENT_KEY not in model_after_save.text
        configured = live.api.agents.get_agent_model(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )
        assert configured.data.key_configured is True

        cleared = live.api.agents.clear_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )
        assert cleared.status_code == 204, cleared.text
        assert cleared.content == b""
        cleared_model = live.api.agents.get_agent_model(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )
        assert cleared_model.data.key_configured is False
        # Clearing twice is the same answer, because the state a person asked about is the same.
        key_removal = live.api.agents.clear_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )

        assert key_removal.status_code == 204

        # A card that is not on the canvas has no configuration surface, only a 404.
        missing_model = live.api.raw.get(
            live.path(live.scoped("absent", MAIN) + "/model"),
            headers=live.as_("editor"),
        )
        missing_key = live.api.raw.put(
            live.path(live.scoped("absent", MAIN) + "/key"),
            json={"value": AGENT_KEY},
            headers=live.as_("editor"),
        )

        assert missing_model.status_code == 404
        assert missing_key.status_code == 404


def test_an_agent_that_needs_a_key_it_does_not_have_says_so(tmp_path: Path) -> None:
    """The refusal is an operator's answer, and it strands nothing.

    Resolution happens before the receipt is written, so a turn that could never be dialled
    leaves no running row behind and holds no credential: the thread stays openable and the
    next question is answerable once the key is there.
    """

    with stage(tmp_path) as live:
        thread_response = live.api.agents.start_agent_conversation(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            body=wire.StartAgentConversationRequest(title=""),
            headers=live.as_("editor"),
        )
        assert thread_response.status_code == 201, thread_response.text
        thread = thread_response.data.id
        refused = live.api.raw.post(
            live.path(live.scoped(SCRIBE, NOTES) + f"/conversations/{thread}/turns"),
            json={"client_turn_id": "client-1", "text": "Ask the custom model"},
            headers=live.as_("editor"),
        )
        assert refused.status_code == 503, refused.text
        assert AGENT_KEY not in refused.text
        events = live.api.agents.list_agent_conversation_events(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            conversation_id=thread,
            headers=live.as_("editor"),
        ).data.events
        assert events == []

        active_after_refusal = live.api.agents.get_active_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            conversation_id=thread,
            headers=live.as_("editor"),
        )

        assert active_after_refusal.data is None

        key_saved = live.api.agents.set_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            body=wire.SetAgentKeyRequest(value=AGENT_KEY),
            headers=live.as_("editor"),
        )

        assert key_saved.status_code == 200
        script = live.scripted.add(Script(["With its own key."]))
        sent = live.api.agents.send_agent_turn(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            conversation_id=thread,
            body=wire.SendAgentTurnRequest(
                client_turn_id="client-1", text="Ask the custom model"
            ),
            headers=live.as_("editor"),
        )
        assert sent.status_code == 201, sent.text
        settled(script)

        key_removed = live.api.agents.clear_agent_key(
            workspace_id=live.workspace,
            project_id=live.project,
            graph_id=NOTES,
            agent_id=SCRIBE,
            headers=live.as_("editor"),
        )

        assert key_removed.status_code == 204
