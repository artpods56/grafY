"""Looks a place name up in the GeoNames web services.

GeoNames takes the account name as a query parameter, so every request URL
carries the credential. No error raised here keeps the HTTP client's exception
or an unredacted GeoNames message, because both can repeat it.
"""

from collections.abc import Callable, Mapping
from math import asin, cos, inf, radians, sin, sqrt
from typing import Annotated, Final, Literal, final, override

import httpx
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    CredentialVerificationStatus,
)
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.domain.run_failures import (
    provider_status_failure,
    provider_unreachable_failure,
)
from grafy_core.providers.egress import (
    EgressRejectedError,
    PinnedPublicAddressTransport,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import (
    NodeCachePolicy,
    NodeHttpEgressContract,
    NodeSecretInput,
    PluginRuntimeContext,
)
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from pydantic import (
    BaseModel,
    Field,
    SecretStr,
    StrictStr,
    StringConstraints,
    ValidationError,
    field_validator,
)

import grafy_plugin_gis.nodes as _gis_nodes
import grafy_workbench.text.nodes as _text_nodes
from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.place_contracts import GeoPoint, PlaceMatch

_ = (_gis_nodes.__name__, _text_nodes.__name__)  # notes classes before these ports

GEONAMES_ORIGIN: Final = "https://secure.geonames.org"
_SEARCH_URL: Final = f"{GEONAMES_ORIGIN}/searchJSON"
_NEARBY_URL: Final = f"{GEONAMES_ORIGIN}/findNearbyPlaceNameJSON"
_SERVICE: Final = "GeoNames"
_KM_PER_DEGREE: Final = 111.32
_EARTH_RADIUS_KM: Final = 6371.0088
_MAX_MESSAGE_CHARACTERS: Final = 300
_ACCOUNT_REJECTED: Final = 10
_CREDIT_LIMITS: Final[Mapping[int, str]] = {18: "daily", 19: "hourly", 20: "weekly"}
_RADIUS_TOO_LARGE: Final = 24


def _column(column_id: str, title: str, value_type: TableValueType) -> TableColumn:
    return TableColumn(id=column_id, title=title, value_type=value_type)


_PLACE_COLUMNS: Final = (
    TableColumn(
        id="id", title="ID", value_type=TableValueType.TEXT, identity_hint="natural_key"
    ),
    _column("label", "Place", TableValueType.TEXT),
    _column("lon", "Longitude", TableValueType.NUMBER),
    _column("lat", "Latitude", TableValueType.NUMBER),
    _column("distance_km", "Distance (km)", TableValueType.NUMBER),
    _column("matched_by", "Matched by", TableValueType.TEXT),
    _column("detail", "Detail", TableValueType.TEXT),
    _column("source", "Source", TableValueType.TEXT),
    _column("country_code", "Country", TableValueType.TEXT),
    _column("admin1", "Region", TableValueType.TEXT),
    _column("feature_class", "Feature class", TableValueType.TEXT),
    _column("feature_code", "Feature code", TableValueType.TEXT),
    _column("population", "Population", TableValueType.INTEGER),
)

type TransportFactory = Callable[[], httpx.AsyncBaseTransport]
type FeatureClass = Literal["A", "H", "L", "P", "R", "S", "T", "U", "V"]
type CountryCode = Annotated[str, StringConstraints(pattern=r"^[A-Z]{2}$")]


class _Status(BaseModel):
    message: str = ""
    value: int | None = None


class _Place(BaseModel):
    geoname_id: int = Field(alias="geonameId")
    name: str = ""
    toponym_name: str = Field(default="", alias="toponymName")
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)
    lng: float = Field(ge=-180, le=180, allow_inf_nan=False)
    feature_class: str = Field(default="", alias="fcl")
    feature_code: str = Field(default="", alias="fcode")
    feature_name: str = Field(default="", alias="fcodeName")
    admin1: str = Field(default="", alias="adminName1")
    admin2: str = Field(default="", alias="adminName2")
    country_name: str = Field(default="", alias="countryName")
    country_code: str = Field(default="", alias="countryCode")
    population: int | None = None


class _Answer(BaseModel):
    """A GeoNames body: places, or a ``status`` object that says why not."""

    status: _Status | None = None
    geonames: list[_Place] | None = None


def _read_answer(response: httpx.Response) -> _Answer | None:
    try:
        return _Answer.model_validate_json(response.content)
    except ValidationError:
        return None


