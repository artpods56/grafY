import math
from collections.abc import Callable, Mapping
from uuid import UUID

import httpx
import pytest
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.domain.credentials import CredentialVerificationStatus
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.nodes.context import NodeSecrets
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy, PluginRegistry
from grafy_core.contracts.table import TABLE_DATA, Table, TableValueType
from grafy_plugin_gis.artifacts import GEO_PLACE_CANDIDATES, GEO_POINT
from grafy_plugin_gis.lookup.geonames import (
    USERNAME,
    GeoNamesLookupConfig,
    GeoNamesLookupInput,
    GeoNamesLookupNode,
    bounding_box,
)
from grafy_plugin_gis.place_contracts import GeoPoint
from grafy_plugin_gis.plugin import GIS
from pydantic import SecretStr, ValidationError

WORKSPACE_ID = UUID(int=7)
USER = "example-account"
KRAKOW = GeoPoint(lon=19.9368, lat=50.0614)

type Handler = Callable[[httpx.Request], httpx.Response]


class FakeNodeSecrets:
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
        del workspace_id, project_id, graph_id, node_id, dependencies, actor_user_id
        assert name == "username"
        return SecretStr(USER)


class GeoNamesStub:
    """Answers by endpoint and keeps the requests it saw."""

    def __init__(
        self,
        *,
        named: list[dict[str, object]] | None = None,
        nearby: list[dict[str, object]] | None = None,
    ) -> None:
        self.requests: list[httpx.Request] = []
        self._answers = {
            "/searchJSON": named or [],
            "/findNearbyPlaceNameJSON": nearby or [],
        }

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return httpx.Response(200, json={"geonames": self._answers[request.url.path]})


def place(
    geoname_id: int,
    *,
    name: str = "Kraków",
    lat: float = 50.06,
    lng: float = 19.94,
    population: int = 0,
    **extra: object,
) -> dict[str, object]:
    return {
        "geonameId": geoname_id,
        "name": name,
        "toponymName": name,
        "lat": str(lat),
        "lng": str(lng),
        "population": population,
        **extra,
    }


async def lookup(
    handler: Handler,
    *,
    name: str = "Краков",
    near: GeoPoint | None = None,
    config: GeoNamesLookupConfig | None = None,
) -> Table:
    node = GeoNamesLookupNode(transport_factory=lambda: httpx.MockTransport(handler))
    context = NodeExecutionContext(
        workspace_id=WORKSPACE_ID,
        node_id="lookup",
        secrets=NodeSecrets(
            resolver=FakeNodeSecrets(),  # pyright: ignore[reportArgumentType]
            workspace_id=WORKSPACE_ID,
            node_id="lookup",
            secret_inputs=(USERNAME,),
        ),
    )
    output = await node.run(
        context,
        config or GeoNamesLookupConfig(),
        GeoNamesLookupInput(name=name, near=near),
    )
    return output.candidates


def test_bounding_box_spans_the_radius_around_the_point() -> None:
    box = bounding_box(GeoPoint(lon=10, lat=60), 111.32)

    assert {side: round(value, 6) for side, value in box.items()} == {
        "north": 61,
        "south": 59,
        "east": 12,
        "west": 8,
    }


@pytest.mark.parametrize(
    ("point", "expected"),
    [
        (GeoPoint(lon=0, lat=90), {"north": 90, "east": 180, "west": -180}),
        (GeoPoint(lon=0, lat=-90), {"south": -90, "east": 180, "west": -180}),
        (GeoPoint(lon=179.99, lat=0), {"east": 180}),
        (GeoPoint(lon=-179.99, lat=0), {"west": -180}),
    ],
)
def test_bounding_box_is_clamped_to_valid_coordinates(
    point: GeoPoint, expected: dict[str, float]
) -> None:
    box = bounding_box(point, 300)

    assert {side: box[side] for side in expected} == expected
    assert -90 <= box["south"] <= box["north"] <= 90
    assert -180 <= box["west"] <= box["east"] <= 180


async def test_name_alone_makes_one_search_request() -> None:
    geonames = GeoNamesStub(named=[place(1)])

    result = await lookup(
        geonames,
        name="  Краков  ",
        config=GeoNamesLookupConfig(feature_classes=["P", "A"], countries=["PL", "UA"]),
    )

    [request] = geonames.requests
    assert str(request.url).startswith("https://secure.geonames.org/searchJSON?")
    params = request.url.params
    assert params["name"] == "Краков"
    assert params.get_list("featureClass") == ["P", "A"]
    assert params.get_list("country") == ["PL", "UA"]
    assert params["maxRows"] == "10"
    assert params["fuzzy"] == "1.0"
    assert params["lang"] == "local"
    assert params["isNameRequired"] == "true"
    assert params["style"] == "FULL"
    assert params["username"] == USER
    assert not {"countryBias", "searchlang", "north", "south"} & set(params)
    [row] = result.rows
    assert row["distance_km"] is None
    assert row["matched_by"] == "name"


