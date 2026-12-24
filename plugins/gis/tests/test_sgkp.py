"""Tests for the SGKP lookup, answering with the markup the atlas really sends."""

import math
from collections.abc import Callable
from typing import Final
from uuid import UUID

import httpx
import pytest
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.providers.egress import EgressRejectedError
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy, PluginRegistry
from grafy_core.contracts.table import TABLE_DATA, Table, TableColumn, TableValueType
from grafy_plugin_gis.artifacts import GEO_POINT
from grafy_plugin_gis.place_contracts import GeoPoint
from grafy_plugin_gis.plugin import GIS
from grafy_plugin_gis.lookup.sgkp import (
    SGKP_ORIGIN,
    SgkpLookupConfig,
    SgkpLookupInput,
    SgkpLookupNode,
    SgkpMatchMode,
    SgkpScope,
    web_mercator_to_wgs84,
)
from pydantic import ValidationError

WORKSPACE_ID = UUID(int=11)
KRAKOW = GeoPoint(lon=19.93737, lat=50.061781)
SGKP_HOST = "atlas.ihpan.edu.pl"
#: The atlas column separator: a run of non-breaking spaces between its fields.
GAP: Final = "&nbsp;" * 18

type Handler = Callable[[httpx.Request], httpx.Response]


def _close(actual: object, expected: float, *, abs_tol: float = 1e-3) -> bool:
    if isinstance(actual, bool) or not isinstance(actual, int | float):
        return False
    return math.isclose(float(actual), expected, abs_tol=abs_tol)


def entry(
    number: int,
    label: str,
    *,
    powiat: str = "krakowski (id:28)",
    rodzaj: str = "miejscowość",
    komentarz: str = "",
    niepewnosc: str = "",
    transliteracja: str = "",
    prng: str = "",
    osm_id: str = "",
    wig_id: str = "",
    nazwa_wig: str = "",
    inne_nazwy: str = "",
    haslo: str | None = None,
    scan: str | None = None,
    map_x: float | None = None,
    map_y: float | None = None,
    map_label: str = "",
) -> str:
    """One numbered result, written the way the atlas writes it."""

    haslo = f"sgkp_t_15_2_hasla.{5500 + number}" if haslo is None else haslo
    fields = [
        f"{number}. <b>{label}</b> {GAP} Transliteracja: <b>{transliteracja}</b>{GAP}"
        f" Powiat: <b>{powiat}</b><br>Rodzaj hasła:{rodzaj}<br>",
        f"Komentarz:{komentarz}{GAP}Niepewność:{niepewnosc}<br>",
        f"PRNG: <b>{prng}</b>{GAP}OSM_ID: <b>{osm_id}</b>"
        f"{GAP}WIG_ID: <b>{wig_id}</b><br>",
        f"Nazwa WIG: <b>{nazwa_wig}</b><br>Inne nazwy: <b>{inne_nazwy}</b><br>{haslo}",
    ]
    if scan is not None:
        fields.append(f"<a href='{scan}'>Hasło na skanie</a>")
    if map_x is not None and map_y is not None:
        tail = f"-[{map_label}]" if map_label else ""
        fields.append(
            f"<a href='http://{SGKP_ORIGIN.split('//')[1]}/gis/sgkpmapa/index.html"
            f"?zoomQuery={map_x}@1@{map_y}'>Hasło na mapie (IHPAN){tail}</a>"
        )
    return "<br>".join(fields)


def page(*entries: str, keyword: str = "^Kraków$", found: int | None = None) -> str:
    """A search answer: the results block the form redirects to, and its shell."""

    count = len(entries) if found is None else found
    return (
        "<html><head><meta charset='UTF-8'></head><body><div id='menu'>Wyszukiwanie</a>"
        f"<div id=\"wyniki\"><h2>Wyniki wyszukiwania dla: '{keyword}'</h2><br>\n"
        f"Znaleziono {count} wyniki(ów) <br><br>"
        + "<br><br><br>".join(entries)
        + '<br><br><br><br><br><p style="font-size: xx-small; ">czas: 3.618 sekund.'
        '</p><br><br><center><p style="font-size: xx-small; ">(c) 2020 IHPAN;'
        " Opracowanie geoinformatyczne: Grzegorz Myrda</p></div></body></html>\n"
    )


