"""Looks a place name up in the IH PAN index to the SGKP.

The Słownik geograficzny Królestwa Polskiego is a nineteenth-century gazetteer, and
the Institute of Archaeology and Ethnology of the Polish Academy of Sciences
publishes an index to it behind one public search page. That page is a form which
answers with the matches as HTML rather than as data, so this module reads that
markup, keeps the fields a historian reads from it, and hands them on as a table.

No credential belongs to the request, so nothing here has to keep one out of an
error: the search is plain HTTPS to the one origin the egress contract names.
"""

import html
import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Annotated, Final, Literal, final, override

import httpx
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.domain.run_failures import provider_unreachable_failure
from grafy_core.providers.egress import (
    EgressRejectedError,
    PinnedPublicAddressTransport,
)
from grafy_core.nodes import Node, NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import (
    NodeCachePolicy,
    NodeHttpEgressContract,
    PluginRuntimeContext,
)
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)
from pydantic import Field, StrictStr

from grafy_plugin_gis.declaration import GIS
from grafy_plugin_gis.place_contracts import GeoPoint

SGKP_ORIGIN: Final = "https://atlas.ihpan.edu.pl"
_SEARCH_URL: Final = f"{SGKP_ORIGIN}/gis/sgkp/index.php"
_SGKP_HOST: Final = "atlas.ihpan.edu.pl"
_SERVICE: Final = "SGKP"
_EARTH_RADIUS_KM: Final = 6371.0088
_WEB_MERCATOR_HALF_WORLD: Final = 20037508.342789244
# The page is a whole results table in one body. Nothing it can answer with needs
# more than this, and a larger body is a fault or a trap rather than an answer.
_MAX_RESPONSE_BYTES: Final = 8 * 1024 * 1024
_MAX_MAP_LABEL_CHARACTERS: Final = 200

type TransportFactory = Callable[[], httpx.AsyncBaseTransport]
type SgkpScope = Literal["headwords", "everywhere", "powiat_name", "powiat_id"]
type SgkpMatchMode = Literal["contains", "exact", "starts_with", "regex"]

# The page takes its own names for these: the search field is a PHP regular
# expression and `results` only accepts the sizes its select offers.
_SCOPE_FORM_VALUES: Final[Mapping[SgkpScope, str]] = {
    "headwords": "1",
    "everywhere": "2",
    "powiat_name": "3",
    "powiat_id": "99",
}
_RESULTS_OPTIONS: Final[tuple[int, ...]] = (50, 100, 250)

_RESULTS_OPEN: Final = re.compile(r"<div\s+id=[\"']?wyniki[\"']?\s*>", re.IGNORECASE)
_ENTRY_START: Final = re.compile(r"(?<![\w.])(\d+)\.\s*(?=<b>)")
_TAG: Final = re.compile(r"<[^>]*>")
_BOLD: Final = re.compile(r"<b>(.*?)</b>", re.IGNORECASE | re.DOTALL)
_HASLO_ID: Final = re.compile(r"\bsgkp_\w+\.\d+\b")
_MAP_ANCHOR: Final = re.compile(
    r"<a\s+href=[\"'](?P<href>[^\"']*)[\"'][^\S\n]*>"
    r"(?P<text>[^<]*Hasło na mapie[^<]*)</a>",
    re.IGNORECASE,
)
_SCAN_ANCHOR: Final = re.compile(
    r"<a\s+href=[\"'](?P<href>[^\"']*)[\"'][^\S\n]*>"
    r"[^<]*Hasło na skanie[^<]*</a>",
    re.IGNORECASE,
)
_ZOOM_QUERY: Final = re.compile(r"zoomQuery=(?P<value>[^&\"'\s]*)", re.IGNORECASE)
_MAP_LABEL: Final = re.compile(r"-\s*\[(?P<label>[^\]]*)\]")
_UNCERTAINTY: Final = re.compile(r"Niepewność\s*:?\s*")

