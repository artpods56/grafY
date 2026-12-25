"""`gis.geonames.lookup@1` called as a live tool over HTTP (issue #455).

The two halves of the place lookup were built apart — the review pane on the web
side, the operator in `plugins/gis` — and each was tested against a mock of the
other. This is where they meet. A request goes to the real
`POST .../nodes/{node_id}/call` route, through the real Run service, its
fingerprints, its scheduler, the deployment's plugin registry, the node runtime
and the artifact store, and reaches the real GeoNames operator. One seam is
substituted: the transport the operator dials through answers from recorded
bodies, so no request leaves the process and no account name travels further
than the stub.

The assertions read the stored `table.data@1` rows through the table service,
column for column, because that table is what table steps and the web client
read the places from.
"""

from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from typing import cast
from uuid import UUID, uuid5

import httpx
import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.bootstrap.workbench import build_workbench_components
from grafy_api.features.artifacts.dependencies import (
    artifact_authoring_service,
    artifact_content_service,
)
from grafy_api.features.artifacts.router import router as artifacts_router
from grafy_api.features.artifacts.tables.service import ArtifactTableService
from grafy_api.features.artifacts.tool_arguments import ARGUMENT_ARTIFACT_NAMESPACE
from grafy_api.features.runs.contracts import ProjectDocumentSource
from grafy_api.features.runs.dependencies import (
    artifact_authoring_service as run_authoring,
)
from grafy_api.features.runs.dependencies import artifact_content_service as run_content
from grafy_api.features.runs.dependencies import run_service
from grafy_api.features.runs.facts import ApplicationFactsFactory
from grafy_api.features.runs.router import router as runs_router
from grafy_api.features.runs.service import RunService
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_api.shared.project_scope import project_in_workspace
from grafy_client import ApiResponse, GrafyClient, wire
from grafy_core.artifacts import ArtifactRef
from grafy_core.contracts.table import TABLE_DATA, TablePage
from grafy_core.domain.graph_documents import GraphNode
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.runs import Run
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.project import ProjectDocument
from grafy_core.ports.node_secrets import (
    NodeSecretUnavailableError,
    ResolvedNodeSecret,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_plugin_gis.lookup import geonames as geonames_module
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    USER_ID,
    WORKSPACE_ID,
    FakeProjectDocumentSource,
    FakeResultStoreFactory,
    FakeRunEvents,
    FakeUnitOfWorkFactory,
    graph,
)
from grafy_testkit.api.sdk import asgi_client
from grafy_testkit.kernel.builders import make_node, make_origin
from grafy_workbench.implementation_identity import RegistryImplementationDigests
from pydantic import SecretStr

REPO_ROOT = Path(__file__).resolve().parents[6]
UV_LOCK = REPO_ROOT / "uv.lock"

GRAPH_ID = "main"
NODE_ID = "lookup"

#: The account held in the node secret. No error body may repeat it.
ACCOUNT = "review-desk-account"
NAME = "Городище"
#: The pin the review hands over with the name: a village east of Dubno, WGS84.
NEAR = {"lon": 26.55, "lat": 50.62}

SEARCH_PATH = "/searchJSON"
NEARBY_PATH = "/findNearbyPlaceNameJSON"


# --- The GeoNames answers ----------------------------------------------------
#
# Shapes taken from live `searchJSON` and `findNearbyPlaceNameJSON` bodies:
# coordinates as strings, `population` as a number, the `FULL`-style fields the
# node reads. The places and their ids are a fixture, not a claim about Ukraine.


def _place(
    geoname_id: int,
    name: str,
    *,
    lat: str,
    lng: str,
    admin2: str,
    admin1: str = "Rivne Oblast",
    population: int = 0,
    feature_code: str = "PPL",
    feature_name: str = "populated place",
) -> dict[str, object]:
    return {
        "geonameId": geoname_id,
        "name": name,
        "toponymName": name,
        "lat": lat,
        "lng": lng,
        "fcl": "P",
        "fcode": feature_code,
        "fcodeName": feature_name,
        "adminName1": admin1,
        "adminName2": admin2,
        "countryName": "Ukraine",
        "countryCode": "UA",
        "elevation": 220,
        "population": population,
    }


#: The village the pin is on, matched by the name and again at the pin.
_UNDER_PIN = 7_135_523
#: Two more of the ~200 settlements in Ukraine with this name, both inside the
#: search box: one nearer the pin, one near the corner of it.
_NAMED = [
    _place(_UNDER_PIN, NAME, lat="50.60000", lng="26.65000", admin2="Dubno"),
    _place(
        7_064_342,
        NAME,
        lat="50.63667",
        lng="26.56667",
        admin1="Ternopil Oblast",
        admin2="Zboriv",
        population=640,
    ),
    _place(6_994_184, NAME, lat="50.71000", lng="26.60000", admin2="Rivne"),
]
#: What lies at the pin whatever it is called, the search hit included.
_NEARBY = [
    _place(_UNDER_PIN, NAME, lat="50.60000", lng="26.65000", admin2="Dubno"),
    _place(
        8_701_110,
        "Олихів",
        lat="50.62000",
        lng="26.55000",
        admin2="Dubno",
        population=1_048,
    ),
    _place(
        7_051_216,
        "Милування",
        lat="50.65000",
        lng="26.51000",
        admin2="Dubno",
        population=512,
    ),
]