#: The answer to `keyword=^Kraków$&results=50&scope=1`, as the atlas sent it: a
#: place whose map link names another village, a place it has no position for,
#: and the city. Each `·` stands for one run of the `&nbsp;`s between fields.
KRAKOW_ANSWER: Final = (
    "<div id=\"wyniki\"><h2>Wyniki wyszukiwania dla: '^Kraków$'</h2><br>"
    "\nZnaleziono 6 wyniki(ów) <br><br>1. <b>Kraków</b> · Transliteracja: <b></b>·"
    " Powiat: <b>wejherowski (Neustadt) (id:293)</b><br>Rodzaj hasła:miejscowość<br>"
    "Komentarz:& hist.·Niepewność:niezgodność mereologiczna<br>PRNG: <b></b>·"
    "OSM_ID: <b></b>·WIG_ID: <b></b><br>Nazwa WIG: <b></b><br>Inne nazwy: <b></b><br>"
    "sgkp_t_4_hasla.4407·<a href='https://atlas.ihpan.edu.pl/indxr/app/sgkp_t_4/"
    "index.php#21;5437.766;-1.189'>Hasło na skanie</a>·\n\t\t"
    "<a href='http://atlas.ihpan.edu.pl/gis/sgkpmapa/index.html?"
    "zoomQuery=2054574.7191774@1@7297867.8234751'>Hasło na mapie (IHPAN)-[Osłonino]"
    "</a><br><br><br>2. <b>Kraków</b> · Transliteracja: <b></b>·"
    " Powiat: <b>włodzimierski (id:438)</b><br>Rodzaj hasła:miejscowość<br>"
    "Komentarz:#·Niepewność:<br>PRNG: <b></b>·OSM_ID: <b></b>·WIG_ID: <b></b><br>"
    "Nazwa WIG: <b></b><br>Inne nazwy: <b></b><br>"
    "sgkp_t_15_2_hasla.5603·<a href='https://atlas.ihpan.edu.pl/indxr/app/"
    "sgkp_t_15_2/index.php#21;1387.826;-6.0215'>Hasło na skanie</a>"
    "<br><br><br>5. <b>Kraków</b> · Transliteracja: <b></b>·"
    " Powiat: <b>krakowski (id:28)</b><br>Rodzaj hasła:miejscowość<br>"
    "Komentarz:m. pow.·Niepewność:<br>PRNG: <b></b>·OSM_ID: <b>0</b>·"
    "WIG_ID: <b>0</b><br>Nazwa WIG: <b>Kraków</b><br>Inne nazwy: <b></b><br>"
    "sgkp_t_15_2_hasla.5577·<a href='https://atlas.ihpan.edu.pl/indxr/app/"
    "sgkp_t_15_2/index.php#21;1363.6515;-7.3235'>Hasło na skanie</a>·\n\t\t"
    "<a href='http://atlas.ihpan.edu.pl/gis/sgkpmapa/index.html?"
    "zoomQuery=2219417.8453702@1@6456982.1361995'>Hasło na mapie</a>"
    "<br><br><br>"
).replace("\u00b7", GAP)


SCAN = "https://atlas.ihpan.edu.pl/indxr/app/sgkp_t_15_2/index.php#21;1387.826;-6.0215"


async def lookup(
    handler: Handler,
    *,
    name: str = "Kraków",
    near: GeoPoint | None = None,
    config: SgkpLookupConfig | None = None,
) -> Table:
    node = SgkpLookupNode(transport_factory=lambda: httpx.MockTransport(handler))
    output = await node.run(
        NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="lookup"),
        config or SgkpLookupConfig(),
        SgkpLookupInput(name=name, near=near),
    )
    return output.candidates


def rows_named(table: Table, column: str = "id") -> list[object]:
    return [row[column] for row in table.rows]


def test_web_mercator_position_becomes_the_place_on_the_globe() -> None:
    # The atlas map link for Kraków, and the WGS84 point it names.
    lon, lat = web_mercator_to_wgs84(2219417.8453702, 6456982.1361995) or (0.0, 0.0)

    assert math.isclose(lon, 19.9374, abs_tol=1e-3)
    assert math.isclose(lat, 50.0617, abs_tol=1e-3)


