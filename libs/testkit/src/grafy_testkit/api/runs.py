"""One harness for the Run route and Project room tests (ADR 0020).

Both suites need the same three things the composition cannot hand them:

* **A Project opened without HTTP.** The Project routes belong to another change, so
  Projects are opened through :class:`CollaborationService` over its own database
  handle, the way the identity seed already does.
* **A computation that moves only when the test says so.** The Run service installed
  here is the production ``RunService`` with the production document source, result
  store, fingerprint facts and room fan-out, and one substituted seam: the
  computation runner. ``concurrency`` is a harness argument because a test that wants
  two Runs running at once cannot share the deployment's budget.
* **Two actors in one room.** ``ActorSwitcher`` is the single browser-actor override,
  so "as the editor" is one call, and the raw ``TestClient`` is exposed because only
  it can open a WebSocket.

``TestClient`` runs the app on its own event loop in another thread, and the hub
hands every Run and instance publish to that loop, so the gates here are
``threading.Event`` objects awaited through ``asyncio.to_thread`` — never an
``asyncio.Event`` built in the test loop and set from the app loop.

Documents name ``value.integer``, a builtin this build really registers: fingerprints
are computed by the real facts factory, so an unknown operator would be rejected here
exactly as it is in production. Nothing here executes a node — the runner answers
instead, and what it answers is addressed by the fingerprint it was asked for.
"""

import asyncio
import threading
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import cached_property
from pathlib import Path
from queue import Empty, Queue
from typing import Any
from uuid import UUID, uuid4

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.testclient import TestClient
from grafy_api.bootstrap.resources import AppResources, get_resources
from grafy_api.features.collaboration.router import websocket_browser_actor
from grafy_api.features.runs.facts import ApplicationFactsFactory
from grafy_api.features.runs.persistence import (
    PersistentResultStore,
    RepositoryProjectDocuments,
)
from grafy_api.features.runs.service import RunService
from grafy_api.realtime.run_events import ProjectRunEvents
from grafy_api.shared.app_state import get_identity
from grafy_api.shared.auth_dependencies import browser_actor, workspace_actor
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.application.collaboration import CollaborationService
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.collaboration import AddGraphCommand, ProjectCommand
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphNode,
    GraphPoint,
)
from grafy_core.domain.identity import (
    ActorContext,
    User,
    Workspace,
    WorkspaceRole,
)
from grafy_core.kernel.scheduler import ComputationRequest
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_workbench.implementation_identity import RegistryImplementationDigests
from pydantic import SecretStr
from starlette.testclient import WebSocketTestSession

from grafy_testkit.api.app import (
    client_with_overrides,
    create_db_url,
    db,
    with_setting_values,
)
from grafy_testkit.api.sdk import TestSDK, sdk
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.identity import ActorSwitcher

REPO_ROOT = Path(__file__).resolve().parents[5]
UV_LOCK = REPO_ROOT / "uv.lock"

#: How long a participant waits for a frame before the test fails naming the wait.
FRAME_TIMEOUT_SECONDS = 20.0

type _Frame = dict[str, Any]

MAIN_GRAPH_ID = "main"
FLOW_GRAPH_ID = "flow"
OPERATOR_ID = "value.integer"
OPERATOR_VERSION = 1


class GatedRunner:
    """A computation that begins when scheduled and ends when the test allows it.

    Gated by node id, the name a test has: one gate holds exactly the one computation
    the scheduler runs for that node, however many Runs demand it.

    A shut gate is a worker thread parked in ``threading.Event.wait``, which no
    cancellation reaches: the awaiting task dies on ``CancelledError``, the thread stays,
    and the loop that owned the work is left to a five-second executor join on its way
    out. So no gate may outlive its test, including one dispatched *while* teardown runs:
    see :meth:`release_everything`.
    """

    def __init__(self) -> None:
        self.calls: list[str] = []
        self.released: list[str] = []
        self.cancelled: list[str] = []
        self._started: dict[str, threading.Event] = {}
        self._release: dict[str, threading.Event] = {}
        self._released_all = False

    def started(self, node_id: str) -> threading.Event:
        return self._started.setdefault(node_id, threading.Event())

    def _release_gate(self, node_id: str) -> threading.Event:
        gate = self._release.setdefault(node_id, threading.Event())
        if self._released_all:
            # After the sweep no gate is ever handed out shut, whenever it is created.
            gate.set()
        return gate

    def release(self, *node_ids: str) -> None:
        for node_id in node_ids:
            self._release_gate(node_id).set()

    def release_everything(self) -> None:
        """Open every gate, this one and every later one.

        The scheduler can dispatch a queued computation while the app is already shutting
        down — withdrawing one Run frees a slot in ``concurrency`` for the next ready one —
        and a gate created at that moment would be opened by nobody.
        """

        self._released_all = True
        for gate in self._release.values():
            gate.set()

    async def run(
        self,
        request: ComputationRequest,
    ) -> Mapping[str, ArtifactOutputValue]:
        node_id = request.instance.key.node_id
        self.calls.append(node_id)
        self.started(node_id).set()
        try:
            await asyncio.to_thread(self._release_gate(node_id).wait)
        except asyncio.CancelledError:
            self.cancelled.append(node_id)
            raise
        self.released.append(node_id)
        return {
            "result": ArtifactRef(
                artifact_id=UUID(int=0xD01),
                artifact_type="scalar.integer",
                schema_version=1,
                content_hash=request.fingerprint,
            )
        }