class GeoNamesStub:
    """Answers as GeoNames does, and keeps every request the node made.

    ``status`` replaces both answers with the refusal body GeoNames returns with
    HTTP 200 when the account is rejected or its credits are spent.
    """

    def __init__(
        self,
        *,
        named: Sequence[dict[str, object]] = _NAMED,
        nearby: Sequence[dict[str, object]] = _NEARBY,
    ) -> None:
        self.named = list(named)
        self.nearby = list(nearby)
        self.status: dict[str, object] | None = None
        self.requests: list[httpx.Request] = []

    @property
    def paths(self) -> list[str]:
        return [request.url.path for request in self.requests]

    def params(self, path: str) -> httpx.QueryParams:
        for request in self.requests:
            if request.url.path == path:
                return request.url.params
        raise AssertionError(f"{path} was never dialed, only {self.paths}")

    def answer(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.status is not None:
            return httpx.Response(200, json={"status": self.status})
        geonames = self.named if request.url.path == SEARCH_PATH else self.nearby
        return httpx.Response(200, json={"geonames": geonames})


class StubNodeSecrets:
    """The node-secret seam: one GeoNames username, or none when told to withhold."""

    def __init__(self, username: str | None = ACCOUNT) -> None:
        self.username = username
        self.lookups: list[tuple[str | None, str]] = []

    def without_username(self) -> None:
        self.username = None

    async def resolve_secret(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> SecretStr:
        del workspace_id, project_id, graph_id, dependencies, actor_user_id
        self.lookups.append((node_id, name))
        if self.username is None:
            raise NodeSecretUnavailableError(
                "Required node secret 'username' has never been set for this node"
            )
        return SecretStr(self.username)

    async def resolve_secret_with_config(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
        actor_user_id: UUID | None = None,
    ) -> ResolvedNodeSecret:
        value = await self.resolve_secret(
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            name=name,
            dependencies=dependencies,
            actor_user_id=actor_user_id,
        )
        return ResolvedNodeSecret(value=value)

    async def cache_revision(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID | None,
        graph_id: str | None,
        node_id: str | None,
        name: str,
        dependencies: Mapping[str, JsonValue],
    ) -> str:
        del workspace_id, project_id, graph_id, node_id, name, dependencies
        return "username-set" if self.username is not None else "username-unset"


class Identity:
    """Membership for the capability check that follows a PAT scope check."""

    def __init__(self, role: WorkspaceRole = WorkspaceRole.EDITOR) -> None:
        self.role = role

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        access = WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=self.role,
            ),
        )
        access.require(capability)
        return access


# --- The catalog, once per module -------------------------------------------

# The deployment's own registry, and the real implementation digests read from
# the families' sources and `uv.lock`: a tool call is cached under a fingerprint
# built from these, so a fake catalog would prove nothing about the cache.
_REGISTRY = build_application_registry()
_DIGESTS = RegistryImplementationDigests.from_registry(_REGISTRY, uv_lock=UV_LOCK)


def lookup_node(node_id: str = NODE_ID) -> GraphNode:
    """The node the review pane offers for a place lookup, with its own settings."""
    return make_node(
        node_id,
        operator_id="gis.geonames.lookup",
        operator_version=1,
        config={"radius_km": 10, "feature_classes": ["P"]},
    )


def lookup_project(fed_by: ArtifactRef | None) -> ProjectDocument:
    """``main`` with one GeoNames node, optionally fed a name for a Run.

    ``fed_by`` is what a Run reads. A tool call never uses it: its arguments
    arrive on a temporary copy of this instance.
    """
    origins = (
        ()
        if fed_by is None
        else (
            make_origin(
                f"o-{NODE_ID}",
                NODE_ID,
                to_port="name",
                value=fed_by,
            ),
        )
    )
    return ProjectDocument(graphs=(graph(GRAPH_ID, [lookup_node()], origins=origins),))


# --- The route, wired to the real workbench ----------------------------------