@pytest.mark.parametrize(
    ("x", "y"),
    [
        (float("inf"), 1.0),
        (1.0, float("nan")),
        (30_000_000.0, 0.0),
        (-30_000_000.0, 1.0),
    ],
)
def test_a_position_outside_the_globe_names_no_place(x: float, y: float) -> None:
    assert web_mercator_to_wgs84(x, y) is None


async def test_the_search_is_one_post_of_the_atlas_own_form() -> None:
    requests: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, text=page(entry(1, "Kraków")))

    await lookup(answer)

    [request] = requests
    assert request.method == "POST"
    assert str(request.url) == f"{SGKP_ORIGIN}/gis/sgkp/index.php"
    assert dict(httpx.QueryParams(request.content.decode("utf-8"))) == {
        "keyword": "Kraków",
        "results": "50",
        "scope": "1",
    }


@pytest.mark.parametrize(
    ("match_mode", "keyword"),
    [
        ("contains", r"St\.\ Wieś\ \(niem\.\)"),
        ("exact", r"^St\.\ Wieś\ \(niem\.\)$"),
        ("starts_with", r"^St\.\ Wieś\ \(niem\.\)"),
        ("regex", "St. Wieś (niem.)"),
    ],
)
async def test_a_name_is_escaped_except_when_it_is_already_a_pattern(
    match_mode: SgkpMatchMode, keyword: str
) -> None:
    seen: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(httpx.QueryParams(request.content.decode("utf-8"))["keyword"])
        return httpx.Response(200, text=page())

    await lookup(
        answer, name="St. Wieś (niem.)", config=SgkpLookupConfig(match_mode=match_mode)
    )

    assert seen == [keyword]


async def test_a_pattern_reaches_the_search_unescaped() -> None:
    seen: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(httpx.QueryParams(request.content.decode("utf-8"))["keyword"])
        return httpx.Response(200, text=page())

    await lookup(
        answer,
        name="sgkp_t_1_hasla.3531|^Kraków$",
        config=SgkpLookupConfig(match_mode="regex"),
    )

    assert seen == ["sgkp_t_1_hasla.3531|^Kraków$"]


@pytest.mark.parametrize(
    ("scope", "value"),
    [
        ("headwords", "1"),
        ("everywhere", "2"),
        ("powiat_name", "3"),
        ("powiat_id", "99"),
    ],
)
async def test_each_search_reads_the_scope_the_form_offers(
    scope: SgkpScope, value: str
) -> None:
    seen: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(httpx.QueryParams(request.content.decode("utf-8"))["scope"])
        return httpx.Response(200, text=page())

    await lookup(answer, config=SgkpLookupConfig(scope=scope))

    assert seen == [value]


@pytest.mark.parametrize(
    ("max_rows", "results"),
    [(1, "50"), (50, "50"), (51, "100"), (100, "100"), (101, "250"), (250, "250")],
)
async def test_the_page_asked_for_is_the_one_the_form_offers(
    max_rows: int, results: str
) -> None:
    seen: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(httpx.QueryParams(request.content.decode("utf-8"))["results"])
        return httpx.Response(200, text=page())

    await lookup(answer, config=SgkpLookupConfig(max_rows=max_rows))

    assert seen == [results]


async def test_asking_for_unlocalized_entries_checks_the_form_box() -> None:
    seen: list[dict[str, str]] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(dict(httpx.QueryParams(request.content.decode("utf-8"))))
        return httpx.Response(200, text=page())

    await lookup(answer, config=SgkpLookupConfig(unlocalized_only=True))
    await lookup(answer, config=SgkpLookupConfig())

    assert seen[0]["niezlokalizowane"] == "on"
    assert "niezlokalizowane" not in seen[1]