def _status_message(status: _Status, username: str) -> str:
    message = status.message.replace(username, "<username>")
    printable = " ".join(message.split())[:_MAX_MESSAGE_CHARACTERS]
    return f"{_SERVICE}: {printable or 'the request was refused'}"


def _status_failure(
    status: _Status, *, username: str, http_status: int
) -> UserFacingNodeError:
    if status.value == _ACCOUNT_REJECTED:
        return UserFacingNodeError(
            "GeoNames rejected the account. Check the username and that web "
            "services are enabled for it.",
            code="key_rejected",
            detail={
                "provider": _SERVICE,
                "status": http_status,
                "secret_name": USERNAME.name,
            },
        )
    period = _CREDIT_LIMITS.get(status.value) if status.value is not None else None
    if period is not None:
        return UserFacingNodeError(
            f"GeoNames {period} credit limit reached for this account. Try again later."
        )
    if status.value == _RADIUS_TOO_LARGE:
        return UserFacingNodeError("The radius is too large for GeoNames. Lower it.")
    return UserFacingNodeError(_status_message(status, username))


async def _places(
    client: httpx.AsyncClient,
    url: str,
    params: httpx.QueryParams,
    *,
    username: str,
) -> list[_Place]:
    # `from None` throughout: httpx puts the request URL in its exceptions.
    try:
        response = await client.get(url, params=params)
    except EgressRejectedError:
        raise UserFacingNodeError(
            "GeoNames may not be dialed by this deployment"
        ) from None
    except httpx.TimeoutException:
        code, detail = provider_unreachable_failure(_SERVICE)
        raise UserFacingNodeError(
            "GeoNames did not answer within the time limit",
            code=code,
            detail=detail,
        ) from None
    except httpx.HTTPError:
        code, detail = provider_unreachable_failure(_SERVICE)
        raise UserFacingNodeError(
            "Could not reach GeoNames", code=code, detail=detail
        ) from None

    answer = _read_answer(response)
    if answer is not None and answer.status is not None:
        raise _status_failure(
            answer.status, username=username, http_status=response.status_code
        )
    if response.status_code != 200:
        code, detail = provider_status_failure(
            response.status_code, provider=_SERVICE, secret_name="username"
        )
        raise UserFacingNodeError(
            f"GeoNames returned HTTP {response.status_code}",
            code=code,
            detail=detail,
        )
    if answer is None or answer.geonames is None:
        raise UserFacingNodeError("GeoNames returned an answer that could not be read")
    return answer.geonames


def bounding_box(point: GeoPoint, radius_km: float) -> dict[str, float]:
    """The box around ``point`` that GeoNames search takes in place of a radius.

    The box is clamped to valid coordinates, so it stops at the antimeridian
    instead of wrapping.
    """

    lat_delta = radius_km / _KM_PER_DEGREE
    lon_delta = radius_km / (_KM_PER_DEGREE * cos(radians(point.lat)))
    return {
        "north": min(90.0, point.lat + lat_delta),
        "south": max(-90.0, point.lat - lat_delta),
        "east": min(180.0, point.lon + lon_delta),
        "west": max(-180.0, point.lon - lon_delta),
    }


def _distance_km(start: GeoPoint, lon: float, lat: float) -> float:
    lat_start, lat_end = radians(start.lat), radians(lat)
    haversine = (
        sin((lat_end - lat_start) / 2) ** 2
        + cos(lat_start) * cos(lat_end) * sin(radians(lon - start.lon) / 2) ** 2
    )
    return 2 * _EARTH_RADIUS_KM * asin(min(1.0, sqrt(haversine)))


def _detail(place: _Place) -> str | None:
    parts = [place.feature_name, place.admin2, place.admin1, place.country_name]
    if place.population is not None and place.population > 0:
        parts.append(f"pop. {place.population}")
    return ", ".join(part for part in parts if part) or None


def _row(
    place: _Place, matched_by: list[PlaceMatch], distance_km: float | None
) -> dict[str, TableValue]:
    """One value for every column in ``_PLACE_COLUMNS``."""

    return {
        "id": f"geonames:{place.geoname_id}",
        "label": place.name or place.toponym_name or str(place.geoname_id),
        "lon": place.lng,
        "lat": place.lat,
        "distance_km": distance_km,
        "matched_by": "both" if len(matched_by) == 2 else matched_by[0],
        "detail": _detail(place),
        "source": _SERVICE,
        "country_code": place.country_code or None,
        "admin1": place.admin1 or None,
        "feature_class": place.feature_class or None,
        "feature_code": place.feature_code or None,
        "population": place.population,
    }