@dataclass
class ToolCallRoute:
    """The `/call` route over the real Run service and the real node runtime."""

    client: GrafyClient
    app: FastAPI
    service: RunService
    store: InMemoryResultStore
    events: FakeRunEvents
    units: FakeUnitOfWorkFactory
    documents: FakeProjectDocumentSource
    geonames: GeoNamesStub
    secrets: StubNodeSecrets
    unit_of_work: InMemoryUnitOfWork
    tables: ArtifactTableService

    @property
    def run_rows(self) -> list[Run]:
        """Every Run row the service wrote. A tool call writes none."""
        return self.units.runs.rows

    def feed_the_graph(self, name: ArtifactRef) -> None:
        """Move the head document so the Graph's own node reads ``name``."""
        self.documents.edit(lookup_project(fed_by=name))

    async def author(
        self, artifact_type: str, payload: dict[str, object]
    ) -> ArtifactRef:
        """Author one ephemeral artifact over HTTP, as the review pane does."""
        response = await self.client.endpoints.artifacts.create_artifact(
            workspace_id=WORKSPACE_ID,
            body=wire.CreateArtifactRequest.model_validate(
                {
                    "artifact_type": artifact_type,
                    "schema_version": 1,
                    "payload": payload,
                }
            ),
        )
        assert response.status_code == 201, response.text
        body = response.data
        return ArtifactRef(
            artifact_id=body.artifact_id,
            artifact_type=body.artifact_type,
            schema_version=body.schema_version,
            content_hash=body.content_hash,
        )

    @property
    def url(self) -> str:
        return (
            f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"
            f"/graphs/{GRAPH_ID}/nodes/{NODE_ID}/call"
        )

    async def run_once(self) -> Run:
        """Run the Graph to its end and return the Run row that recorded it."""
        run = await self.service.start(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            targets=(),
            started_by_user_id=USER_ID,
        )
        event = await self.events.until("run_finished", run_id=run.id)
        assert event.run is not None
        return event.run

    def candidates_ref(
        self,
        response: ApiResponse[wire.CallNodeToolResponse],
        *,
        port: str = "candidates",
    ) -> ArtifactRef:
        """The artifact one successful call published on ``port``."""
        assert response.status_code == 200, response.text
        value = response.data.outputs[port]
        assert isinstance(value, wire.ArtifactRef)
        return ArtifactRef(
            artifact_id=value.artifact_id,
            artifact_type=value.artifact_type,
            schema_version=value.schema_version,
            content_hash=value.content_hash,
        )

    async def payload_of(self, ref: ArtifactRef) -> dict[str, object]:
        """The stored JSON of one artifact, as the artifact routes serve it."""
        async with self.unit_of_work as uow:
            artifact = await uow.artifacts.get(WORKSPACE_ID, ref.artifact_id)
        assert artifact is not None, f"artifact {ref.artifact_id} was never stored"
        payload = artifact.inline_payload
        assert isinstance(payload, dict)
        return payload

    async def table_of(self, ref: ArtifactRef) -> TablePage:
        """Every row of one stored table, read as the table routes read it."""
        assert ref.key() == TABLE_DATA.key
        artifact = await self.tables.get(WORKSPACE_ID, ref.artifact_id)
        assert artifact is not None, f"artifact {ref.artifact_id} was never stored"
        page = await self.tables.load_table_page(artifact, offset=0, limit=100)
        assert page.total_rows == len(page.rows)
        return page

    async def table_artifacts(self) -> list[str]:
        """Every `table.data@1` this Workspace holds."""
        async with self.unit_of_work as uow:
            rows = await uow.artifacts.list_by_type(WORKSPACE_ID, TABLE_DATA.key)
        return [str(row.id) for row in rows]