async def test_the_answer_is_read_into_every_column_the_table_declares() -> None:
    table = await lookup(lambda _request: httpx.Response(200, text=KRAKOW_ANSWER))

    assert table.columns == [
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
        TableColumn(
            id="niepewnosc", title="Uncertainty", value_type=TableValueType.TEXT
        ),
        TableColumn(id="nazwa_wig", title="WIG name", value_type=TableValueType.TEXT),
        TableColumn(
            id="inne_nazwy", title="Other names", value_type=TableValueType.TEXT
        ),
        TableColumn(
            id="transliteracja",
            title="Transliteration",
            value_type=TableValueType.TEXT,
        ),
        TableColumn(id="prng", title="PRNG", value_type=TableValueType.TEXT),
        TableColumn(id="osm_id", title="OSM ID", value_type=TableValueType.TEXT),
        TableColumn(id="wig_id", title="WIG ID", value_type=TableValueType.TEXT),
        TableColumn(id="map_label", title="Map label", value_type=TableValueType.TEXT),
        TableColumn(id="scan_url", title="Scan", value_type=TableValueType.TEXT),
        TableColumn(id="source", title="Source", value_type=TableValueType.TEXT),
    ]
    assert len(table.rows) == 3
    assert Table.model_validate_json(table.model_dump_json()) == table


async def test_a_localized_entry_keeps_what_the_atlas_says_about_it() -> None:
    table = await lookup(lambda _request: httpx.Response(200, text=KRAKOW_ANSWER))

    first, unlocalized, city = table.rows[:3]
    assert first["id"] == "sgkp_t_4_hasla.4407"
    assert first["label"] == "Kraków"
    assert first["powiat"] == "wejherowski (Neustadt) (id:293)"
    assert first["rodzaj"] == "miejscowość"
    assert first["komentarz"] == "& hist."
    assert first["niepewnosc"] == "niezgodność mereologiczna"
    assert first["map_label"] == "Osłonino"
    assert first["scan_url"] == (
        "https://atlas.ihpan.edu.pl/indxr/app/sgkp_t_4/index.php#21;5437.766;-1.189"
    )
    assert _close(first["lon"], 18.4566)
    assert _close(first["lat"], 54.6689)
    assert first["source"] == "SGKP"
    # A field the page leaves empty is no value, not an empty one.
    for column in ("transliteracja", "prng", "osm_id", "wig_id", "nazwa_wig"):
        assert first[column] is None
    # Without a map link the entry is still an SGKP entry, with its scan.
    assert (unlocalized["id"], unlocalized["lon"], unlocalized["lat"]) == (
        "sgkp_t_15_2_hasla.5603",
        None,
        None,
    )
    assert unlocalized["komentarz"] == "#"
    assert unlocalized["scan_url"] == SCAN
    assert city["powiat"] == "krakowski (id:28)"
    assert city["nazwa_wig"] == "Kraków"
    assert city["osm_id"] == "0"
    assert _close(city["lon"], 19.9374)
    assert _close(city["lat"], 50.0617)


async def test_no_matches_is_an_empty_table_of_every_column() -> None:
    table = await lookup(
        lambda _request: httpx.Response(200, text=page(found=0)),
    )

    assert table.rows == []
    assert [column.id for column in table.columns] == [
        "id",
        "label",
        "powiat",
        "rodzaj",
        "lon",
        "lat",
        "distance_km",
        "komentarz",
        "niepewnosc",
        "nazwa_wig",
        "inne_nazwy",
        "transliteracja",
        "prng",
        "osm_id",
        "wig_id",
        "map_label",
        "scan_url",
        "source",
    ]


async def test_an_answer_without_a_results_block_is_refused() -> None:
    with pytest.raises(UserFacingNodeError, match="could not be read"):
        await lookup(lambda _request: httpx.Response(200, text="<html>brak</html>"))


async def test_an_answer_larger_than_a_page_is_worth_is_refused() -> None:
    huge = page(entry(1, "Kraków", inne_nazwy="x" * 2000)) * 5_000

    with pytest.raises(UserFacingNodeError, match="too large to read"):
        await lookup(lambda _request: httpx.Response(200, text=huge))


@pytest.mark.parametrize(
    ("status", "code"),
    [(503, "provider_unavailable"), (404, "step_reported")],
)
async def test_a_refused_request_is_said_in_the_node_own_words(
    status: int, code: str
) -> None:
    with pytest.raises(UserFacingNodeError, match=f"returned HTTP {status}") as raised:
        await lookup(lambda _request: httpx.Response(status, text="Błąd"))

    assert raised.value.code == code


