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

The assertions read the stored `geo.place_candidates@1` payload field for field,
because that JSON is the contract the web client reads its map pins from.
"""

from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace
from typing import cast
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI

from grafy_api.http_errors import register_http_error_handlers
from grafy_api.runs.facts import ApplicationFactsFactory
from grafy_api.runs.persistence import ProjectDocumentSource
from grafy_api.runs.service import RunService
from grafy_api.services.composition import build_workbench_components
from grafy_api.services.families import build_application_registry
from grafy_api.v1.routes.artifacts.dependencies import (
    artifact_authoring_service,
    artifact_content_service,
)
from grafy_api.v1.routes.artifacts.views import router as artifacts_router
from grafy_api.v1.routes.auth.dependencies import identity_service, workspace_actor
from grafy_api.v1.routes.runs.dependencies import project_in_workspace, run_service
from grafy_api.v1.routes.runs.views import router as runs_router
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.graph_documents import GraphNode
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.runs import Run
from grafy_core.kernel.implementation_identity import RegistryImplementationDigests
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.project import ProjectDocument
from grafy_core.ports.node_secrets import (
    NodeSecretUnavailableError,
    ResolvedNodeSecret,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_plugin_gis import geonames as geonames_module
from grafy_plugin_gis.artifacts import GEO_PLACE_CANDIDATES
from grafy_storage import LocalFileObjectStore
from pydantic import SecretStr

from tests.unit.kernel.builders import make_node, make_origin
from tests.unit.runs.fakes import (
    PROJECT_ID,
    USER_ID,
    WORKSPACE_ID,
    FakeProjectDocumentSource,
    FakeResultStoreFactory,
    FakeRunEvents,
    FakeUnitOfWorkFactory,
    document,
    graph,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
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
    return document(graph(GRAPH_ID, [lookup_node()], origins=origins))


def _key(node_id: str = NODE_ID) -> InstanceKey:
    return InstanceKey(
        project_id=str(PROJECT_ID),
        graph_id=GRAPH_ID,
        call_path=(),
        node_id=node_id,
    )


# --- The route, wired to the real workbench ----------------------------------


@dataclass
class ToolCallRoute:
    """The `/call` route over the real Run service and the real node runtime."""

    client: httpx.AsyncClient
    service: RunService
    store: InMemoryResultStore
    events: FakeRunEvents
    units: FakeUnitOfWorkFactory
    documents: FakeProjectDocumentSource
    geonames: GeoNamesStub
    secrets: StubNodeSecrets
    unit_of_work: InMemoryUnitOfWork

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
        response = await self.client.post(
            f"/v1/workspaces/{WORKSPACE_ID}/artifacts",
            json={
                "artifact_type": artifact_type,
                "schema_version": 1,
                "payload": payload,
            },
        )
        assert response.status_code == 201, response.text
        body = response.json()
        return ArtifactRef(
            artifact_id=UUID(body["artifact_id"]),
            artifact_type=body["artifact_type"],
            schema_version=body["schema_version"],
            content_hash=body["content_hash"],
        )

    async def call(
        self,
        *,
        name: ArtifactRef | None = None,
        near: ArtifactRef | None = None,
        config_overrides: dict[str, object] | None = None,
    ) -> httpx.Response:
        """`POST .../nodes/lookup/call` with the arguments the review sends."""
        arguments: list[dict[str, object]] = []
        if name is not None:
            arguments.append({"to_port": "name", "value": name.model_dump(mode="json")})
        if near is not None:
            arguments.append({"to_port": "near", "value": near.model_dump(mode="json")})
        return await self.client.post(
            self.url,
            json={
                "arguments": arguments,
                "call_path": [],
                "config_overrides": {}
                if config_overrides is None
                else config_overrides,
            },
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
        self, response: httpx.Response, *, port: str = "candidates"
    ) -> ArtifactRef:
        """The artifact one successful call published on ``port``."""
        assert response.status_code == 200, response.text
        outputs = cast(dict[str, object], response.json()["outputs"])
        value = cast(dict[str, object], outputs[port])
        return ArtifactRef(
            artifact_id=UUID(str(value["artifact_id"])),
            artifact_type=str(value["artifact_type"]),
            schema_version=int(str(value["schema_version"])),
            content_hash=str(value["content_hash"]),
        )

    async def payload_of(self, ref: ArtifactRef) -> dict[str, object]:
        """The stored JSON of one artifact, as the artifact routes serve it."""
        async with self.unit_of_work as uow:
            artifact = await uow.artifacts.get(WORKSPACE_ID, ref.artifact_id)
        assert artifact is not None, f"artifact {ref.artifact_id} was never stored"
        payload = artifact.inline_payload
        assert isinstance(payload, dict)
        return payload

    async def candidates_artifacts(self) -> list[str]:
        """Every `geo.place_candidates@1` this Workspace holds."""
        async with self.unit_of_work as uow:
            rows = await uow.artifacts.list_by_type(
                WORKSPACE_ID, GEO_PLACE_CANDIDATES.key
            )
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
    register_http_error_handlers(app)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        route = ToolCallRoute(
            client=client,
            service=service,
            store=store,
            events=events,
            units=run_units,
            documents=documents,
            geonames=geonames,
            secrets=secrets,
            unit_of_work=uow,
        )
        try:
            yield route
        finally:
            await service.close()


def _detail(response: httpx.Response) -> dict[str, object]:
    body = cast(object, response.json())
    assert isinstance(body, dict)
    detail = cast(object, body["detail"])
    assert isinstance(detail, dict)
    return cast(dict[str, object], detail)


def _candidate(
    geoname_id: int,
    label: str,
    *,
    lon: float,
    lat: float,
    distance_km: float | None,
    matched_by: list[str],
    detail: str,
    admin1: str,
    admin2: str,
    population: int,
) -> dict[str, object]:
    """One candidate as the stored JSON says it, in the order the type declares."""
    return {
        "id": f"geonames:{geoname_id}",
        "label": label,
        "lon": lon,
        "lat": lat,
        "distance_km": distance_km,
        "matched_by": matched_by,
        "detail": detail,
        "attributes": {
            "geoname_id": geoname_id,
            "toponym_name": label,
            "alternate_names": None,
            "feature_class": "P",
            "feature_code": "PPL",
            "country_code": "UA",
            "admin1": admin1,
            "admin2": admin2,
            "population": population,
        },
    }


#: The whole payload a name-plus-pin lookup stores, field for field.
#:
#: Order is the contract: the village both matched by name and found at the pin
#: comes first although two others are nearer, then the name matches by distance,
#: then the places that only the pin found. A body of `geo.place_candidates@1`
#: from any geocoder has to read the same way.
ANSWER_AT_THE_PIN: dict[str, object] = {
    "source": "GeoNames",
    "query": NAME,
    "near": dict(NEAR),
    "candidates": [
        _candidate(
            _UNDER_PIN,
            NAME,
            lon=26.65,
            lat=50.60,
            distance_km=7.4,
            matched_by=["name", "near"],
            detail="populated place, Dubno, Rivne Oblast, Ukraine",
            admin1="Rivne Oblast",
            admin2="Dubno",
            population=0,
        ),
        _candidate(
            7_064_342,
            NAME,
            lon=26.56667,
            lat=50.63667,
            distance_km=2.2,
            matched_by=["name"],
            detail="populated place, Zboriv, Ternopil Oblast, Ukraine, pop. 640",
            admin1="Ternopil Oblast",
            admin2="Zboriv",
            population=640,
        ),
        _candidate(
            6_994_184,
            NAME,
            lon=26.60,
            lat=50.71,
            distance_km=10.61,
            matched_by=["name"],
            detail="populated place, Rivne, Rivne Oblast, Ukraine",
            admin1="Rivne Oblast",
            admin2="Rivne",
            population=0,
        ),
        _candidate(
            8_701_110,
            "Олихів",
            lon=26.55,
            lat=50.62,
            distance_km=0.0,
            matched_by=["near"],
            detail="populated place, Dubno, Rivne Oblast, Ukraine, pop. 1048",
            admin1="Rivne Oblast",
            admin2="Dubno",
            population=1_048,
        ),
        _candidate(
            7_051_216,
            "Милування",
            lon=26.51,
            lat=50.65,
            distance_km=4.37,
            matched_by=["near"],
            detail="populated place, Dubno, Rivne Oblast, Ukraine, pop. 512",
            admin1="Rivne Oblast",
            admin2="Dubno",
            population=512,
        ),
    ],
}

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

    response = await route.call(name=name, near=near)

    ref = route.candidates_ref(response)
    assert ref.key() == GEO_PLACE_CANDIDATES.key
    assert await route.payload_of(ref) == ANSWER_AT_THE_PIN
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
    pointer = await route.store.get_pointer(_key())
    assert pointer is not None

    name = await route.author("scalar.text", {"value": NAME})
    near = await route.author("geo.point", dict(NEAR))
    first = await route.call(name=name, near=near)
    dialed = len(route.geonames.requests)
    second = await route.call(name=name, near=near)

    assert second.status_code == 200, second.text
    assert second.json()["fingerprint"] == first.json()["fingerprint"]
    assert route.candidates_ref(second) == route.candidates_ref(first)
    assert len(route.geonames.requests) == dialed

    # The silence above is about this name and this pin: other arguments are
    # other work, and the same node dials GeoNames for them at once.
    another = await route.author("scalar.text", {"value": "Милування"})
    third = await route.call(name=another, near=near)
    assert third.json()["fingerprint"] != first.json()["fingerprint"]
    assert route.candidates_ref(third) != route.candidates_ref(first)
    assert len(route.geonames.requests) == dialed + 2

    # A call is not a Run, and it does not replace what the node last computed.
    assert [row.id for row in route.run_rows] == [run.id]
    assert await route.store.get_pointer(_key()) == pointer
    assert first.json()["fingerprint"] != pointer.last_result_fingerprint


async def test_a_name_without_a_pin_dials_the_search_once(
    route: ToolCallRoute,
) -> None:
    """A record with no pin is still worth a lookup, and has no distance to show."""

    name = await route.author("scalar.text", {"value": NAME})

    response = await route.call(name=name)

    ref = route.candidates_ref(response)
    assert route.geonames.paths == [SEARCH_PATH]
    assert "north" not in route.geonames.params(SEARCH_PATH)
    payload = await route.payload_of(ref)
    assert payload["near"] is None
    assert payload["query"] == NAME
    candidates = cast(list[dict[str, object]], payload["candidates"])
    assert [candidate["distance_km"] for candidate in candidates] == [None] * 3
    assert [candidate["matched_by"] for candidate in candidates] == [["name"]] * 3
    # Nothing to rank by but size: the 640-person village leads two hamlets.
    assert [candidate["id"] for candidate in candidates] == [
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

    response = await route.call(name=name, near=near)

    assert response.status_code == 422
    assert "candidates" not in response.json()
    detail = _detail(response)
    assert detail["code"] == "tool_call_failed"
    assert "GeoNames username" in str(detail["message"])
    assert ("lookup", "username") in route.secrets.lookups
    assert route.geonames.paths == []
    assert await route.candidates_artifacts() == []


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

    response = await route.call(name=name, near=near)

    assert response.status_code == 422
    detail = _detail(response)
    assert detail["code"] == "tool_call_failed"
    assert f"{period} credit limit reached" in str(detail["message"])
    # The refusal repeats the account name; the tool's answer may not.
    assert ACCOUNT not in response.text
    assert route.geonames.paths == [SEARCH_PATH]
    assert await route.candidates_artifacts() == []