@pytest.fixture
async def route(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[ToolCallRoute]:
    geonames = GeoNamesStub()
    # The one substituted seam: what the operator dials is a stub, so the URL it
    # builds is answered locally and the account name leaves no trace anywhere.
    monkeypatch.setattr(
        geonames_module,
        "PinnedPublicAddressTransport",
        lambda: httpx.MockTransport(geonames.answer),
    )
    secrets = StubNodeSecrets()
    uow = InMemoryUnitOfWork()
    components = build_workbench_components(
        plugin_registry=_REGISTRY,
        workspace=tmp_path,
        unit_of_work=uow,
        storage=LocalFileObjectStore(tmp_path / "objects"),
        node_secrets=secrets,
    )
    documents = FakeProjectDocumentSource(lookup_project(fed_by=None))
    run_units = FakeUnitOfWorkFactory()
    store_factory = FakeResultStoreFactory()
    # One result store per Workspace, as production has one per set of rows.
    store = store_factory(WORKSPACE_ID)
    events = FakeRunEvents()
    service = RunService(
        documents=cast(ProjectDocumentSource, documents),
        uow_factory=run_units,
        result_store_factory=store_factory,
        facts=ApplicationFactsFactory(
            registry=_REGISTRY, digests=_DIGESTS, secrets=secrets
        ),
        runners=components.runner_factory,
        events=events,
        concurrency=4,
        service_operators=_REGISTRY.service_operators,
        registry=_REGISTRY,
    )

    app = FastAPI()
    app.include_router(runs_router, prefix="/v1")
    app.include_router(artifacts_router, prefix="/v1")
    app.dependency_overrides[run_service] = lambda: service
    app.dependency_overrides[project_in_workspace] = lambda: SimpleNamespace(
        workspace_id=WORKSPACE_ID, id=PROJECT_ID
    )
    app.dependency_overrides[identity_service] = lambda: Identity()
    app.dependency_overrides[workspace_actor] = lambda: ActorContext(user_id=USER_ID)
    app.dependency_overrides[artifact_content_service] = (
        lambda: components.artifact_content
    )
    app.dependency_overrides[artifact_authoring_service] = (
        lambda: components.artifact_authoring
    )
    app.dependency_overrides[run_content] = lambda: components.artifact_content
    app.dependency_overrides[run_authoring] = lambda: components.artifact_authoring
    register_http_error_handlers(app)

    async with asgi_client(app) as client:
        route = ToolCallRoute(
            client=client,
            app=app,
            service=service,
            store=store,
            events=events,
            units=run_units,
            documents=documents,
            geonames=geonames,
            secrets=secrets,
            unit_of_work=uow,
            tables=components.artifact_tables,
        )
        try:
            yield route
        finally:
            await service.close()


def _detail(response: httpx.Response) -> dict[str, object]:
    body = cast(object, response.json())
    assert isinstance(body, dict)
    payload = cast(dict[str, object], body)
    result = dict(payload)
    if "rejection_code" in payload:
        result["code"] = payload["rejection_code"]
    if isinstance(payload.get("detail"), str):
        result["message"] = payload["detail"]
    return result


def _row(
    geoname_id: int,
    label: str,
    *,
    lon: float,
    lat: float,
    distance_km: float | None,
    matched_by: str,
    detail: str,
    admin1: str,
    population: int,
) -> dict[str, object]:
    """One stored row, in the order the table declares its columns."""
    return {
        "id": f"geonames:{geoname_id}",
        "label": label,
        "lon": lon,
        "lat": lat,
        "distance_km": distance_km,
        "matched_by": matched_by,
        "detail": detail,
        "source": "GeoNames",
        "country_code": "UA",
        "admin1": admin1,
        "feature_class": "P",
        "feature_code": "PPL",
        "population": population,
    }


#: The column ids and types a lookup stores, whatever it found.
_COLUMNS = [
    ("id", "text"),
    ("label", "text"),
    ("lon", "number"),
    ("lat", "number"),
    ("distance_km", "number"),
    ("matched_by", "text"),
    ("detail", "text"),
    ("source", "text"),
    ("country_code", "text"),
    ("admin1", "text"),
    ("feature_class", "text"),
    ("feature_code", "text"),
    ("population", "integer"),
]

#: The rows a name-plus-pin lookup stores, column for column.
#:
#: Order is the contract: the village both matched by name and found at the pin
#: comes first although two others are nearer, then the name matches by distance,
#: then the places that only the pin found.
ANSWER_AT_THE_PIN: list[dict[str, object]] = [
    _row(
        _UNDER_PIN,
        NAME,
        lon=26.65,
        lat=50.60,
        distance_km=7.4,
        matched_by="both",
        detail="populated place, Dubno, Rivne Oblast, Ukraine",
        admin1="Rivne Oblast",
        population=0,
    ),
    _row(
        7_064_342,
        NAME,
        lon=26.56667,
        lat=50.63667,
        distance_km=2.2,
        matched_by="name",
        detail="populated place, Zboriv, Ternopil Oblast, Ukraine, pop. 640",
        admin1="Ternopil Oblast",
        population=640,
    ),
    _row(
        6_994_184,
        NAME,
        lon=26.60,
        lat=50.71,
        distance_km=10.61,
        matched_by="name",
        detail="populated place, Rivne, Rivne Oblast, Ukraine",
        admin1="Rivne Oblast",
        population=0,
    ),
    _row(
        8_701_110,
        "Олихів",
        lon=26.55,
        lat=50.62,
        distance_km=0.0,
        matched_by="near",
        detail="populated place, Dubno, Rivne Oblast, Ukraine, pop. 1048",
        admin1="Rivne Oblast",
        population=1_048,
    ),
    _row(
        7_051_216,
        "Милування",
        lon=26.51,
        lat=50.65,
        distance_km=4.37,
        matched_by="near",
        detail="populated place, Dubno, Rivne Oblast, Ukraine, pop. 512",
        admin1="Rivne Oblast",
        population=512,
    ),
]

#: The name search's own parameters, apart from the box it is sent in.
_SEARCH_PARAMS = {
    "name": NAME,
    "maxRows": "10",
    "featureClass": "P",
    "fuzzy": "1.0",
    "lang": "local",
    "isNameRequired": "true",
    "style": "FULL",
    "username": ACCOUNT,
}
_BOX = frozenset({"north", "south", "east", "west"})


async def test_a_lookup_by_name_and_pin_answers_with_places_to_pin(
    route: ToolCallRoute,
) -> None:
    """The review's own call: a name, a pin, and candidates the map can read."""

    # The record's title arrives padded with the whitespace the cell carried.
    name = await route.author("scalar.text", {"value": f"  {NAME}  "})
    near = await route.author("geo.point", dict(NEAR))

    response = await route.client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        node_id=NODE_ID,
        body=wire.CallNodeToolRequest.model_validate(
            {
                "arguments": [
                    {"to_port": "name", "value": name.model_dump(mode="json")},
                    {"to_port": "near", "value": near.model_dump(mode="json")},
                ],
                "call_path": [],
                "config_overrides": {},
            }
        ),
    )

    table = await route.table_of(route.candidates_ref(response))
    assert [(column.id, column.value_type) for column in table.columns] == _COLUMNS
    assert table.rows == ANSWER_AT_THE_PIN
    assert route.geonames.paths == [SEARCH_PATH, NEARBY_PATH]
    # Dialed where the node declares its egress, and nowhere else.
    origin = httpx.URL(geonames_module.GEONAMES_ORIGIN)
    assert {
        (request.url.scheme, request.url.host) for request in route.geonames.requests
    } == {(origin.scheme, origin.host)}

    search = route.geonames.params(SEARCH_PATH)
    assert {key: value for key, value in search.items() if key not in _BOX} == (
        _SEARCH_PARAMS
    )
    # `searchJSON` takes a box where a radius would be wanted: 10 km each way, so
    # narrower in degrees of longitude than of latitude this far north.
    assert round(float(search["north"]) - NEAR["lat"], 2) == 0.09
    assert round(NEAR["lat"] - float(search["south"]), 2) == 0.09
    assert round(float(search["east"]) - NEAR["lon"], 2) == 0.14
    assert round(NEAR["lon"] - float(search["west"]), 2) == 0.14
    assert dict(route.geonames.params(NEARBY_PATH)) == {
        "lat": "50.62",
        "lng": "26.55",
        "radius": "10.0",
        "maxRows": "10",
        "lang": "local",
        "style": "FULL",
        "username": ACCOUNT,
    }


