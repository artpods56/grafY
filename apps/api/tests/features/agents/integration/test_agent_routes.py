"""The Agent HTTP surface: tenancy, capability, idempotence and the write-only key (#202).

Every rule this suite checks is a rule a caller could otherwise break by accident:

* **The whole path is the scope.** A conversation found inside the caller's Workspace is not
  yet the conversation this URL is about: one Workspace holds many Projects, one Project many
  Graphs and one Graph many Agents. Each of those three mismatches is answered 404, the same
  answer a conversation of another Workspace gets, so nothing here confirms where a thread the
  caller guessed really lives.
* **The capability is checked before the conversation is touched**, and the route declares the
  one the service re-checks — `view_project` to read a thread, `start_run` to open, fork, send
  and cancel, `edit_project` for an Agent's model and key. Real sessions and real Personal
  Access Tokens drive this, with no identity override on the workspace seam: a scope is only
  proven against a caller that carries one.
* **A send is admitted once.** Same client turn id and same text returns the same turn with one
  user message and one model call; different text under one id is a conflict; a second question
  to a busy conversation names the turn it would have run behind. Cancel answers the same way
  however often it is asked.
* **The key never comes back.** Set it, read the configuration, clear it: the submitted value
  appears in no response, and no failure account repeats it.

The model is a scripted pydantic-ai `FunctionModel` behind the composition's own
`turn_model_factory` seam, so a turn streams, parks and finishes on the test's say-so and no
request leaves the process. `TestClient` runs the app on its own loop in another thread, so the
gates are `threading.Event` objects awaited through `asyncio.to_thread`, and every wait in this
file is on an event or a room frame — never on a clock.
"""

import asyncio
import base64
import threading
from collections.abc import AsyncIterator, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import cast
from uuid import UUID, uuid4

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.agents.dependencies import agent_turn_service
from grafy_api.features.agents.service import AgentService
from grafy_api.features.auth.contracts import IssuedSession
from grafy_api.ports.agent_model import AgentTurnModel
from grafy_api.realtime.agent_events import ProjectAgentEvents
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.project_creation import MAIN_GRAPH_ID
from grafy_core.domain.collaboration import (
    AddAgentCommand,
    AddGraphCommand,
    InGraphCommand,
    ProjectCommand,
)
from grafy_core.domain.graph_documents import (
    CustomAgentModel,
    DeploymentAgentModel,
    GraphAgent,
    GraphDocument,
)
from grafy_core.domain.identity import ActorContext, User, WorkspaceRole
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import (
    auth_service,
    client_with_overrides,
    create_db_url,
    db,
    with_setting_values,
)
from grafy_testkit.api.runs import Room
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.factories.identity import IdentitySeeder
from pydantic import SecretStr
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models.function import AgentInfo, FunctionModel
from starlette.testclient import WebSocketTestSession

MAIN = MAIN_GRAPH_ID
NOTES = "notes"
RESEARCH = "research"
SCRIBE = "scribe"
ORIGIN = "http://testserver"
DEPLOYMENT_KEY = "deployment-key-0123456789abcdef"
AGENT_KEY = "agent-owned-key-0123456789abcdef"
CUSTOM_ENDPOINT = "https://models.example/v1"
WAIT_SECONDS = 20.0


class Script:
    """One turn's stream, driven from the test thread.

    `park_after` is how many chunks may go out before the stream waits on an event only the
    test can open — the honest way to put a turn in the state "running, half answered" that a
    busy refusal, a Stop and an in-flight read are all about. `finished` says the script ran
    out, which is what a test waits for before it reads the stored answer.
    """

    def __init__(self, chunks: Sequence[str], *, park_after: int | None = None) -> None:
        self.chunks = tuple(chunks)
        self.park_after = park_after
        self.calls = 0
        self.started = threading.Event()
        self.parked = threading.Event()
        self.finished = threading.Event()
        # Set on the way out of the turn, which the runtime does only after it has written the
        # turn's ending: a test that reads the conversation once this is set is reading the
        # committed answer rather than racing the task that writes it.
        self.handed_back = threading.Event()
        self.messages: list[list[ModelMessage]] = []
        self._release = threading.Event()

    def release(self) -> None:
        self._release.set()

    async def aclose(self) -> None:
        self.handed_back.set()

    def model(self) -> FunctionModel:
        async def stream(
            messages: list[ModelMessage], _info: AgentInfo
        ) -> AsyncIterator[str]:
            self.calls += 1
            self.messages.append(list(messages))
            self.started.set()
            for index, chunk in enumerate(self.chunks):
                if self.park_after is not None and index >= self.park_after:
                    self.parked.set()
                    await asyncio.to_thread(self._release.wait)
                yield chunk
            self.finished.set()

        return FunctionModel(stream_function=stream)