_COLUMNS: Final[tuple[TableColumn, ...]] = (
    TableColumn(id="id", title="ID", value_type=TableValueType.TEXT),
    TableColumn(id="label", title="Place", value_type=TableValueType.TEXT),
    TableColumn(id="powiat", title="Powiat", value_type=TableValueType.TEXT),
    TableColumn(id="rodzaj", title="Type", value_type=TableValueType.TEXT),
    TableColumn(id="lon", title="Longitude", value_type=TableValueType.NUMBER),
    TableColumn(id="lat", title="Latitude", value_type=TableValueType.NUMBER),
    TableColumn(
        id="distance_km", title="Distance (km)", value_type=TableValueType.NUMBER
    ),
    TableColumn(id="komentarz", title="Note", value_type=TableValueType.TEXT),
    TableColumn(id="niepewnosc", title="Uncertainty", value_type=TableValueType.TEXT),
    TableColumn(id="nazwa_wig", title="WIG name", value_type=TableValueType.TEXT),
    TableColumn(id="inne_nazwy", title="Other names", value_type=TableValueType.TEXT),
    TableColumn(
        id="transliteracja", title="Transliteration", value_type=TableValueType.TEXT
    ),
    TableColumn(id="prng", title="PRNG", value_type=TableValueType.TEXT),
    TableColumn(id="osm_id", title="OSM ID", value_type=TableValueType.TEXT),
    TableColumn(id="wig_id", title="WIG ID", value_type=TableValueType.TEXT),
    TableColumn(id="map_label", title="Map label", value_type=TableValueType.TEXT),
    TableColumn(id="scan_url", title="Scan", value_type=TableValueType.TEXT),
    TableColumn(id="source", title="Source", value_type=TableValueType.TEXT),
)


@dataclass(frozen=True, slots=True)
class _Entry:
    """One numbered result, as the page gave it."""

    index: int
    id: str
    label: str
    powiat: str | None
    rodzaj: str | None
    lon: float | None
    lat: float | None
    distance_km: float | None
    komentarz: str | None
    niepewnosc: str | None
    nazwa_wig: str | None
    inne_nazwy: str | None
    transliteracja: str | None
    prng: str | None
    osm_id: str | None
    wig_id: str | None
    map_label: str | None
    scan_url: str | None


def web_mercator_to_wgs84(x: float, y: float) -> tuple[float, float] | None:
    """The WGS84 point an EPSG:3857 coordinate names, or ``None`` for neither.

    The map links carry the atlas position in Web Mercator, and the whole world
    fits ``-_WEB_MERCATOR_HALF_WORLD`` to the same positive value.
    """

    if not (math.isfinite(x) and math.isfinite(y)):
        return None
    lon = (x / _WEB_MERCATOR_HALF_WORLD) * 180.0
    lat = math.degrees(
        2.0 * math.atan(math.exp((y / _WEB_MERCATOR_HALF_WORLD) * math.pi))
        - math.pi / 2.0
    )
    if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
        return None
    return (round(lon, 6), round(lat, 6))


def _clean(fragment: str) -> str | None:
    """The readable text a markup fragment carries, or ``None`` for nothing.

    The page separates its fields with runs of ``&nbsp;``, so the whitespace the
    entities unescape to is part of the separator, not of the value.
    """

    without_tags = _TAG.sub(" ", fragment)
    text = " ".join(html.unescape(without_tags).split())
    return text or None


def _bold_field(block: str, caption: str) -> str | None:
    """The bolded value written after ``caption``, which may be absent."""

    match = re.search(re.escape(caption) + r"\s*:?\s*<b>(.*?)</b>", block, re.DOTALL)
    return None if match is None else _clean(match.group(1))


def _line_field(block: str, caption: str) -> str | None:
    """The plain text written after ``caption`` up to the line the page ends it with."""

    match = re.search(
        re.escape(caption) + r"\s*:?\s*(.*?)(?:<br>|$)",
        block,
        re.DOTALL | re.IGNORECASE,
    )
    return None if match is None else _clean(match.group(1))


def _note_and_uncertainty(block: str) -> tuple[str | None, str | None]:
    """The note and the uncertainty, which share one line separated by spaces."""

    line = _line_field(block, "Komentarz")
    if line is None:
        return None, None
    parts = _UNCERTAINTY.split(line, maxsplit=1)
    if len(parts) == 1:
        return line, None
    note, uncertainty = parts
    return _clean(note), _clean(uncertainty)


def _number(value: str) -> float | None:
    try:
        parsed = float(value)
    except ValueError:
        return None
    return parsed if math.isfinite(parsed) else None