async def test_a_second_identical_call_never_dials_geonames_again(
    route: ToolCallRoute,
) -> None:
    """`EXACT` caching, and the graph left alone by a call.

    The Graph's own Run is done first so the node has a live pointer of its own:
    a tool call is a temporary copy, and the review that reopens a record must
    find its stored answer without either redialling GeoNames or replacing what
    the node last computed for the graph.
    """

    run_name = await route.author("scalar.text", {"value": "Олихів"})
    route.feed_the_graph(run_name)
    run = await route.run_once()
    pointer = await route.store.get_pointer(
        InstanceKey(
            project_id=str(PROJECT_ID), graph_id=GRAPH_ID, call_path=(), node_id=NODE_ID
        )
    )
    assert pointer is not None

    name = await route.author("scalar.text", {"value": NAME})
    near = await route.author("geo.point", dict(NEAR))
    first = await route.client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        node_id=NODE_ID,
        body=wire.CallNodeToolRequest.model_validate(
            {
                "arguments": [
                    {"to_port": "name", "value": name.model_dump(mode="json")},
                    {"to_port": "near", "value": near.model_dump(mode="json")},
                ],
                "call_path": [],
                "config_overrides": {},
            }
        ),
    )
    dialed = len(route.geonames.requests)
    second = await route.client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        node_id=NODE_ID,
        body=wire.CallNodeToolRequest.model_validate(
            {
                "arguments": [
                    {"to_port": "name", "value": name.model_dump(mode="json")},
                    {"to_port": "near", "value": near.model_dump(mode="json")},
                ],
                "call_path": [],
                "config_overrides": {},
            }
        ),
    )

    assert second.status_code == 200, second.text
    assert second.data.fingerprint == first.data.fingerprint
    assert route.candidates_ref(second) == route.candidates_ref(first)
    assert len(route.geonames.requests) == dialed

    # The silence above is about this name and this pin: other arguments are
    # other work, and the same node dials GeoNames for them at once.
    another = await route.author("scalar.text", {"value": "Милування"})
    third = await route.client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        node_id=NODE_ID,
        body=wire.CallNodeToolRequest.model_validate(
            {
                "arguments": [
                    {"to_port": "name", "value": another.model_dump(mode="json")},
                    {"to_port": "near", "value": near.model_dump(mode="json")},
                ],
                "call_path": [],
                "config_overrides": {},
            }
        ),
    )
    assert third.data.fingerprint != first.data.fingerprint
    assert route.candidates_ref(third) != route.candidates_ref(first)
    assert len(route.geonames.requests) == dialed + 2

    # A call is not a Run, and it does not replace what the node last computed.
    assert [row.id for row in route.run_rows] == [run.id]

    current_pointer = await route.store.get_pointer(
        InstanceKey(
            project_id=str(PROJECT_ID), graph_id=GRAPH_ID, call_path=(), node_id=NODE_ID
        )
    )

    assert current_pointer == pointer
    assert first.data.fingerprint != pointer.last_result_fingerprint


async def test_a_name_without_a_pin_dials_the_search_once(
    route: ToolCallRoute,
) -> None:
    """A record with no pin is still worth a lookup, and has no distance to show."""

    name = await route.author("scalar.text", {"value": NAME})

    response = await route.client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        node_id=NODE_ID,
        body=wire.CallNodeToolRequest.model_validate(
            {
                "arguments": [
                    {"to_port": "name", "value": name.model_dump(mode="json")}
                ],
                "call_path": [],
                "config_overrides": {},
            }
        ),
    )

    table = await route.table_of(route.candidates_ref(response))
    assert route.geonames.paths == [SEARCH_PATH]
    assert "north" not in route.geonames.params(SEARCH_PATH)
    assert [row["distance_km"] for row in table.rows] == [None] * 3
    assert [row["matched_by"] for row in table.rows] == ["name"] * 3
    # Nothing to rank by but size: the 640-person village leads two hamlets.
    assert [row["id"] for row in table.rows] == [
        "geonames:7064342",
        f"geonames:{_UNDER_PIN}",
        "geonames:6994184",
    ]


async def test_a_call_without_the_username_fails_without_inventing_places(
    route: ToolCallRoute,
) -> None:
    """A node that cannot dial is a failure, not a lookup that found nothing."""

    name = await route.author("scalar.text", {"value": NAME})
    near = await route.author("geo.point", dict(NEAR))
    route.secrets.without_username()

    response = await route.client.raw.post(
        route.url,
        json={
            "arguments": [
                {"to_port": "name", "value": name.model_dump(mode="json")},
                {"to_port": "near", "value": near.model_dump(mode="json")},
            ],
            "call_path": [],
            "config_overrides": {},
        },
    )

    assert response.status_code == 422
    assert "candidates" not in response.json()
    detail = _detail(response)
    assert detail["code"] == "tool_call_failed"
    assert "GeoNames username" in str(detail["message"])
    assert ("lookup", "username") in route.secrets.lookups
    assert route.geonames.paths == []

    stored_tables = await route.table_artifacts()

    assert stored_tables == []


@pytest.mark.parametrize(
    ("value", "period"),
    [(18, "daily"), (19, "hourly"), (20, "weekly")],
)
async def test_a_spent_credit_limit_fails_rather_than_answering_no_places(
    route: ToolCallRoute, value: int, period: str
) -> None:
    """A spent credit limit must not read as a name that matches nowhere.

    GeoNames reports it as HTTP 200 with a `status` body. Read as an answer, that
    is zero candidates, and the review would tell the reader the place does not
    exist. The account named in the GeoNames message stays out of the tool's.
    """

    name = await route.author("scalar.text", {"value": NAME})
    near = await route.author("geo.point", dict(NEAR))
    route.geonames.status = {
        "message": f"hourly credit limit exceeded for {ACCOUNT}",
        "value": value,
    }

    response = await route.client.raw.post(
        route.url,
        json={
            "arguments": [
                {"to_port": "name", "value": name.model_dump(mode="json")},
                {"to_port": "near", "value": near.model_dump(mode="json")},
            ],
            "call_path": [],
            "config_overrides": {},
        },
    )

    assert response.status_code == 422
    detail = _detail(response)
    assert detail["code"] == "tool_call_failed"
    assert f"{period} credit limit reached" in str(detail["message"])
    # The refusal repeats the account name; the tool's answer may not.
    assert ACCOUNT not in response.text
    assert route.geonames.paths == [SEARCH_PATH]

    stored_tables = await route.table_artifacts()

    assert stored_tables == []