@pytest.mark.parametrize(
    ("error", "message"),
    [
        (httpx.ReadTimeout, "did not answer within the time limit"),
        (httpx.ConnectError, "Could not reach SGKP"),
    ],
)
async def test_a_transport_failure_is_readable(
    error: type[httpx.TransportError], message: str
) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise error(f"failed for {request.url}", request=request)

    with pytest.raises(UserFacingNodeError, match=message) as raised:
        await lookup(fail)

    assert raised.value.code == "provider_unavailable"
    assert raised.value.__cause__ is None
    assert raised.value.__suppress_context__


async def test_a_deployment_that_will_not_dial_the_atlas_is_said_plainly() -> None:
    def refuse(_request: httpx.Request) -> httpx.Response:
        raise EgressRejectedError("host resolved to a non-public address")

    with pytest.raises(UserFacingNodeError, match="may not be dialed") as raised:
        await lookup(refuse)

    assert raised.value.__cause__ is None


async def test_blank_name_is_refused_before_any_request() -> None:
    requests: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, text=page())

    with pytest.raises(UserFacingNodeError, match="name or pattern to look up"):
        await lookup(answer, name="   ")

    assert requests == []


async def test_without_a_point_the_entries_keep_the_order_the_atlas_gave() -> None:
    answer = page(
        entry(1, "Kraków", haslo="sgkp_t_1_hasla.1"),
        entry(2, "Kraków", haslo="sgkp_t_1_hasla.2"),
        entry(3, "Kraków", haslo="sgkp_t_1_hasla.3"),
    )

    table = await lookup(lambda _request: httpx.Response(200, text=answer))

    assert rows_named(table) == [
        "sgkp_t_1_hasla.1",
        "sgkp_t_1_hasla.2",
        "sgkp_t_1_hasla.3",
    ]
    assert [row["distance_km"] for row in table.rows] == [None, None, None]


async def test_exact_headwords_are_listed_before_the_entries_that_only_contain_it() -> (
    None
):
    answer = page(
        entry(1, "Krakowiec", haslo="sgkp_t_1_hasla.1"),
        entry(2, "Kraków", haslo="sgkp_t_1_hasla.2"),
        entry(3, "Nowy Kraków Drugi", haslo="sgkp_t_1_hasla.3"),
        entry(4, "kraków", haslo="sgkp_t_1_hasla.4"),
    )

    table = await lookup(
        lambda _request: httpx.Response(200, text=answer), name="Kraków"
    )

    assert rows_named(table) == [
        "sgkp_t_1_hasla.2",
        "sgkp_t_1_hasla.4",
        "sgkp_t_1_hasla.1",
        "sgkp_t_1_hasla.3",
    ]


async def test_a_point_measures_each_localized_entry_and_leaves_the_rest_last() -> None:
    answer = page(
        # About 511 km north of Kraków, then the city itself, then no position.
        entry(
            1,
            "Kraków",
            haslo="sgkp_t_1_hasla.1",
            map_x=2054574.7191774,
            map_y=7297867.8234751,
        ),
        entry(
            2,
            "Kraków",
            haslo="sgkp_t_1_hasla.2",
            map_x=2219417.8453702,
            map_y=6456982.1361995,
        ),
        entry(3, "Kraków", haslo="sgkp_t_1_hasla.3", scan=SCAN),
    )

    table = await lookup(lambda _request: httpx.Response(200, text=answer), near=KRAKOW)

    assert rows_named(table) == [
        "sgkp_t_1_hasla.2",
        "sgkp_t_1_hasla.1",
        "sgkp_t_1_hasla.3",
    ]
    distances = [row["distance_km"] for row in table.rows]
    assert _close(distances[0], 0.0, abs_tol=1e-2)
    assert _close(distances[1], 522.03, abs_tol=0.5)
    assert distances[2] is None


async def test_a_radius_keeps_the_localized_entries_inside_it_and_no_others() -> None:
    answer = page(
        entry(
            1,
            "Kraków",
            haslo="sgkp_t_1_hasla.1",
            map_x=2054574.7191774,
            map_y=7297867.8234751,
        ),
        entry(
            2,
            "Kraków",
            haslo="sgkp_t_1_hasla.2",
            map_x=2219417.8453702,
            map_y=6456982.1361995,
        ),
        entry(3, "Kraków", haslo="sgkp_t_1_hasla.3", scan=SCAN),
    )

    table = await lookup(
        lambda _request: httpx.Response(200, text=answer),
        near=KRAKOW,
        config=SgkpLookupConfig(radius_km=100),
    )

    assert rows_named(table) == ["sgkp_t_1_hasla.2", "sgkp_t_1_hasla.3"]