async def test_optional_settings_and_point_shape_both_requests() -> None:
    geonames = GeoNamesStub()

    await lookup(
        geonames,
        near=KRAKOW,
        config=GeoNamesLookupConfig(
            radius_km=25,
            country_bias="PL",
            search_language="ru",
            label_language="pl",
            max_rows=5,
            fuzzy=0.8,
        ),
    )

    search, nearby = geonames.requests
    assert search.url.params["countryBias"] == "PL"
    assert search.url.params["searchlang"] == "ru"
    assert "country" not in search.url.params
    for side, value in bounding_box(KRAKOW, 25).items():
        assert math.isclose(float(search.url.params[side]), value)
    assert nearby.url.path == "/findNearbyPlaceNameJSON"
    assert dict(nearby.url.params) == {
        "lat": "50.0614",
        "lng": "19.9368",
        "radius": "25.0",
        "maxRows": "5",
        "lang": "pl",
        "style": "FULL",
        "username": USER,
    }


async def test_answers_merge_by_id_and_places_matched_both_ways_come_first() -> None:
    far_name = place(1, name="Far", lat=51.0, lng=19.94)
    close_name = place(2, name="Close", lat=50.07, lng=19.94)
    both = place(3, name="Both", lat=50.2, lng=19.94)
    close_pin = place(4, name="Pin", lat=50.0614, lng=19.9368)
    geonames = GeoNamesStub(
        named=[far_name, close_name, both], nearby=[close_pin, both]
    )

    result = await lookup(geonames, near=KRAKOW)

    assert len(geonames.requests) == 2
    assert [row["label"] for row in result.rows] == ["Both", "Close", "Far", "Pin"]
    assert [row["matched_by"] for row in result.rows] == [
        "both",
        "name",
        "name",
        "near",
    ]
    assert result.rows[-1]["distance_km"] == 0
    # 0.9386 degrees of latitude and a little longitude, on a 6371 km sphere.
    assert result.rows[2]["distance_km"] == 104.37


async def test_larger_places_come_first_without_a_point() -> None:
    geonames = GeoNamesStub(
        named=[place(1, population=10), place(2, population=5_000), place(3)]
    )

    result = await lookup(geonames)

    assert [row["id"] for row in result.rows] == [
        "geonames:2",
        "geonames:1",
        "geonames:3",
    ]


async def test_row_describes_the_place_in_typed_columns() -> None:
    geonames = GeoNamesStub(
        named=[
            place(
                3094802,
                population=755050,
                toponymName="Kraków",
                name="Краков",
                fcl="P",
                fcode="PPLA",
                fcodeName="seat of a first-order administrative division",
                adminName1="Lesser Poland",
                adminName2="",
                countryName="Poland",
                countryCode="PL",
            ),
            {"geonameId": 2, "toponymName": "Toponym", "lat": "50", "lng": "20"},
        ]
    )

    result = await lookup(geonames)

    assert [
        (column.id, column.title, column.value_type) for column in result.columns
    ] == [
        ("id", "ID", TableValueType.TEXT),
        ("label", "Place", TableValueType.TEXT),
        ("lon", "Longitude", TableValueType.NUMBER),
        ("lat", "Latitude", TableValueType.NUMBER),
        ("distance_km", "Distance (km)", TableValueType.NUMBER),
        ("matched_by", "Matched by", TableValueType.TEXT),
        ("detail", "Detail", TableValueType.TEXT),
        ("source", "Source", TableValueType.TEXT),
        ("country_code", "Country", TableValueType.TEXT),
        ("admin1", "Region", TableValueType.TEXT),
        ("feature_class", "Feature class", TableValueType.TEXT),
        ("feature_code", "Feature code", TableValueType.TEXT),
        ("population", "Population", TableValueType.INTEGER),
    ]
    city, bare = result.rows
    assert city == {
        "id": "geonames:3094802",
        "label": "Краков",
        "lon": 19.94,
        "lat": 50.06,
        "distance_km": None,
        "matched_by": "name",
        "detail": (
            "seat of a first-order administrative division, Lesser Poland, Poland, "
            "pop. 755050"
        ),
        "source": "GeoNames",
        "country_code": "PL",
        "admin1": "Lesser Poland",
        "feature_class": "P",
        "feature_code": "PPLA",
        "population": 755050,
    }
    assert bare == {
        "id": "geonames:2",
        "label": "Toponym",
        "lon": 20,
        "lat": 50,
        "distance_km": None,
        "matched_by": "name",
        "detail": None,
        "source": "GeoNames",
        "country_code": None,
        "admin1": None,
        "feature_class": None,
        "feature_code": None,
        "population": None,
    }


async def test_no_match_is_an_empty_table_that_keeps_its_columns() -> None:
    result = await lookup(GeoNamesStub())

    assert result.rows == []
    assert len(result.columns) == 13


@pytest.mark.parametrize(("lat", "lng"), [(91, 20), (50, 181), (math.nan, 20)])
async def test_coordinates_off_the_globe_are_an_unreadable_answer(
    lat: float, lng: float
) -> None:
    geonames = GeoNamesStub(named=[place(1, lat=lat, lng=lng)])

    with pytest.raises(UserFacingNodeError, match="could not be read"):
        await lookup(geonames)