class GatedRunnerFactory:
    def __init__(self, runner: GatedRunner) -> None:
        self.runner = runner

    def for_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        store: object,
    ):
        del workspace_id, project_id, store
        return self.runner.run


def integer_node(node_id: str, *, value: int = 1) -> GraphNode:
    return GraphNode(
        kind="builtin",
        id=node_id,
        operator_id=OPERATOR_ID,
        operator_version=OPERATOR_VERSION,
        config={"value": value},
        position=GraphPoint(x=0.0, y=0.0),
    )


def flow_document(node_ids: Sequence[str] = ("first", "second")) -> GraphDocument:
    """One Graph with an independent node per name: each is its own computation.

    The values differ per node on purpose. Two nodes of one operator with one config
    and no inputs share a fingerprint, and two instances that share a fingerprint are
    one computation, which would make a test about two computations say something
    else entirely.
    """

    return GraphDocument(
        nodes=tuple(
            integer_node(node_id, value=index + 1)
            for index, node_id in enumerate(node_ids)
        ),
    )


@dataclass(frozen=True, slots=True)
class RoomCast:
    """The seeded room cast: two Workspaces the owner belongs to, and its members."""

    workspace: Workspace
    other_workspace: Workspace
    owner: User
    editor: User
    viewer: User
    stranger: User


async def _seed_cast(database_url: str) -> RoomCast:
    async with db(database_url) as database:
        seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
        owner = await seeder.user(email="owner@example.test", display_name="Owner")
        editor = await seeder.user(email="editor@example.test", display_name="Editor")
        viewer = await seeder.user(email="viewer@example.test", display_name="Viewer")
        stranger = await seeder.user(
            email="stranger@example.test", display_name="Stranger"
        )
        workspace = await seeder.workspace(slug="team", name="Team")
        other = await seeder.workspace(slug="other", name="Other")
        for user, role in (
            (owner, WorkspaceRole.OWNER),
            (editor, WorkspaceRole.EDITOR),
            (viewer, WorkspaceRole.VIEWER),
        ):
            await seeder.membership(user=user, workspace=workspace, role=role)
        # The stranger belongs to the other Workspace only, which is where the
        # tenancy tests read a foreign Project from: a member of neither would be a
        # 404 about the Workspace, not about the Project.
        await seeder.membership(user=owner, workspace=other, role=WorkspaceRole.OWNER)
        return RoomCast(
            workspace=workspace,
            other_workspace=other,
            owner=owner,
            editor=editor,
            viewer=viewer,
            stranger=stranger,
        )


async def _open_project(
    database_url: str,
    *,
    settings: Settings,
    actor_id: UUID,
    workspace_id: UUID,
    name: str,
    graphs: Mapping[str, GraphDocument],
) -> UUID:
    """Open a Project and its Graphs through the service layer, over its own handle."""

    async with db(database_url) as database:
        service = CollaborationService(
            lambda: SqlAlchemyUnitOfWork(database.sessions),
            command_hmac_key=settings.keys.resolved_command_hmac_key(),
            command_hmac_key_version=settings.keys.command_hmac_key_version,
        )
        actor = ActorContext(user_id=actor_id, credential_reference="test-seed")
        creation = await service.create_project(
            actor=actor,
            workspace_id=workspace_id,
            name=name,
        )
        if graphs:
            await service.submit_commands(
                actor=actor,
                workspace_id=workspace_id,
                project_id=creation.project.id,
                command_id=uuid4(),
                observed_sequence=creation.head.collaboration_sequence,
                observed_room_epoch=creation.head.room_epoch,
                commands=tuple(
                    AddGraphCommand(
                        graph_id=graph_id,
                        name=f"Graph {graph_id}",
                        document=document,
                    )
                    for graph_id, document in graphs.items()
                ),
            )
        return creation.project.id


