"""Shared app, callers and scripted model for the Agent HTTP tests (#202).

The scripted FunctionModel lets tests pause and release a stream without making
network requests. TestClient runs the app on a separate thread, so the stream
waits on threading.Event through asyncio.to_thread.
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