@pytest.mark.parametrize(
    ("value", "message"),
    [
        (10, "rejected the account. Check the username"),
        (18, "daily credit limit reached"),
        (19, "hourly credit limit reached"),
        (20, "weekly credit limit reached"),
        (24, "radius is too large for GeoNames. Lower it"),
        (15, "GeoNames: no result for <username>"),
    ],
)
async def test_status_answers_become_readable_errors(value: int, message: str) -> None:
    body = {"status": {"message": f"no result for {USER}", "value": value}}

    with pytest.raises(UserFacingNodeError, match=message) as raised:
        await lookup(lambda _request: httpx.Response(200, json=body))

    assert USER not in str(raised.value)
    assert raised.value.code == ("key_rejected" if value == 10 else "step_reported")


async def test_status_answer_is_read_from_an_error_status_too() -> None:
    body = {"status": {"message": "user does not exist.", "value": 10}}

    with pytest.raises(UserFacingNodeError, match="rejected the account"):
        await lookup(lambda _request: httpx.Response(401, json=body))


async def test_http_error_is_readable_and_keeps_the_username_out() -> None:
    with pytest.raises(UserFacingNodeError, match="returned HTTP 500") as raised:
        await lookup(lambda _request: httpx.Response(500, text="boom"))

    assert raised.value.code == "provider_unavailable"


@pytest.mark.parametrize(
    ("error", "message"),
    [
        (httpx.ReadTimeout, "did not answer within the time limit"),
        (httpx.ConnectError, "Could not reach GeoNames"),
    ],
)
async def test_transport_failure_is_readable(
    error: type[httpx.TransportError], message: str
) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise error(f"failed for {request.url}", request=request)

    with pytest.raises(UserFacingNodeError, match=message) as raised:
        await lookup(fail)

    assert raised.value.code == "provider_unavailable"
    # The request URL carries the username, so no traceback may repeat it.
    assert raised.value.__cause__ is None
    assert raised.value.__suppress_context__


async def test_unreadable_answer_is_an_error() -> None:
    with pytest.raises(UserFacingNodeError, match="could not be read"):
        await lookup(lambda _request: httpx.Response(200, text="<html></html>"))


async def test_blank_name_is_refused_before_any_request() -> None:
    geonames = GeoNamesStub()

    with pytest.raises(UserFacingNodeError, match="Give a place name to look up."):
        await lookup(geonames, name="   ")

    assert geonames.requests == []


@pytest.mark.parametrize(
    "values",
    [
        '{"countries": ["pl"]}',
        '{"country_bias": "POL"}',
        '{"feature_classes": []}',
        '{"feature_classes": ["P", "P"]}',
        '{"radius_km": 301}',
        '{"max_rows": 0}',
        '{"fuzzy": 1.5}',
    ],
)
def test_config_refuses_values_geonames_cannot_take(values: str) -> None:
    with pytest.raises(ValidationError):
        GeoNamesLookupConfig.model_validate_json(values)


def test_plugin_registers_the_place_types_and_the_lookup_node() -> None:
    registry = PluginRegistry()
    registry.install(GIS)
    registry.freeze()

    specs = {artifact.key: artifact for artifact in GIS.artifact_types}
    assert specs[GEO_POINT.key].bundle.format == "inline-json"
    assert specs[GEO_PLACE_CANDIDATES.key].bundle.format == "inline-json"
    registration = registry.node_registration("gis.geonames.lookup", 1)
    inputs = registration.node_class.input_contract.ports
    assert inputs["name"].accepts == TEXT_VALUE.key
    assert inputs["name"].required
    assert inputs["near"].accepts == GEO_POINT.key
    assert not inputs["near"].required
    assert (
        registration.node_class.output_contract.ports["candidates"].produces
        == TABLE_DATA.key
    )
    assert registration.secret_inputs == (USERNAME,)
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert registration.http_egress is not None
    assert registration.http_egress.fixed_destinations == (
        "https://secure.geonames.org",
    )
    assert registration.required_capabilities == (
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    )


async def verify(handler: Handler) -> tuple[CredentialVerificationStatus, str]:
    assert USERNAME.verifier is not None
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await USERNAME.verifier(SecretStr(USER), {}, client)
    return result.status, result.message


async def test_verifier_accepts_a_working_username() -> None:
    geonames = GeoNamesStub(named=[place(1, name="London")])

    status, _ = await verify(geonames)

    assert status is CredentialVerificationStatus.VALID
    [request] = geonames.requests
    assert dict(request.url.params) == {"q": "London", "maxRows": "1", "username": USER}


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (10, CredentialVerificationStatus.INVALID),
        (19, CredentialVerificationStatus.UNREACHABLE),
    ],
)
async def test_verifier_reports_a_status_answer(
    value: int, expected: CredentialVerificationStatus
) -> None:
    body = {"status": {"message": f"refused {USER}", "value": value}}

    status, message = await verify(lambda _request: httpx.Response(200, json=body))

    assert status is expected
    assert message == "GeoNames: refused <username>"