@dataclass
class RoomHarness:
    """A live app, its gated Run service, and the way to talk to both."""

    client: TestClient
    switcher: ActorSwitcher
    cast: RoomCast
    runner: GatedRunner
    projects: dict[str, UUID]
    open_sessions: list[WebSocketTestSession] = field(default_factory=list)
    """Every room session this harness handed out and has not seen closed.

    A session still open when the ``TestClient`` is exited is the one thing that makes
    that exit never return: the session's ASGI task is a child of the portal's task group,
    it waits to be cancelled by the session's own ``__exit__``, and the test thread is left
    in ``thread.join()``. The harness therefore tracks what it handed out and closes it.
    """

    @cached_property
    def api(self) -> TestSDK:
        return sdk(self.client)

    @property
    def app(self) -> FastAPI:
        return self.client.app  # type: ignore[no-any-return]

    @property
    def resources(self) -> AppResources:
        return get_resources(self.app)

    @property
    def workspace_id(self) -> UUID:
        return self.cast.workspace.id

    @property
    def project_id(self) -> UUID:
        """The Project of this Workspace that the room tests open."""

        return self.projects["room"]

    @property
    def foreign_workspace_id(self) -> UUID:
        """A Workspace the actor also belongs to, which holds no Project of ours."""

        return self.cast.other_workspace.id

    @property
    def foreign_project_id(self) -> UUID:
        """A Project of that other Workspace, named here to be asked for there."""

        return self.projects["elsewhere"]

    def as_user(self, user: User | UUID) -> None:
        """Act as this member from the next request or handshake."""

        self.switcher.as_user(user if isinstance(user, UUID) else user.id)

    def path(self, suffix: str, *, workspace_id: UUID | None = None) -> str:
        normalized = suffix if suffix.startswith("/") else f"/{suffix}"
        workspace = self.workspace_id if workspace_id is None else workspace_id
        return f"/v1/workspaces/{workspace}{normalized}"

    def connect_room(
        self,
        project_id: UUID,
        *,
        workspace_id: UUID | None = None,
        origin: str = "http://testserver",
    ):
        """The raw WebSocket handshake, for the tests that want the denial itself.

        The returned session is closed by :meth:`close_open_sessions` if the caller never
        exits it, so a forgotten room costs a test its assertion, not the CI job.
        """

        workspace = self.workspace_id if workspace_id is None else workspace_id
        session = self.client.websocket_connect(
            f"/v1/workspaces/{workspace}/projects/{project_id}/room",
            headers={"Origin": origin},
        )
        self.open_sessions.append(session)
        return session

    def close_open_sessions(self) -> None:
        """Close every room session still open, newest first.

        ``WebSocketTestSession.__exit__`` is what cancels the session's task on the app
        loop, so this is the difference between a teardown that finishes and one that waits
        for a task nothing is going to cancel. A session whose handshake was refused never
        started a task and raises on the way out; that is expected and says nothing about
        the rooms this harness is cleaning up.
        """

        while self.open_sessions:
            session = self.open_sessions.pop()
            # ``__exit__`` is what sends the disconnect, cancels the session's task and
            # waits for it; the stack is what ``__exit__`` runs. A session whose handshake
            # was refused never started a task and has no stack, and a session whose room
            # task was cancelled comes back with that cancellation — which is a BaseException
            # and must not escape a cleanup either way.
            with suppress(Exception, asyncio.CancelledError):
                session.exit_stack.close()

    @contextmanager
    def open_room(
        self,
        project_id: UUID,
        *,
        workspace_id: UUID | None = None,
        origin: str = "http://testserver",
    ) -> Iterator["Room"]:
        """The Project room as a participant, with frames that cannot hang a test."""

        with self.connect_room(
            project_id,
            workspace_id=workspace_id,
            origin=origin,
        ) as session:
            self.open_sessions.remove(session)
            room = Room(session)
            try:
                yield room
            finally:
                room.close()

    def issue_token(
        self,
        scopes: Sequence[wire.PersonalAccessTokenScope],
        *,
        label: str = "run-route-scope",
    ) -> wire.PersonalAccessTokenCreatedResponse:
        """Issue a real Workspace PAT for a room participant."""
        response = self.api.workspaces.create_personal_access_token(
            workspace_id=self.workspace_id,
            body=wire.PersonalAccessTokenCreateRequest(
                label=label,
                scopes=list(scopes),
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            ),
        )
        assert response.status_code == 201, response.text
        return response.data

    def bearer(self, token: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}