def _inline(
    port: str, artifact_type: str, payload: Mapping[str, object]
) -> dict[str, object]:
    return {
        "to_port": port,
        "inline": {"artifact_type": artifact_type, "payload": payload},
    }


def _lookup_template(*, with_note: bool = False) -> ProjectDocument:
    """The lookup step as a Graph of its own, and ``caller`` placing it.

    ``with_note`` adds a step that nothing connects to the lookup, so the Graph
    exposes a second output, ``text``, that needs no input at all.
    """
    nodes = [lookup_node()]
    if with_note:
        nodes.append(make_node("note", operator_id="text.input", config={"text": NAME}))
    return ProjectDocument(
        graphs=(
            graph(GRAPH_ID, nodes),
            graph("caller", [make_node("placed", kind="call", operator_id=GRAPH_ID)]),
        )
    )


_GRAPH_URL = (
    f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/graphs/{GRAPH_ID}/call"
)


def _restrict_to_calls(route: ToolCallRoute) -> None:
    route.app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ActorContext(user_id=USER_ID),
        workspace_id=WORKSPACE_ID,
        capabilities=frozenset(
            {WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.START_RUN}
        ),
        token_id=UUID(int=42),
    )


async def test_inline_revisit_reuses_the_first_lookup_without_edit_access(
    route: ToolCallRoute,
) -> None:
    _restrict_to_calls(route)
    denied = await route.client.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts",
        json={
            "artifact_type": "scalar.text",
            "schema_version": 1,
            "payload": {"value": NAME},
        },
    )
    assert denied.status_code == 403
    responses: list[ApiResponse[wire.CallNodeToolResponse]] = []
    for name in (NAME, "Олихів", NAME):
        responses.append(
            await route.client.endpoints.runs.call_node_tool(
                workspace_id=WORKSPACE_ID,
                project_id=PROJECT_ID,
                graph_id=GRAPH_ID,
                node_id=NODE_ID,
                body=wire.CallNodeToolRequest.model_validate(
                    {"arguments": [_inline("name", "scalar.text", {"value": name})]}
                ),
            )
        )
    first, other, again = responses
    assert route.candidates_ref(first) == route.candidates_ref(again)
    assert first.data.fingerprint == again.data.fingerprint
    assert route.candidates_ref(first) != route.candidates_ref(other)
    assert [request.url.params["name"] for request in route.geonames.requests] == [
        NAME,
        "Олихів",
    ]

    pointer = await route.store.get_pointer(
        InstanceKey(
            project_id=str(PROJECT_ID), graph_id=GRAPH_ID, call_path=(), node_id=NODE_ID
        )
    )

    assert pointer is None


@pytest.mark.parametrize(
    ("graph_id", "node_id"), [(GRAPH_ID, None), ("caller", "placed")]
)
async def test_graph_lookup_accepts_an_omitted_or_supplied_pin(
    route: ToolCallRoute, graph_id: str, node_id: str | None
) -> None:
    _restrict_to_calls(route)
    route.documents.edit(_lookup_template())
    name = _inline("name", "scalar.text", {"value": NAME})
    pin = _inline("near", "geo.point", dict(NEAR))
    reordered = _inline("near", "geo.point", {"lat": NEAR["lat"], "lon": NEAR["lon"]})
    responses: list[ApiResponse[wire.CallNodeToolResponse]] = []

    for arguments in ([name], [name, pin], [name, reordered]):
        if node_id is None:
            response = await route.client.endpoints.runs.call_graph_tool(
                workspace_id=WORKSPACE_ID,
                project_id=PROJECT_ID,
                graph_id=graph_id,
                body=wire.CallGraphToolRequest.model_validate({"arguments": arguments}),
            )
        else:
            response = await route.client.endpoints.runs.call_node_tool(
                workspace_id=WORKSPACE_ID,
                project_id=PROJECT_ID,
                graph_id=graph_id,
                node_id=node_id,
                body=wire.CallNodeToolRequest.model_validate({"arguments": arguments}),
            )
        responses.append(response)
    without, pinned, again = responses
    unpinned = await route.table_of(route.candidates_ref(without))
    ranked = await route.table_of(route.candidates_ref(pinned))

    assert [row["distance_km"] for row in unpinned.rows] == [None] * 3
    assert without.data.output_fingerprints == {"candidates": without.data.fingerprint}
    assert ranked.rows == ANSWER_AT_THE_PIN
    assert without.data.fingerprint != pinned.data.fingerprint
    assert again.response.json() == pinned.response.json()
    assert route.geonames.paths == [SEARCH_PATH, SEARCH_PATH, NEARBY_PATH]
    assert route.run_rows == []
    path = () if node_id is None else (node_id,)
    pointer = await route.store.get_pointer(
        InstanceKey(str(PROJECT_ID), GRAPH_ID, path, NODE_ID)
    )

    assert pointer is None