class ScriptedTurns:
    """The composition seam: a turn dials a script instead of an endpoint."""

    def __init__(self) -> None:
        self.scripts: list[Script] = []
        self._next = 0

    def add(self, script: Script) -> Script:
        self.scripts.append(script)
        return script

    def take(self) -> Script:
        script = self.scripts[min(self._next, len(self.scripts) - 1)]
        self._next += 1
        return script

    def turn_model(self, _resolved: object) -> AgentTurnModel:
        """No credential, no transport: a script owns nothing but the test's attention."""

        script = self.take()
        return AgentTurnModel(chat_model=script.model(), close=script.aclose)

    def release_all(self) -> None:
        for script in self.scripts:
            script.release()


@dataclass
class Stage:
    """The live app, two Projects in one Workspace, one in another, and its callers."""

    client: TestClient
    api: TestSDK
    settings: Settings
    workspace: UUID
    other_workspace: UUID
    project: UUID
    other_project: UUID
    foreign_project: UUID
    sessions: dict[str, IssuedSession]
    scripted: ScriptedTurns
    services: list[AgentService] = field(default_factory=list)
    open_rooms: list[WebSocketTestSession] = field(default_factory=list)

    @property
    def app(self) -> FastAPI:
        return cast(FastAPI, self.client.app)

    def path(self, suffix: str, *, project: UUID | None = None) -> str:
        return (
            f"/v1/workspaces/{self.workspace}/projects/"
            f"{project or self.project}{suffix}"
        )

    def scoped(self, agent_id: str = RESEARCH, graph_id: str = MAIN) -> str:
        return f"/graphs/{graph_id}/agents/{agent_id}"

    def as_(self, who: str) -> dict[str, str]:
        """Become one browser caller for the next request."""

        self.client.cookies.clear()
        issued = self.sessions[who]
        self.api.authenticate(issued)
        return {"Origin": ORIGIN, "X-CSRF-Token": issued.csrf_value}

    def token(
        self, label: str, *scopes: wire.PersonalAccessTokenScope, who: str = "owner"
    ) -> dict[str, str]:
        """Mint a Workspace token with exactly these scopes and present nothing else.

        Minted by a member of this Workspace, so every token differs from the next only in
        scope: a refusal can then only be about the scope.
        """

        response = self.api.workspaces.create_personal_access_token(
            workspace_id=self.workspace,
            body=wire.PersonalAccessTokenCreateRequest(
                label=label,
                scopes=list(scopes),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            ),
            headers=self.as_(who),
        )
        if response.status_code != 201:
            raise AssertionError(
                f"expected HTTP 201, got {response.status_code}: {response.text}"
            )
        issued = response.data
        self.client.cookies.clear()
        return {"Authorization": f"Bearer {issued.token}"}

    def room(self, who: str = "editor", *, project: UUID | None = None) -> Room:
        """One participant of this Project's room, frames read on a bounded queue."""

        self.as_(who)
        session = self.client.websocket_connect(
            f"/v1/workspaces/{self.workspace}/projects/{project or self.project}/room",
            headers={"Origin": ORIGIN},
        )
        # The handshake is only half a room: `__enter__` is what starts the session's task on
        # the app loop, and a session that never entered has no portal to send or receive on.
        session.__enter__()
        self.open_rooms.append(session)
        room = Room(session)
        room.expect("room.ready")
        return room