def _ranked_rows(
    named: list[_Place], nearby: list[_Place], near: GeoPoint | None
) -> list[dict[str, TableValue]]:
    """One row per place: both matches first, then by name, then by pin."""

    places: dict[int, _Place] = {}
    matches: dict[int, list[PlaceMatch]] = {}
    answers: tuple[tuple[PlaceMatch, list[_Place]], ...] = (
        ("name", named),
        ("near", nearby),
    )
    for match, answer in answers:
        for place in answer:
            places.setdefault(place.geoname_id, place)
            matched_by = matches.setdefault(place.geoname_id, [])
            if match not in matched_by:
                matched_by.append(match)

    ranked: list[tuple[tuple[int, float, int], dict[str, TableValue]]] = []
    for geoname_id, place in places.items():
        matched_by = matches[geoname_id]
        if len(matched_by) == 2:
            group = 0
        elif matched_by == ["name"]:
            group = 1
        else:
            group = 2
        distance_km = None
        if near is not None:
            distance_km = round(_distance_km(near, place.lng, place.lat), 2)
        distance = inf if distance_km is None else distance_km
        order = (group, distance, -(place.population or 0))
        ranked.append((order, _row(place, matched_by, distance_km)))
    ranked.sort(key=lambda entry: entry[0])
    return [row for _, row in ranked]


async def _verify_username(
    key: SecretStr, _config: Mapping[str, JsonValue], client: httpx.AsyncClient
) -> CredentialVerificationResult:
    username = key.get_secret_value()
    unreachable = CredentialVerificationResult(
        CredentialVerificationStatus.UNREACHABLE,
        "Could not reach GeoNames to verify the username.",
    )
    try:
        response = await client.get(
            _SEARCH_URL,
            params={"q": "London", "maxRows": 1, "username": username},
            follow_redirects=False,
        )
    except EgressRejectedError:
        return CredentialVerificationResult(
            CredentialVerificationStatus.EGRESS_BLOCKED,
            "Endpoint is blocked by deployment egress policy.",
        )
    except httpx.HTTPError:
        return unreachable

    answer = _read_answer(response)
    if answer is not None and answer.status is not None:
        # Only a rejected account says the username is wrong. A spent credit
        # limit or a GeoNames fault leaves that unanswered.
        status = CredentialVerificationStatus.UNREACHABLE
        if answer.status.value == _ACCOUNT_REJECTED:
            status = CredentialVerificationStatus.INVALID
        return CredentialVerificationResult(
            status, _status_message(answer.status, username)
        )
    if response.status_code != 200 or answer is None or answer.geonames is None:
        return unreachable
    return CredentialVerificationResult(
        CredentialVerificationStatus.VALID, "Verified GeoNames username."
    )


#: The credential this node reads with `context.secrets.require(USERNAME.name)`.
USERNAME = NodeSecretInput(
    name="username",
    title="GeoNames username",
    description=(
        "Account name for the GeoNames web services. The account is free, and web "
        "services must be enabled in its settings."
    ),
    provider_kind="geonames",
    verifier=_verify_username,
)


class GeoNamesLookupConfig(NodeConfig):
    radius_km: float = Field(
        title="Radius (km)",
        default=10,
        gt=0,
        le=300,
        description="How far around the point to look. Used only with a point.",
    )
    feature_classes: list[FeatureClass] = Field(
        title="Feature classes",
        default_factory=lambda: ["P"],
        min_length=1,
        description=(
            "Kinds of place the name search returns: A countries and regions, "
            "H water, L areas, P settlements, R roads, S buildings and sites, "
            "T mountains, U undersea, V forests."
        ),
    )
    countries: list[CountryCode] = Field(
        title="Countries",
        default_factory=list,
        max_length=20,
        description="Search only these two-letter country codes, such as PL.",
        json_schema_extra=field_ui(advanced=True),
    )
    country_bias: CountryCode | None = Field(
        title="Preferred country",
        default=None,
        description="List matches from this two-letter country code first.",
        json_schema_extra=field_ui(advanced=True),
    )
    fuzzy: float = Field(
        title="Name exactness",
        default=1.0,
        ge=0,
        le=1,
        description=(
            "1 matches the name exactly; lower values tolerate misspellings, "
            "0.8 is a good start for OCR text."
        ),
    )
    max_rows: int = Field(
        title="Results per request",
        default=10,
        ge=1,
        le=100,
        description="Most places each GeoNames request returns.",
    )
    label_language: str = Field(
        title="Label language",
        default="local",
        min_length=1,
        description="Language of the place labels: an ISO-639 code or local.",
    )
    search_language: str | None = Field(
        title="Search language",
        default=None,
        min_length=1,
        description="Search only names in this ISO-639 language.",
        json_schema_extra=field_ui(advanced=True),
    )
    timeout_seconds: float = Field(
        title="Time limit (s)",
        default=15,
        gt=0,
        le=60,
        description="Maximum time for one GeoNames request in seconds.",
        json_schema_extra=field_ui(advanced=True),
    )

    @field_validator("feature_classes")
    @classmethod
    def validate_unique_classes(cls, value: list[FeatureClass]) -> list[FeatureClass]:
        if len(set(value)) != len(value):
            raise ValueError("feature_classes values must be unique")
        return value