class Room:
    """One participant's view of the room, with a bounded wait for every frame.

    Frames are read ahead by a helper thread into a queue. That is the whole point:
    ``WebSocketTestSession.receive_json`` blocks forever when the frame it wants never
    comes, and a suite that hangs in CI tells nobody which frame was missing.
    """

    def __init__(self, session: WebSocketTestSession) -> None:
        self.session = session
        self._frames: Queue[_Frame | BaseException] = Queue()
        self._stopped = threading.Event()
        self._pump = threading.Thread(
            target=self._pump_frames, name="room-frames", daemon=True
        )
        self._pump.start()

    def _pump_frames(self) -> None:
        try:
            while not self._stopped.is_set():
                self._frames.put(self.session.receive_json())
        except BaseException as exc:  # noqa: BLE001 - reported to whoever asks next
            self._frames.put(exc)

    def close(self) -> None:
        self._stopped.set()

    def send(self, message: dict[str, Any]) -> None:
        self.session.send_json(message)

    def next(self, *, timeout: float = FRAME_TIMEOUT_SECONDS) -> dict[str, Any]:
        """The next frame, or a failure that names the wait that expired."""

        try:
            frame = self._frames.get(timeout=timeout)
        except Empty as exc:
            raise AssertionError(
                f"no room frame within {timeout} seconds: the room sent nothing more"
            ) from exc
        if isinstance(frame, BaseException):
            raise frame
        return frame

    def expect(
        self, expected_type: str, *, timeout: float = FRAME_TIMEOUT_SECONDS
    ) -> dict[str, Any]:
        """The very next frame, asserting its type.

        A room that sends anything else first is out of order, and an out-of-order
        room is itself the bug, so this never skips ahead to what it wanted.
        """

        message = self.next(timeout=timeout)
        assert message["type"] == expected_type, message
        return message

    def until(
        self,
        message_type: str,
        *,
        limit: int = 40,
        timeout: float = FRAME_TIMEOUT_SECONDS,
    ) -> dict[str, Any]:
        """The next frame of this type, skipping the ones that came first.

        Use :meth:`next` when the order itself is the claim; this one is for a frame
        a room legitimately announces after something else it also sends.
        """

        seen: list[str] = []
        for _ in range(limit):
            message = self.next(timeout=timeout)
            if message["type"] == message_type:
                return message
            seen.append(str(message["type"]))
        raise AssertionError(
            f"did not receive {message_type!r} within {limit} messages; saw: {seen}"
        )


def command_batch(
    head: dict[str, Any],
    commands: Sequence[ProjectCommand],
    *,
    command_id: UUID | None = None,
) -> dict[str, Any]:
    """A ``project.command.submit`` observed against the head a participant holds.

    ``head`` is either a ``room.ready`` message or its ``head`` member, so a test can
    submit its second batch from the sequence the first one was accepted at.
    """

    observed = head["head"] if "head" in head else head
    return {
        "protocol_version": 1,
        "type": "project.command.submit",
        "command_id": str(command_id or uuid4()),
        "room_epoch": observed["room_epoch"],
        "observed_sequence": observed["collaboration_sequence"],
        "commands": [command.model_dump(mode="json") for command in commands],
    }


def accepted_head(accepted: dict[str, Any]) -> dict[str, Any]:
    """The head a participant holds after one accepted batch, for its next batch."""

    return {
        "room_epoch": accepted["room_epoch"],
        "collaboration_sequence": accepted["sequence"],
    }


def install_gated_run_service(
    app: FastAPI,
    *,
    concurrency: int,
) -> GatedRunner:
    """Replace the composed Run service with one whose computations are gated.

    Every other seam stays production: the same database, the same hub, the same
    fingerprint facts, so a Run started over HTTP is announced to the room by the
    same code a deployment runs.
    """

    resources = get_resources(app)
    uow_factory = _sqlalchemy_uow_factory(app)
    runner = GatedRunner()
    registry = resources.workbench.plugin_registry
    resources.runs = RunService(
        documents=RepositoryProjectDocuments(uow_factory=uow_factory),
        uow_factory=uow_factory,
        result_store_factory=lambda workspace_id: PersistentResultStore(
            workspace_id=workspace_id, uow_factory=uow_factory
        ),
        facts=ApplicationFactsFactory(
            registry=registry,
            digests=RegistryImplementationDigests.from_registry(
                registry, uv_lock=UV_LOCK
            ),
            secrets=resources.node_secrets,
        ),
        runners=GatedRunnerFactory(runner),
        events=ProjectRunEvents(
            hub=resources.project_room_hub,
            uow_factory=uow_factory,
        ),
        concurrency=concurrency,
        service_operators=registry.service_operators,
        registry=registry,
    )
    return runner