@dataclass(frozen=True)
class Cast:
    owner: User
    editor: User
    viewer: User
    workspace: UUID
    other_workspace: UUID


async def _seed(database_url: str) -> Cast:
    async with db(database_url) as database:
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        owner = await seeder.user(email="owner@example.test", display_name="Owner")
        editor = await seeder.user(email="editor@example.test", display_name="Editor")
        viewer = await seeder.user(email="viewer@example.test", display_name="Viewer")
        workspace = await seeder.workspace(slug="team", name="Team")
        other = await seeder.workspace(slug="other", name="Other")
        for user, role in (
            (owner, WorkspaceRole.OWNER),
            (editor, WorkspaceRole.EDITOR),
            (viewer, WorkspaceRole.VIEWER),
        ):
            await seeder.membership(user=user, workspace=workspace, role=role)
        await seeder.membership(user=owner, workspace=other, role=WorkspaceRole.OWNER)
        return Cast(
            owner=owner,
            editor=editor,
            viewer=viewer,
            workspace=workspace.id,
            other_workspace=other.id,
        )


async def _open_project(
    database_url: str,
    *,
    settings: Settings,
    cast: Cast,
    workspace_id: UUID,
    name: str,
    agents: Mapping[str, GraphAgent],
) -> UUID:
    """Open a Project and put one Agent on each of its Graphs.

    Through the real commands rather than by writing a document: an Agent gets onto a canvas by
    `add_agent`, a second Graph by `add_graph`, and those are the paths the routes under test
    then read the canvas through.
    """

    async with db(database_url) as database:
        service = CollaborationService(
            lambda: SqlAlchemyUnitOfWork(database.sessions),
            command_hmac_key=settings.keys.resolved_command_hmac_key(),
            command_hmac_key_version=settings.keys.command_hmac_key_version,
        )
        actor = ActorContext(user_id=cast.owner.id, credential_reference="test-seed")
        creation = await service.create_project(
            actor=actor, workspace_id=workspace_id, name=name
        )
        sequence = creation.head.collaboration_sequence
        if agents:
            commands: list[ProjectCommand] = []
            for graph_id, agent in agents.items():
                if graph_id != MAIN_GRAPH_ID:
                    commands.append(
                        AddGraphCommand(
                            graph_id=graph_id,
                            name=f"Graph {graph_id}",
                            document=GraphDocument(),
                        )
                    )
                commands.append(
                    InGraphCommand(
                        graph_id=graph_id,
                        command=AddAgentCommand(agent=agent),
                    )
                )
            await service.submit_commands(
                actor=actor,
                workspace_id=workspace_id,
                project_id=creation.project.id,
                command_id=uuid4(),
                observed_sequence=sequence,
                observed_room_epoch=creation.head.room_epoch,
                commands=tuple(commands),
            )
        return creation.project.id


async def _sessions(
    settings: Settings, database_url: str, cast: Cast
) -> dict[str, IssuedSession]:
    async with db(database_url) as database:
        service = auth_service(settings, database)
        return {
            "owner": await service.issue_session(cast.owner.id),
            "editor": await service.issue_session(cast.editor.id),
            "viewer": await service.issue_session(cast.viewer.id),
        }