class GeoNamesLookupInput(NodeInput):
    name: Annotated[StrictStr, Field(description="Place name to look up.")]
    near: Annotated[
        GeoPoint | None,
        Field(description="Point the place should be close to."),
    ] = None


class GeoNamesLookupOutput(NodeOutput):
    candidates: Annotated[
        Table,
        Field(description="Places GeoNames matched by the name or near the point."),
    ]


def _search_params(
    name: str,
    config: GeoNamesLookupConfig,
    near: GeoPoint | None,
    username: str,
) -> httpx.QueryParams:
    params: dict[str, str | int | float | list[str]] = {
        "name": name,
        "maxRows": config.max_rows,
        "featureClass": list[str](config.feature_classes),
        "country": config.countries,
        "fuzzy": config.fuzzy,
        "lang": config.label_language,
        "isNameRequired": "true",
        "style": "FULL",
        "username": username,
    }
    if config.country_bias is not None:
        params["countryBias"] = config.country_bias
    if config.search_language is not None:
        params["searchlang"] = config.search_language
    if near is not None:
        params.update(bounding_box(near, config.radius_km))
    return httpx.QueryParams(params)


def _nearby_params(
    config: GeoNamesLookupConfig, near: GeoPoint, username: str
) -> httpx.QueryParams:
    return httpx.QueryParams(
        {
            "lat": near.lat,
            "lng": near.lon,
            "radius": config.radius_km,
            "maxRows": config.max_rows,
            "lang": config.label_language,
            "style": "FULL",
            "username": username,
        }
    )


def build_geonames_lookup_node(context: PluginRuntimeContext) -> "GeoNamesLookupNode":
    del context
    return GeoNamesLookupNode(transport_factory=PinnedPublicAddressTransport)


@GIS.node(
    operator_id="gis.geonames.lookup",
    version=1,
    title="Look up place in GeoNames",
    factory=build_geonames_lookup_node,
    required_capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
    secret_inputs=(USERNAME,),
    http_egress=NodeHttpEgressContract(fixed_destinations=(GEONAMES_ORIGIN,)),
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class GeoNamesLookupNode(
    Node[GeoNamesLookupConfig, GeoNamesLookupInput, GeoNamesLookupOutput]
):
    """Asks GeoNames which places match a name, near a point."""

    def __init__(self, *, transport_factory: TransportFactory) -> None:
        self._transport_factory = transport_factory

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: GeoNamesLookupConfig,
        inputs: GeoNamesLookupInput,
        /,
    ) -> GeoNamesLookupOutput:
        name = inputs.name.strip()
        if not name:
            raise UserFacingNodeError("Give a place name to look up.")
        secret = await context.secrets.require(USERNAME.name)
        username = secret.get_secret_value()

        async with httpx.AsyncClient(
            transport=self._transport_factory(),
            timeout=config.timeout_seconds,
            follow_redirects=False,
            trust_env=False,
        ) as client:
            named = await _places(
                client,
                _SEARCH_URL,
                _search_params(name, config, inputs.near, username),
                username=username,
            )
            nearby: list[_Place] = []
            if inputs.near is not None:
                nearby = await _places(
                    client,
                    _NEARBY_URL,
                    _nearby_params(config, inputs.near, username),
                    username=username,
                )

        return GeoNamesLookupOutput(
            candidates=Table(
                columns=list(_PLACE_COLUMNS),
                rows=_ranked_rows(named, nearby, inputs.near),
            )
        )