async def test_multi_output_fingerprint_is_shared_across_calls_and_output_order(
    route: ToolCallRoute,
) -> None:
    project = _lookup_template(with_note=True)
    route.documents.edit(project)
    body = {"arguments": [_inline("name", "scalar.text", {"value": NAME})]}
    first = await route.client.endpoints.runs.call_graph_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        body=wire.CallGraphToolRequest.model_validate(body),
    )
    assert first.status_code == 200, first.text
    result = first.data
    fingerprints = result.output_fingerprints
    assert fingerprints is not None
    assert set(fingerprints) == set(result.outputs) == {"candidates", "text"}
    assert result.fingerprint not in fingerprints.values()
    for fingerprint in fingerprints.values():
        stored_result = await route.store.get_result(fingerprint)

        assert stored_result is not None
    original = project.get_graph(GRAPH_ID).document
    reordered = original.model_copy(update={"nodes": tuple(reversed(original.nodes))})
    route.documents.edit(project.replace_graph_document(GRAPH_ID, reordered))
    placed = await route.client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="caller",
        node_id="placed",
        body=wire.CallNodeToolRequest.model_validate(body),
    )
    assert placed.response.json() == first.response.json()
    assert route.geonames.paths == [SEARCH_PATH]
    pinned = await route.client.endpoints.runs.call_graph_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        body=wire.CallGraphToolRequest.model_validate(
            {
                "arguments": [
                    _inline("name", "scalar.text", {"value": NAME}),
                    _inline("near", "geo.point", dict(NEAR)),
                ]
            }
        ),
    )
    pinned_fingerprints = pinned.data.output_fingerprints
    assert pinned_fingerprints is not None
    assert pinned_fingerprints["text"] == fingerprints["text"]
    assert pinned.data.fingerprint != result.fingerprint


@pytest.mark.parametrize("node_id", [None, "placed"], ids=["direct", "placed"])
@pytest.mark.parametrize(
    "arguments",
    [[], [_inline("name", "scalar.text", {"value": NAME})]],
    ids=["lookup-unfed", "lookup-fed"],
)
async def test_only_the_steps_behind_requested_outputs_run(
    route: ToolCallRoute, node_id: str | None, arguments: list[dict[str, object]]
) -> None:
    """A required input of a step no requested output needs does not block."""
    route.documents.edit(_lookup_template(with_note=True))
    body = {"arguments": arguments, "outputs": ["text"]}

    if node_id is None:
        response = await route.client.endpoints.runs.call_graph_tool(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            graph_id=GRAPH_ID,
            body=wire.CallGraphToolRequest.model_validate(body),
        )
    else:
        response = await route.client.endpoints.runs.call_node_tool(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            graph_id="caller",
            node_id=node_id,
            body=wire.CallNodeToolRequest.model_validate(body),
        )

    assert response.status_code == 200, response.text
    assert set(response.data.outputs) == {"text"}
    assert response.data.output_fingerprints == {"text": response.data.fingerprint}
    assert route.geonames.paths == []


@pytest.mark.parametrize(
    ("body", "code", "field"),
    [
        ({}, "missing_input", "name"),
        (
            {"arguments": [_inline("place", "scalar.text", {"value": NAME})]},
            "unknown_target",
            None,
        ),
        (
            {
                "arguments": [_inline("name", "scalar.text", {"value": NAME})],
                "outputs": ["matches"],
            },
            "unknown_target",
            None,
        ),
    ],
    ids=["missing-input", "unknown-argument", "unknown-output"],
)
async def test_graph_call_rejects_a_missing_or_unknown_name(
    route: ToolCallRoute,
    body: dict[str, object],
    code: str,
    field: str | None,
) -> None:
    response = await route.client.raw.post(_GRAPH_URL, json=body)

    assert response.status_code == 422
    assert _detail(response)["code"] == code
    assert _detail(response).get("field") == field
    assert route.geonames.paths == []
    assert route.secrets.lookups == []


@pytest.mark.parametrize(
    "nodes",
    [[], [make_node("scorer", operator_id="eval.scorer.text_exact")]],
    ids=["no-output", "service-output-only"],
)
async def test_graph_call_with_no_artifact_output_has_nothing_to_compute(
    route: ToolCallRoute, nodes: list[GraphNode]
) -> None:
    route.documents.edit(ProjectDocument(graphs=(graph(GRAPH_ID, nodes),)))

    response = await route.client.raw.post(_GRAPH_URL, json={})

    assert response.status_code == 422
    assert _detail(response)["code"] == "nothing_to_compute"


@pytest.mark.parametrize(
    ("arguments", "code"),
    [
        ([_inline("scorer", "scalar.text", {"value": NAME})], "invalid_argument"),
        ([_inline("predicted", "scalar.text", {"value": NAME})], "missing_engine"),
    ],
    ids=["artifact-on-engine-socket", "engine-unfed"],
)
async def test_graph_call_keeps_engine_sockets_for_engines(
    route: ToolCallRoute, arguments: list[dict[str, object]], code: str
) -> None:
    route.documents.edit(
        ProjectDocument(
            graphs=(graph(GRAPH_ID, [make_node("score", operator_id="eval.text")]),)
        )
    )

    response = await route.client.raw.post(_GRAPH_URL, json={"arguments": arguments})

    assert response.status_code == 422
    assert _detail(response)["code"] == code
    assert _detail(response)["field"] == "scorer"


def _merge_project() -> ProjectDocument:
    """One step that produces two tables from one computation."""
    merge = make_node(
        "merge", operator_id="table.merge_by_key", config={"key_column": "key"}
    )
    return ProjectDocument(graphs=(graph(GRAPH_ID, [merge]),))