@contextmanager
def stage(tmp_path: Path, name: str = "agents") -> Iterator[Stage]:
    database_url = create_db_url(tmp_path, f"{name}.sqlite3")
    settings = with_setting_values(
        Settings(app=AppConfig(public_origin=ORIGIN)),
        database_url=SecretStr(database_url),
        workspace=tmp_path / "workbench",
        credential_encryption_key=SecretStr(
            base64.b64encode(b"k" * 32).decode("ascii")
        ),
        agent_default_model="llama-4",
        agent_default_base_url="https://models.example/v1",
        agent_default_api_key=SecretStr(DEPLOYMENT_KEY),
    )

    async def prepare() -> tuple[Cast, dict[str, IssuedSession]]:
        cast = await _seed(database_url)
        return cast, await _sessions(settings, database_url, cast)

    cast, sessions = asyncio.run(prepare())
    research = GraphAgent(
        id=RESEARCH,
        name=RESEARCH.title(),
        instructions="Answer from the sources on the canvas.",
        model=DeploymentAgentModel(),
    )
    scribe = GraphAgent(
        id=SCRIBE,
        name=SCRIBE.title(),
        instructions="Answer from the sources on the canvas.",
        model=CustomAgentModel(endpoint=CUSTOM_ENDPOINT, model="gpt-5-mini"),
    )
    project = asyncio.run(
        _open_project(
            database_url,
            settings=settings,
            cast=cast,
            workspace_id=cast.workspace,
            name="Sources",
            agents={MAIN: research, NOTES: scribe},
        )
    )
    other_project = asyncio.run(
        _open_project(
            database_url,
            settings=settings,
            cast=cast,
            workspace_id=cast.workspace,
            name="Other sources",
            agents={MAIN: research},
        )
    )
    foreign_project = asyncio.run(
        _open_project(
            database_url,
            settings=settings,
            cast=cast,
            workspace_id=cast.other_workspace,
            name="Elsewhere",
            agents={MAIN: research},
        )
    )

    scripted = ScriptedTurns()
    services: list[AgentService] = []

    def scripted_turn_service(request: Request) -> AgentService:
        """One turn runtime for the whole test, built on the app's own database and room.

        Built lazily and once: the first send creates it inside the app's loop, and every later
        request — including the Stop — has to reach the same instance, because a running turn
        is a task one owner holds. Everything else about it is the production composition: the
        same unit of work, the same resolver, the same Project room fan-out. Only the dialled
        model is a script.
        """

        if services:
            return services[0]
        resources = get_resources(request.app)
        service = AgentService(
            unit_of_work_factory=lambda: SqlAlchemyUnitOfWork(
                resources.database.sessions, cleanups=resources.database.cleanups
            ),
            models=resources.agent_models,
            publisher=ProjectAgentEvents(hub=resources.project_room_hub),
            turn_model_factory=scripted.turn_model,
            partial_interval_seconds=0.0,
        )
        services.append(service)
        return service

    with client_with_overrides(
        settings=settings,
        overrides={agent_turn_service: scripted_turn_service},
    ) as client:
        api = TestSDK(client)
        api.authenticate(sessions["owner"])
        live = Stage(
            client=client,
            api=api,
            settings=settings,
            workspace=cast.workspace,
            other_workspace=cast.other_workspace,
            project=project,
            other_project=other_project,
            foreign_project=foreign_project,
            sessions=sessions,
            scripted=scripted,
            services=services,
        )
        try:
            yield live
        finally:
            scripted.release_all()
            while live.open_rooms:
                session = live.open_rooms.pop()
                try:
                    session.__exit__(None, None, None)
                except BaseException:  # noqa: BLE001 - a cleanup cannot fail a test
                    pass
            # Stopped on the app's own loop, before that loop goes away: a turn is a task and
            # a task left behind outlives the claim the next test makes about its own state.
            portal = getattr(client, "portal", None)
            if services and portal is not None:
                try:
                    portal.call(_stop, services[0])
                except BaseException:  # noqa: BLE001 - the test has already reported
                    pass


async def _stop(service: AgentService) -> None:
    await service.close(timeout_seconds=0.5)
    await service.aclose()


def settled(script: Script) -> Script:
    """Wait for the turn's ending to be written, then hand the script back.

    `finished` would be the model running out, which happens before the answer and the outcome
    are stored; `handed_back` is the runtime's own last act with the client, after the
    transaction. A test that reads the thread on this signal reads what was committed.
    """

    handed_back = script.handed_back.wait(WAIT_SECONDS)

    assert handed_back, "the scripted turn never handed back"
    return script


# --- the path is the scope ----------------------------------------------------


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


# --- send, its answer, and its idempotence ------------------------------------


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


# --- configuration, and the key that never comes back -------------------------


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


# --- capabilities and scopes --------------------------------------------------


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