def _sqlalchemy_uow_factory(app: FastAPI) -> Callable[[], SqlAlchemyUnitOfWork]:
    """The composition root's concrete UoW also carries the Run and room ports."""

    identity_uow_factory = get_identity(app).identity_uow_factory

    def create() -> SqlAlchemyUnitOfWork:
        uow = identity_uow_factory()
        assert isinstance(uow, SqlAlchemyUnitOfWork)
        return uow

    return create


def _actor_or_token(switcher: ActorSwitcher):
    """A ``workspace_actor`` replacement that keeps the Personal Access Token path.

    The browser half stays the switcher override every suite here already uses, so no
    test has to log in. The bearer half stays production: a token is verified by the
    real auth service and carries its own scopes, which is the only way to ask a route
    what it does when the credential is narrower than the role — permission is
    role ∩ PAT scope ∩ capability, and an override of the whole seam would hide the
    middle term.
    """

    async def resolve(request: Request, workspace_id: UUID):
        authorization = request.headers.get("authorization")
        if authorization is None:
            return switcher.actor()
        principal = await get_identity(
            request.app
        ).auth_service.require_workspace_pat_principal(
            request,
            authorization,
        )
        if principal.workspace_id != workspace_id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Workspace not found",
            )
        return principal

    return resolve


@contextmanager
def room_harness(
    tmp_path: Path,
    settings: Settings,
    *,
    heartbeat_seconds: float = 0.0,
    concurrency: int = 4,
    graphs: Mapping[str, GraphDocument] | None = None,
) -> Iterator[RoomHarness]:
    """A booted app with two seeded Projects and a gated Run service.

    One Project lives in the Workspace the tests act in, one in a second Workspace the
    same actor belongs to: the difference between them is the only way to ask a route
    for a Project its Workspace does not own.
    """

    database_url = create_db_url(tmp_path, "room.sqlite3")
    cast = asyncio.run(_seed_cast(database_url))
    documents = {FLOW_GRAPH_ID: flow_document()} if graphs is None else graphs
    project_id = asyncio.run(
        _open_project(
            database_url,
            settings=settings,
            actor_id=cast.owner.id,
            workspace_id=cast.workspace.id,
            name="Room project",
            graphs=documents,
        )
    )
    foreign_project_id = asyncio.run(
        _open_project(
            database_url,
            settings=settings,
            actor_id=cast.owner.id,
            workspace_id=cast.other_workspace.id,
            name="Elsewhere",
            graphs=documents,
        )
    )
    switcher = ActorSwitcher(cast.owner.id)
    with client_with_overrides(
        settings=with_setting_values(
            settings,
            database_url=SecretStr(database_url),
            workspace=tmp_path / "workbench",
            graph_room_heartbeat_seconds=heartbeat_seconds,
        ),
        overrides={
            browser_actor: switcher.actor,
            workspace_actor: _actor_or_token(switcher),
            websocket_browser_actor: switcher.actor,
        },
    ) as client:
        runner = install_gated_run_service(client.app, concurrency=concurrency)  # type: ignore[arg-type]
        harness = RoomHarness(
            client=client,
            switcher=switcher,
            cast=cast,
            runner=runner,
            projects={"room": project_id, "elsewhere": foreign_project_id},
        )
        try:
            yield harness
        finally:
            # Rooms first: an open session is a task the portal waits for forever, and the
            # client below cannot exit until it is gone.
            harness.close_open_sessions()
            # A gate left shut keeps its worker thread waiting, and the portal loop
            # this app runs on cannot stop until its threads have.
            runner.release_everything()


__all__ = [
    "FLOW_GRAPH_ID",
    "MAIN_GRAPH_ID",
    "OPERATOR_ID",
    "Room",
    "RoomCast",
    "RoomHarness",
    "accepted_head",
    "command_batch",
    "flow_document",
    "integer_node",
    "room_harness",
]