def _map_position(href: str) -> tuple[float, float] | None:
    """The WGS84 point a ``zoomQuery=<x>@<scale>@<y>`` map link points at."""

    match = _ZOOM_QUERY.search(href)
    if match is None:
        return None
    parts = match.group("value").split("@")
    if len(parts) < 3:
        return None
    x, y = _number(parts[0]), _number(parts[-1])
    if x is None or y is None:
        return None
    return web_mercator_to_wgs84(x, y)


def _scan_url(href: str) -> str | None:
    """A scan link worth handing on: SGKP's own, and always by HTTPS.

    The page writes the scan viewer as HTTPS and its map viewer as HTTP, so an
    HTTP address on the atlas host is only the page forgetting to say ``s``.
    """

    url = " ".join(html.unescape(href).split())
    if url.startswith("https://"):
        return url
    if url.startswith(f"http://{_SGKP_HOST}/"):
        return f"https://{url[len('http://') :]}"
    return None


def _map_label(text: str) -> str | None:
    """The place the map link names in brackets after its label, if any."""

    match = _MAP_LABEL.search(text)
    if match is None:
        return None
    label = _clean(match.group("label"))
    return None if label is None else label[:_MAX_MAP_LABEL_CHARACTERS]


def _entry(index: int, number: int, block: str) -> _Entry:
    head = _BOLD.search(block)
    label = _clean(head.group(1)) if head is not None else None
    haslo = _HASLO_ID.search(block)
    position: tuple[float, float] | None = None
    map_label = None
    map_anchor = _MAP_ANCHOR.search(block)
    if map_anchor is not None:
        position = _map_position(map_anchor.group("href"))
        map_label = _map_label(map_anchor.group("text"))
    scan_url = None
    scan_anchor = _SCAN_ANCHOR.search(block)
    if scan_anchor is not None:
        scan_url = _scan_url(scan_anchor.group("href"))
    komentarz, niepewnosc = _note_and_uncertainty(block)
    lon, lat = (None, None) if position is None else position
    return _Entry(
        index=index,
        id=haslo.group(0) if haslo is not None else f"sgkp:row-{number}",
        label=label or f"Result {number}",
        powiat=_bold_field(block, "Powiat:"),
        rodzaj=_line_field(block, "Rodzaj hasła"),
        lon=lon,
        lat=lat,
        distance_km=None,
        komentarz=komentarz,
        niepewnosc=niepewnosc,
        nazwa_wig=_bold_field(block, "Nazwa WIG:"),
        inne_nazwy=_bold_field(block, "Inne nazwy:"),
        transliteracja=_bold_field(block, "Transliteracja:"),
        prng=_bold_field(block, "PRNG:"),
        osm_id=_bold_field(block, "OSM_ID:"),
        wig_id=_bold_field(block, "WIG_ID:"),
        map_label=map_label,
        scan_url=scan_url,
    )


def _entries(body: str) -> list[_Entry]:
    """Every numbered entry inside the results block, in the page's own order."""

    starts = list(_ENTRY_START.finditer(body))
    entries: list[_Entry] = []
    for position, start in enumerate(starts):
        end = starts[position + 1].start() if position + 1 < len(starts) else len(body)
        entries.append(_entry(position, int(start.group(1)), body[start.end() : end]))
    return entries


def _results_body(page: str) -> str | None:
    """The results block, or ``None`` when the answer carries no such block."""

    open_match = _RESULTS_OPEN.search(page)
    if open_match is None:
        return None
    body = page[open_match.end() :]
    end = body.find("</div>")
    return body if end == -1 else body[:end]


def _distance_km(start: GeoPoint, lon: float, lat: float) -> float:
    lat_start, lat_end = math.radians(start.lat), math.radians(lat)
    haversine = (
        math.sin((lat_end - lat_start) / 2) ** 2
        + math.cos(lat_start)
        * math.cos(lat_end)
        * math.sin(math.radians(lon - start.lon) / 2) ** 2
    )
    return 2 * _EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(haversine)))


def _measured(entries: Sequence[_Entry], near: GeoPoint | None) -> list[_Entry]:
    if near is None:
        return list(entries)
    measured: list[_Entry] = []
    for entry in entries:
        if entry.lon is None or entry.lat is None:
            measured.append(entry)
            continue
        distance = round(_distance_km(near, entry.lon, entry.lat), 2)
        measured.append(replace(entry, distance_km=distance))
    return measured