async def test_a_radius_counts_only_when_there_is_a_point_to_measure_from() -> None:
    answer = page(
        entry(
            1,
            "Kraków",
            haslo="sgkp_t_1_hasla.1",
            map_x=2054574.7191774,
            map_y=7297867.8234751,
        )
    )

    table = await lookup(
        lambda _request: httpx.Response(200, text=answer),
        config=SgkpLookupConfig(radius_km=100),
    )

    assert rows_named(table) == ["sgkp_t_1_hasla.1"]


async def test_keeping_only_localized_entries_drops_the_ones_without_a_position() -> (
    None
):
    answer = page(
        entry(
            1,
            "Kraków",
            haslo="sgkp_t_1_hasla.1",
            map_x=2219417.8453702,
            map_y=6456982.1361995,
        ),
        entry(2, "Kraków", haslo="sgkp_t_1_hasla.2", scan=SCAN),
    )

    table = await lookup(
        lambda _request: httpx.Response(200, text=answer),
        config=SgkpLookupConfig(include_unlocalized=False),
    )

    assert rows_named(table) == ["sgkp_t_1_hasla.1"]


async def test_an_entry_the_page_never_identifies_is_still_a_row() -> None:
    answer = page(
        entry(1, "Kraków", haslo=""),
        entry(2, "Kraków", haslo="", scan="javascript:alert(1)"),
        entry(3, "Kraków", haslo="", scan=f"http://{SGKP_HOST}/indxr/a.php#21;1;-1"),
    )

    table = await lookup(lambda _request: httpx.Response(200, text=answer))

    assert rows_named(table) == ["sgkp:row-1", "sgkp:row-2", "sgkp:row-3"]
    assert [row["scan_url"] for row in table.rows] == [
        None,
        None,
        f"https://{SGKP_HOST}/indxr/a.php#21;1;-1",
    ]


async def test_fewer_rows_than_the_atlas_answered_with_is_all_the_node_returns() -> (
    None
):
    answer = page(
        *(
            entry(number, "Kraków", haslo=f"sgkp_t_1_hasla.{number}")
            for number in range(1, 6)
        )
    )

    table = await lookup(
        lambda _request: httpx.Response(200, text=answer),
        config=SgkpLookupConfig(max_rows=2),
    )

    assert rows_named(table) == ["sgkp_t_1_hasla.1", "sgkp_t_1_hasla.2"]


@pytest.mark.parametrize(
    "values",
    [
        '{"scope": "titles"}',
        '{"match_mode": "fuzzy"}',
        '{"radius_km": 0}',
        '{"radius_km": 1001}',
        '{"max_rows": 0}',
        '{"max_rows": 251}',
        '{"timeout_seconds": 0}',
        '{"timeout_seconds": 61}',
    ],
)
def test_config_refuses_values_the_atlas_cannot_take(values: str) -> None:
    with pytest.raises(ValidationError):
        SgkpLookupConfig.model_validate_json(values)


def test_the_plugin_registers_the_lookup_without_a_credential() -> None:
    registry = PluginRegistry()
    registry.install(GIS)
    registry.freeze()

    registration = registry.node_registration("gis.sgkp.lookup", 1)
    inputs = registration.node_class.input_contract.ports
    assert inputs["name"].accepts == TEXT_VALUE.key
    assert inputs["name"].required
    assert inputs["near"].accepts == GEO_POINT.key
    assert not inputs["near"].required
    assert (
        registration.node_class.output_contract.ports["candidates"].produces
        == TABLE_DATA.key
    )
    assert registration.secret_inputs == ()
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert registration.http_egress is not None
    assert registration.http_egress.fixed_destinations == (SGKP_ORIGIN,)
    assert registration.required_capabilities == (
        PluginRuntimeCapability.NETWORK_EGRESS,
    )


def test_the_node_is_registered_by_importing_the_plugin() -> None:
    assert ("gis.sgkp.lookup", 1) in {registration.key for registration in GIS.nodes}