@pytest.mark.parametrize(
    ("outputs", "returned"),
    [([], {"table", "issues"}), (["issues"], {"issues"})],
)
async def test_a_node_call_returns_the_outputs_asked_for(
    route: ToolCallRoute, outputs: list[str], returned: set[str]
) -> None:
    route.documents.edit(_merge_project())
    fragments = await route.author(
        "table.data",
        {
            "columns": [{"id": "key", "title": "Key", "value_type": "text"}],
            "rows": [{"key": "a"}, {"key": "a"}],
        },
    )

    response = await route.client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        node_id="merge",
        body=wire.CallNodeToolRequest.model_validate(
            {
                "arguments": [
                    {"to_port": "table", "value": fragments.model_dump(mode="json")}
                ],
                "outputs": outputs,
            }
        ),
    )

    assert response.status_code == 200, response.text
    assert set(response.data.outputs) == returned


async def test_a_node_call_refuses_an_output_the_node_does_not_have(
    route: ToolCallRoute,
) -> None:
    name = _inline("name", "scalar.text", {"value": NAME})

    response = await route.client.raw.post(
        route.url, json={"arguments": [name], "outputs": ["places"]}
    )

    assert response.status_code == 404
    assert _detail(response)["code"] == "unknown_target"
    assert route.geonames.paths == []


@pytest.mark.parametrize(
    "argument",
    [
        {"to_port": "name"},
        {
            **_inline("name", "scalar.text", {"value": NAME}),
            "value": {
                "artifact_id": str(UUID(int=56)),
                "artifact_type": "scalar.text",
                "schema_version": 1,
            },
        },
        _inline("name", "scalar.text", {"value": 123}),
        _inline("near", "geo.point", {"lon": 182, "lat": 0}),
        _inline("name", "unknown.type", {}),
        _inline("name", "file.tiff", {}),
        _inline("name", "scalar.text", {"value": "a" * 1_048_576}),
    ],
)
async def test_invalid_tool_arguments_are_rejected(
    route: ToolCallRoute, argument: dict[str, object]
) -> None:
    response = await route.client.raw.post(route.url, json={"arguments": [argument]})
    assert response.status_code == 422, response.text
    assert route.geonames.paths == []
    assert route.secrets.lookups == []


async def test_inline_json_data_reaches_a_graph_output_with_its_content_identity(
    route: ToolCallRoute,
) -> None:
    collect = make_node(
        "collect",
        operator_id="sequence.collect",
        bindings=(("T", "json.data", 1),),
    )
    route.documents.edit(ProjectDocument(graphs=(graph(GRAPH_ID, [collect]),)))
    payload = {"z": [1, False], "a": NAME}

    response = await route.client.endpoints.runs.call_graph_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        body=wire.CallGraphToolRequest.model_validate(
            {"arguments": [_inline("items", "json.data", payload)]}
        ),
    )

    assert response.status_code == 200, response.text
    collected = response.data.outputs["items"]
    assert isinstance(collected, wire.ArtifactRefSequence)
    (ref,) = collected.item_refs
    digest = sha256(('{"a":"' + NAME + '","z":[1,false]}').encode()).hexdigest()
    assert ref.content_hash == digest
    assert ref.artifact_id == uuid5(
        ARGUMENT_ARTIFACT_NAMESPACE, f"{WORKSPACE_ID}:json.data@1:{digest}"
    )
    stored_payload = await route.payload_of(
        ArtifactRef(
            artifact_id=ref.artifact_id,
            artifact_type=ref.artifact_type,
            schema_version=ref.schema_version,
        )
    )
    assert stored_payload == payload


async def test_list_arguments_become_items_in_request_order(
    route: ToolCallRoute,
) -> None:
    collect = make_node(
        "collect",
        operator_id="sequence.collect",
        bindings=(("T", "scalar.text", 1),),
    )
    route.documents.edit(ProjectDocument(graphs=(graph(GRAPH_ID, [collect]),)))

    response = await route.client.endpoints.runs.call_graph_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        body=wire.CallGraphToolRequest.model_validate(
            {
                "arguments": [
                    _inline("items", "scalar.text", {"value": "second"}),
                    _inline("items", "scalar.text", {"value": "first"}),
                ]
            }
        ),
    )

    assert response.status_code == 200, response.text
    collected = response.data.outputs["items"]
    assert isinstance(collected, wire.ArtifactRefSequence)
    values = [
        await route.payload_of(
            ArtifactRef(
                artifact_id=item.artifact_id,
                artifact_type=item.artifact_type,
                schema_version=item.schema_version,
            )
        )
        for item in collected.item_refs
    ]
    assert values == [{"value": "second"}, {"value": "first"}]


@pytest.mark.parametrize(
    "only", [WorkspaceCapability.START_RUN, WorkspaceCapability.VIEW_PROJECT]
)
async def test_direct_call_requires_both_scopes_before_materialization(
    route: ToolCallRoute,
    only: WorkspaceCapability,
) -> None:
    route.documents.edit(_lookup_template())
    route.app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ActorContext(user_id=USER_ID),
        workspace_id=WORKSPACE_ID,
        capabilities=frozenset({only}),
        token_id=UUID(int=42),
    )
    response = await route.client.raw.post(
        _GRAPH_URL,
        json={"arguments": [_inline("name", "scalar.text", {"value": NAME})]},
    )
    assert response.status_code == 403
    assert route.geonames.paths == []
    assert route.documents.reads == 0