def _distance_or_last(entry: _Entry) -> float:
    return math.inf if entry.distance_km is None else entry.distance_km


def _ranked(
    entries: Sequence[_Entry], *, near: GeoPoint | None, name: str
) -> list[_Entry]:
    """Closest places first with a point; the entries named exactly alike first without.

    Within a group the page's own order stands, because the atlas already sorts
    each group the way its editor meant the list read.
    """

    localized = [entry for entry in entries if entry.lon is not None]
    unlocalized = [entry for entry in entries if entry.lon is None]
    if near is not None:
        ordered = sorted(
            localized, key=lambda entry: (_distance_or_last(entry), entry.index)
        )
        return ordered + unlocalized
    wanted = name.casefold()
    exact = [entry for entry in entries if entry.label.casefold() == wanted]
    others = [entry for entry in entries if entry.label.casefold() != wanted]
    return exact + others


def _row(entry: _Entry) -> dict[str, TableValue]:
    return {
        "id": entry.id,
        "label": entry.label,
        "powiat": entry.powiat,
        "rodzaj": entry.rodzaj,
        "lon": entry.lon,
        "lat": entry.lat,
        "distance_km": entry.distance_km,
        "komentarz": entry.komentarz,
        "niepewnosc": entry.niepewnosc,
        "nazwa_wig": entry.nazwa_wig,
        "inne_nazwy": entry.inne_nazwy,
        "transliteracja": entry.transliteracja,
        "prng": entry.prng,
        "osm_id": entry.osm_id,
        "wig_id": entry.wig_id,
        "map_label": entry.map_label,
        "scan_url": entry.scan_url,
        "source": _SERVICE,
    }


class SgkpLookupConfig(NodeConfig):
    scope: SgkpScope = Field(
        title="Search",
        default="headwords",
        description=(
            "Where to look: headwords are the entries themselves, everywhere "
            "searches the whole index text, and the powiat options search the "
            "districts a place belonged to by name or by their SGKP id."
        ),
    )
    match_mode: SgkpMatchMode = Field(
        title="Name match",
        default="contains",
        description=(
            "How the name is read: as the text it contains, as the whole headword, "
            "as its beginning, or as the regular expression the atlas search "
            "actually takes, which lets a pattern or an entry id through."
        ),
    )
    unlocalized_only: bool = Field(
        title="Unlocalized entries only",
        default=False,
        description="Ask the atlas for only the entries it has no map position for.",
        json_schema_extra=field_ui(advanced=True),
    )
    include_unlocalized: bool = Field(
        title="Keep unlocalized entries",
        default=True,
        description=(
            "Keep the matches without a map position. They have no coordinates, "
            "but they are still SGKP entries with a scan."
        ),
        json_schema_extra=field_ui(advanced=True),
    )
    radius_km: float | None = Field(
        title="Radius (km)",
        default=None,
        gt=0,
        le=1000,
        description=(
            "Drop the localized matches further than this from the point. "
            "Used only with a point."
        ),
    )
    max_rows: int = Field(
        title="Results",
        default=50,
        ge=1,
        le=250,
        description="Most places to return.",
    )
    timeout_seconds: float = Field(
        title="Time limit (s)",
        default=15.0,
        gt=0,
        le=60,
        description="Maximum time for one SGKP request in seconds.",
        json_schema_extra=field_ui(advanced=True),
    )


class SgkpLookupInput(NodeInput):
    name: Annotated[
        StrictStr, Field(description="Place name or SGKP pattern to look up.")
    ]
    near: Annotated[
        GeoPoint | None,
        Field(
            description="Optional point to rank or filter localized places by distance."
        ),
    ] = None


class SgkpLookupOutput(NodeOutput):
    candidates: Annotated[
        Table, Field(description="SGKP entries matched by the query.")
    ]


def _keyword(name: str, match_mode: SgkpMatchMode) -> str:
    """The atlas ``keyword`` for a name under one match mode.

    The search field is a PHP regular expression, so a name read as text has its
    own metacharacters escaped: "St. Wieś" and "Wieś (niem.)" mean themselves.
    """

    if match_mode == "regex":
        return name
    escaped = re.escape(name)
    if match_mode == "exact":
        return f"^{escaped}$"
    if match_mode == "starts_with":
        return f"^{escaped}"
    return escaped


def _results_option(max_rows: int) -> int:
    """The smallest page size the atlas offers that covers ``max_rows``."""

    for option in _RESULTS_OPTIONS:
        if max_rows <= option:
            return option
    return _RESULTS_OPTIONS[-1]


def _form(name: str, config: SgkpLookupConfig) -> dict[str, str]:
    form = {
        "keyword": _keyword(name, config.match_mode),
        "results": str(_results_option(config.max_rows)),
        "scope": _SCOPE_FORM_VALUES[config.scope],
    }
    if config.unlocalized_only:
        form["niezlokalizowane"] = "on"
    return form


def _status_failure(status_code: int) -> UserFacingNodeError:
    # The search takes no credential, so a refusal is never a rejected key: a
    # 5xx is the atlas failing, anything else is an answer to this query.
    if 500 <= status_code <= 599:
        code, detail = provider_unreachable_failure(_SERVICE)
        return UserFacingNodeError(
            f"SGKP returned HTTP {status_code}", code=code, detail=detail
        )
    return UserFacingNodeError(
        f"SGKP returned HTTP {status_code}", code="step_reported"
    )


async def _page(client: httpx.AsyncClient, form: Mapping[str, str]) -> str:
    try:
        async with client.stream("POST", _SEARCH_URL, data=dict(form)) as response:
            if response.status_code != 200:
                raise _status_failure(response.status_code)
            chunks: list[bytes] = []
            received = 0
            async for chunk in response.aiter_bytes():
                received += len(chunk)
                if received > _MAX_RESPONSE_BYTES:
                    raise UserFacingNodeError(
                        "SGKP returned an answer that was too large to read"
                    )
                chunks.append(chunk)
    except EgressRejectedError:
        raise UserFacingNodeError("SGKP may not be dialed by this deployment") from None
    except httpx.TimeoutException:
        code, detail = provider_unreachable_failure(_SERVICE)
        raise UserFacingNodeError(
            "SGKP did not answer within the time limit", code=code, detail=detail
        ) from None
    except httpx.HTTPError:
        code, detail = provider_unreachable_failure(_SERVICE)
        raise UserFacingNodeError(
            "Could not reach SGKP", code=code, detail=detail
        ) from None
    return b"".join(chunks).decode("utf-8", errors="replace")


def build_sgkp_lookup_node(context: PluginRuntimeContext) -> "SgkpLookupNode":
    del context
    return SgkpLookupNode(transport_factory=PinnedPublicAddressTransport)


@GIS.node(
    operator_id="gis.sgkp.lookup",
    version=1,
    title="Look up place in SGKP",
    factory=build_sgkp_lookup_node,
    required_capabilities=(PluginRuntimeCapability.NETWORK_EGRESS,),
    http_egress=NodeHttpEgressContract(fixed_destinations=(SGKP_ORIGIN,)),
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class SgkpLookupNode(Node[SgkpLookupConfig, SgkpLookupInput, SgkpLookupOutput]):
    """Asks the IH PAN index to the SGKP which entries match a name."""

    def __init__(self, *, transport_factory: TransportFactory) -> None:
        self._transport_factory = transport_factory

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: SgkpLookupConfig,
        inputs: SgkpLookupInput,
        /,
    ) -> SgkpLookupOutput:
        del context
        name = inputs.name.strip()
        if not name:
            raise UserFacingNodeError("Give a place name or pattern to look up.")

        async with httpx.AsyncClient(
            transport=self._transport_factory(),
            timeout=config.timeout_seconds,
            follow_redirects=False,
            trust_env=False,
        ) as client:
            page = await _page(client, _form(name, config))

        body = _results_body(page)
        if body is None:
            raise UserFacingNodeError("SGKP returned an answer that could not be read")
        entries = _measured(_entries(body), inputs.near)
        if not config.include_unlocalized:
            entries = [entry for entry in entries if entry.lon is not None]
        if inputs.near is not None and config.radius_km is not None:
            entries = [
                entry
                for entry in entries
                if entry.distance_km is None or entry.distance_km <= config.radius_km
            ]

        ranked = _ranked(entries, near=inputs.near, name=name)[: config.max_rows]
        return SgkpLookupOutput(
            candidates=Table(columns=list(_COLUMNS), rows=[_row(e) for e in ranked])
        )
