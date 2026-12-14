"""``table.apply_decisions@1`` overlays a keyed decision table onto source rows."""

from uuid import uuid4

import pytest

from grafy_core.node_context import NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy, PluginRegistry
from grafy_core.table_contracts import (
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)
from grafy_workbench.table import TABLES
from grafy_workbench.table.decisions import (
    DECISION_CANDIDATE_COL,
    DECISION_KEY_COL,
    DECISION_LAT_COL,
    DECISION_LON_COL,
    DECISION_NOTE_COL,
    DECISION_PATCH_COL,
    DECISION_STATUS_COL,
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
    ApplyTableDecisionsOutput,
)


def _column(column_id: str, title: str, value_type: TableValueType) -> TableColumn:
    return TableColumn(id=column_id, title=title, value_type=value_type)


def _items(
    rows: list[dict[str, TableValue]],
    *,
    extra: list[TableColumn] | None = None,
) -> Table:
    columns = [
        _column("seat_id", "Seat", TableValueType.TEXT),
        _column("name", "Name", TableValueType.TEXT),
        _column("longitude", "Longitude", TableValueType.NUMBER),
        _column("latitude", "Latitude", TableValueType.NUMBER),
        _column("source", "Source", TableValueType.TEXT),
    ]
    if extra is not None:
        columns.extend(extra)
    normalized: list[dict[str, TableValue]] = []
    for row in rows:
        full: dict[str, TableValue] = {column.id: None for column in columns}
        full.update(row)
        normalized.append(full)
    return Table(columns=columns, rows=normalized)


def _decisions(rows: list[dict[str, TableValue]]) -> Table:
    columns = [
        _column(DECISION_KEY_COL, "Record key", TableValueType.TEXT),
        _column(DECISION_STATUS_COL, "Status", TableValueType.TEXT),
        _column(DECISION_CANDIDATE_COL, "Candidate", TableValueType.TEXT),
        _column(DECISION_LON_COL, "Longitude", TableValueType.NUMBER),
        _column(DECISION_LAT_COL, "Latitude", TableValueType.NUMBER),
        _column(DECISION_NOTE_COL, "Note", TableValueType.TEXT),
        _column(DECISION_PATCH_COL, "Overrides", TableValueType.JSON),
    ]
    normalized: list[dict[str, TableValue]] = []
    for row in rows:
        full: dict[str, TableValue] = {column.id: None for column in columns}
        full.update(row)
        normalized.append(full)
    return Table(columns=columns, rows=normalized)


def _config(**overrides: object) -> ApplyTableDecisionsConfig:
    raw: dict[str, object] = {"key_column": "seat_id"}
    raw.update(overrides)
    return ApplyTableDecisionsConfig.model_validate(raw)


async def _apply(
    items: Table,
    decisions: Table | None,
    **overrides: object,
) -> ApplyTableDecisionsOutput:
    return await ApplyTableDecisionsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        _config(**overrides),
        ApplyTableDecisionsInput(items=items, decisions=decisions),
    )


def _by_key(
    table: Table, key_column: str = "seat_id"
) -> dict[str, dict[str, TableValue]]:
    rows: dict[str, dict[str, TableValue]] = {}
    for row in table.rows:
        key = row[key_column]
        assert isinstance(key, str)
        rows[key] = row
    return rows


def test_node_is_an_exact_cached_review_step() -> None:
    registry = PluginRegistry()
    registry.install(TABLES)
    registry.freeze()
    registration = registry.node_registration("table.apply_decisions", 1)

    assert registration.title == "Review decisions"
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert registration.listed is True
    doc = ApplyTableDecisionsNode.__dict__["__doc__"]
    assert isinstance(doc, str)
    assert "pending" in doc
    assert "auto-resolved" in doc
    assert "source column is left unchanged" in doc
    ports = ApplyTableDecisionsNode.input_contract.ports
    assert ports["items"].required is True
    assert ports["decisions"].required is False
    assert ports["decisions"].allows_none is True
    assert set(ApplyTableDecisionsNode.output_contract.ports) == {
        "resolved",
        "decisions",
    }
    schema = ApplyTableDecisionsConfig.model_json_schema()["properties"]
    assert schema["mode"]["x-grafy-widget"] == "segmented"
    assert schema["drop_rejected"]["x-grafy-widget"] == "switch"


async def test_single_row_applies_overrides_coordinates_and_notes() -> None:
    items = _items(
        [
            {"seat_id": "c", "name": "Later", "longitude": 0.0, "latitude": 0.0},
            {
                "seat_id": "a",
                "name": "Alpha",
                "longitude": 1.0,
                "latitude": 2.0,
                "source": "ocr",
            },
            {"seat_id": "b", "name": "Beta", "longitude": 3.0, "latitude": 4.0},
            {"seat_id": "m", "name": "Moved", "longitude": 5.0, "latitude": 6.0},
            {"seat_id": "r", "name": "Rejected", "longitude": 7.0, "latitude": 8.0},
            {"seat_id": "p", "name": "Waiting", "longitude": 9.0, "latitude": 10.0},
        ]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "approved",
                DECISION_NOTE_COL: "checked",
                DECISION_LON_COL: 11.0,
                DECISION_LAT_COL: 12.0,
                DECISION_PATCH_COL: {
                    "name": "Alpha edited",
                    "longitude": 99.0,
                    "alias": "A1",
                },
            },
            {
                DECISION_KEY_COL: "b",
                DECISION_STATUS_COL: "edited",
                DECISION_NOTE_COL: "spelling",
                DECISION_PATCH_COL: {"name": "Beta edited"},
            },
            {
                DECISION_KEY_COL: "m",
                DECISION_STATUS_COL: "manual_pin",
                DECISION_NOTE_COL: "dropped on the map",
                DECISION_LON_COL: 21.0,
                DECISION_LAT_COL: 22.0,
            },
            {
                DECISION_KEY_COL: "r",
                DECISION_STATUS_COL: "rejected",
                DECISION_NOTE_COL: "not this place",
            },
        ]
    )

    result = await _apply(
        items,
        decisions,
        lon_column="longitude",
        lat_column="latitude",
    )

    resolved = _by_key(result.resolved)
    verified = _by_key(result.decisions)
    assert list(resolved) == ["c", "a", "b", "m", "r", "p"]
    assert list(verified) == ["a", "b", "m"]
    assert resolved["a"]["name"] == "Alpha edited"
    assert resolved["a"]["longitude"] == 11.0
    assert resolved["a"]["latitude"] == 12.0
    assert resolved["a"]["alias"] == "A1"
    assert resolved["a"][DECISION_STATUS_COL] == "approved"
    assert resolved["a"][DECISION_NOTE_COL] == "checked"
    assert resolved["b"]["name"] == "Beta edited"
    assert resolved["b"]["longitude"] == 3.0
    assert resolved["b"][DECISION_STATUS_COL] == "edited"
    assert resolved["b"][DECISION_NOTE_COL] == "spelling"
    assert resolved["m"]["longitude"] == 21.0
    assert resolved["m"]["latitude"] == 22.0
    assert resolved["m"][DECISION_STATUS_COL] == "manual_pin"
    assert resolved["m"][DECISION_NOTE_COL] == "dropped on the map"
    assert resolved["r"][DECISION_STATUS_COL] == "rejected"
    assert resolved["r"]["name"] == "Rejected"
    assert resolved["c"][DECISION_STATUS_COL] == "pending"
    assert resolved["c"][DECISION_NOTE_COL] is None
    assert resolved["p"][DECISION_STATUS_COL] == "pending"
    assert resolved["p"]["alias"] is None
    assert verified["a"]["longitude"] == 11.0
    assert "r" not in verified
    assert "c" not in verified
    assert "p" not in verified
    column_ids = [column.id for column in result.resolved.columns]
    assert column_ids.count(DECISION_STATUS_COL) == 1
    assert column_ids.count(DECISION_NOTE_COL) == 1
    assert column_ids[-3:] == [DECISION_STATUS_COL, DECISION_NOTE_COL, "alias"]
    alias = result.resolved.columns[-1]
    assert alias.value_type is TableValueType.TEXT
    assert [column.id for column in result.decisions.columns] == column_ids


async def test_candidate_group_picks_the_named_source_then_moves_the_pin() -> None:
    items = _items(
        [
            {
                "seat_id": "a",
                "name": "OCR name",
                "source": "ocr",
                "longitude": 1.0,
                "latitude": 2.0,
            },
            {
                "seat_id": "a",
                "name": "Geo name",
                "source": "geonames",
                "longitude": 3.0,
                "latitude": 4.0,
            },
            {
                "seat_id": "b",
                "name": "Only",
                "source": "ocr",
                "longitude": 5.0,
                "latitude": 6.0,
            },
        ]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "picked",
                DECISION_CANDIDATE_COL: "geonames",
                DECISION_LON_COL: 9.0,
                DECISION_LAT_COL: 8.0,
                DECISION_NOTE_COL: "use geonames",
            }
        ]
    )

    result = await _apply(
        items,
        decisions,
        mode="candidate_groups",
        candidate_source_column="source",
        lon_column="longitude",
        lat_column="latitude",
    )

    resolved = _by_key(result.resolved)
    assert list(resolved) == ["a", "b"]
    assert resolved["a"]["name"] == "Geo name"
    assert resolved["a"]["source"] == "geonames"
    assert resolved["a"]["longitude"] == 9.0
    assert resolved["a"]["latitude"] == 8.0
    assert resolved["a"][DECISION_STATUS_COL] == "picked"
    assert resolved["b"][DECISION_STATUS_COL] == "pending"
    assert list(_by_key(result.decisions)) == ["a"]


async def test_unmatched_candidate_falls_back_to_the_first_row() -> None:
    items = _items(
        [
            {
                "seat_id": "a",
                "name": "First",
                "source": "ocr",
                "longitude": 1.0,
                "latitude": 2.0,
            },
            {
                "seat_id": "a",
                "name": "Second",
                "source": "geonames",
                "longitude": 3.0,
                "latitude": 4.0,
            },
        ]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "picked",
                DECISION_CANDIDATE_COL: "wikidata",
                DECISION_LON_COL: 9.0,
                DECISION_LAT_COL: 8.0,
            }
        ]
    )

    result = await _apply(
        items,
        decisions,
        mode="candidate_groups",
        candidate_source_column="source",
        lon_column="longitude",
        lat_column="latitude",
    )

    row = result.resolved.rows[0]
    assert row["name"] == "First"
    assert row["longitude"] == 9.0
    assert row["latitude"] == 8.0


@pytest.mark.parametrize("drop_rejected", [False, True])
async def test_rejected_rows_leave_the_gold_table(drop_rejected: bool) -> None:
    items = _items(
        [
            {"seat_id": "keep", "name": "Keep", "longitude": 1.0, "latitude": 2.0},
            {"seat_id": "drop", "name": "Drop", "longitude": 3.0, "latitude": 4.0},
            {"seat_id": "wait", "name": "Wait", "longitude": 5.0, "latitude": 6.0},
        ]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "keep",
                DECISION_STATUS_COL: "approved",
                DECISION_NOTE_COL: "yes",
            },
            {
                DECISION_KEY_COL: "drop",
                DECISION_STATUS_COL: "rejected",
                DECISION_NOTE_COL: "no",
            },
            {
                DECISION_KEY_COL: "wait",
                DECISION_STATUS_COL: "pending",
                DECISION_NOTE_COL: "not committed",
            },
        ]
    )

    result = await _apply(items, decisions, drop_rejected=drop_rejected)

    resolved_keys = [row["seat_id"] for row in result.resolved.rows]
    verified_keys = [row["seat_id"] for row in result.decisions.rows]
    assert verified_keys == ["keep"]
    if drop_rejected:
        assert resolved_keys == ["keep", "wait"]
    else:
        assert resolved_keys == ["keep", "drop", "wait"]
        assert _by_key(result.resolved)["drop"][DECISION_STATUS_COL] == "rejected"


@pytest.mark.parametrize(
    "decisions",
    [None, Table(columns=[], rows=[])],
)
async def test_missing_decisions_mark_every_row_pending(
    decisions: Table | None,
) -> None:
    items = _items(
        [
            {"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0},
            {"seat_id": "b", "name": "Beta", "longitude": 3.0, "latitude": 4.0},
        ]
    )

    result = await _apply(items, decisions)

    assert [row[DECISION_STATUS_COL] for row in result.resolved.rows] == [
        "pending",
        "pending",
    ]
    assert [row[DECISION_NOTE_COL] for row in result.resolved.rows] == [None, None]
    assert result.decisions.rows == []
    assert [row["name"] for row in result.resolved.rows] == ["Alpha", "Beta"]


async def test_duplicate_item_keys_keep_the_first_row() -> None:
    items = _items(
        [
            {"seat_id": "b", "name": "First b", "longitude": 1.0, "latitude": 1.0},
            {"seat_id": "a", "name": "Only a", "longitude": 2.0, "latitude": 2.0},
            {"seat_id": "b", "name": "Second b", "longitude": 3.0, "latitude": 3.0},
        ]
    )

    result = await _apply(items, None)

    assert [(row["seat_id"], row["name"]) for row in result.resolved.rows] == [
        ("b", "First b"),
        ("a", "Only a"),
    ]


async def test_auto_resolved_rows_keep_their_status_and_stay_out_of_gold() -> None:
    items = _items(
        [
            {
                "seat_id": "clean",
                "name": "Clean",
                "longitude": 1.0,
                "latitude": 2.0,
                "match_status": "auto_agreed",
            },
            {
                "seat_id": "open",
                "name": "Open",
                "longitude": 3.0,
                "latitude": 4.0,
                "match_status": "conflict",
            },
            {
                "seat_id": "human",
                "name": "Human",
                "longitude": 5.0,
                "latitude": 6.0,
                "match_status": "auto_agreed",
            },
        ],
        extra=[_column("match_status", "Match status", TableValueType.TEXT)],
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "human",
                DECISION_STATUS_COL: "approved",
                DECISION_NOTE_COL: "looked anyway",
                DECISION_LON_COL: 7.0,
                DECISION_LAT_COL: 8.0,
            }
        ]
    )

    result = await _apply(
        items,
        decisions,
        auto_status_column="match_status",
        lon_column="longitude",
        lat_column="latitude",
    )

    resolved = _by_key(result.resolved)
    assert resolved["clean"]["match_status"] == "auto_agreed"
    assert resolved["clean"][DECISION_STATUS_COL] == "auto_agreed"
    assert resolved["clean"][DECISION_NOTE_COL] is None
    assert resolved["open"]["match_status"] == "conflict"
    assert resolved["open"][DECISION_STATUS_COL] == "pending"
    assert resolved["human"]["match_status"] == "auto_agreed"
    assert resolved["human"][DECISION_STATUS_COL] == "approved"
    assert resolved["human"]["longitude"] == 7.0
    assert list(_by_key(result.decisions)) == ["human"]
    match_status = next(
        column for column in result.resolved.columns if column.id == "match_status"
    )
    assert match_status.value_type is TableValueType.TEXT


async def test_columns_resolve_by_id_or_unique_title() -> None:
    items = _items(
        [{"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0}]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "approved",
                DECISION_LON_COL: 4.0,
                DECISION_LAT_COL: 5.0,
            }
        ]
    )

    by_id = await _apply(
        items,
        decisions,
        key_column="seat_id",
        lon_column="longitude",
        lat_column="latitude",
    )
    by_title = await _apply(
        items,
        decisions,
        key_column="Seat",
        lon_column="Longitude",
        lat_column="Latitude",
        label_column="Name",
    )

    assert by_id.resolved.rows[0]["longitude"] == 4.0
    assert by_title.resolved.rows[0]["longitude"] == 4.0
    assert by_title.resolved.rows[0]["latitude"] == 5.0


async def test_duplicate_decision_keys_are_rejected() -> None:
    items = _items(
        [{"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0}]
    )
    decisions = _decisions(
        [
            {DECISION_KEY_COL: "a", DECISION_STATUS_COL: "approved"},
            {DECISION_KEY_COL: "a", DECISION_STATUS_COL: "rejected"},
        ]
    )

    with pytest.raises(UserFacingNodeError, match="Duplicate decision for key 'a'"):
        await _apply(items, decisions)


@pytest.mark.parametrize("raw_key", [None, "", "   "])
async def test_empty_item_keys_are_rejected(raw_key: str | None) -> None:
    items = _items(
        [
            {"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0},
            {"seat_id": raw_key, "name": "Missing", "longitude": 3.0, "latitude": 4.0},
        ]
    )

    with pytest.raises(UserFacingNodeError, match="empty key in column 'seat_id'"):
        await _apply(items, None)


@pytest.mark.parametrize(
    "field_name",
    [
        "key_column",
        "lon_column",
        "lat_column",
        "candidate_source_column",
        "auto_status_column",
        "label_column",
    ],
)
async def test_unknown_configured_column_is_rejected(field_name: str) -> None:
    items = _items(
        [{"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0}]
    )

    with pytest.raises(UserFacingNodeError, match="no column"):
        await _apply(items, None, **{field_name: "missing"})


async def test_ambiguous_column_title_is_rejected() -> None:
    items = Table(
        columns=[
            _column("left_name", "Name", TableValueType.TEXT),
            _column("right_name", "Name", TableValueType.TEXT),
            _column("seat_id", "Seat", TableValueType.TEXT),
        ],
        rows=[{"left_name": "A", "right_name": "B", "seat_id": "1"}],
    )

    with pytest.raises(UserFacingNodeError, match="ambiguous"):
        await _apply(items, None, label_column="Name")


async def test_override_must_match_the_existing_column_type() -> None:
    items = _items(
        [{"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0}],
        extra=[_column("count", "Count", TableValueType.INTEGER)],
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "edited",
                DECISION_PATCH_COL: {"count": "nope"},
            }
        ]
    )

    with pytest.raises(UserFacingNodeError, match="count"):
        await _apply(items, decisions)


async def test_override_column_id_must_be_a_table_column_id() -> None:
    items = _items(
        [{"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0}]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "edited",
                DECISION_PATCH_COL: {"  ": "x"},
            }
        ]
    )

    with pytest.raises(UserFacingNodeError, match="column id"):
        await _apply(items, decisions)


async def test_related_table_matches_within_key_and_preserves_manual_edits() -> None:
    items = _items([{"seat_id": "a", "name": "A"}, {"seat_id": "b", "name": "B"}])
    candidates = Table(
        columns=[
            TableColumn(id=k, title=k)
            for k in ("parent", "id", "name", "seat_id", "x", "y", "detail")
        ],
        rows=[
            {
                "parent": k,
                "id": 7,
                "name": k.upper() + "!",
                "seat_id": "unrelated",
                "x": 30,
                "y": 51,
                "detail": k,
            }
            for k in ("a", "b")
        ],
    )
    candidates.rows.append({**candidates.rows[1], "id": None})
    choices = _decisions(
        [
            {
                DECISION_KEY_COL: "b",
                DECISION_CANDIDATE_COL: "related:7",
                DECISION_PATCH_COL: {"name": "Edited"},
                DECISION_LON_COL: 31,
            },
            {DECISION_KEY_COL: "a", DECISION_CANDIDATE_COL: "7", DECISION_LAT_COL: 50},
        ]
    )
    result = await ApplyTableDecisionsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        _config(
            candidate_key_column="parent",
            candidate_id_column="id",
            candidate_lon_column="x",
            candidate_lat_column="y",
            lon_column="longitude",
            lat_column="latitude",
        ),
        ApplyTableDecisionsInput(items=items, candidates=candidates, decisions=choices),
    )
    a, b = result.resolved.rows
    assert a["name"] == "A" and a["detail"] is None and a["latitude"] == 50
    assert b["name"] == "Edited" and b["seat_id"] == "b" and b["detail"] == "b"
    assert (b["longitude"], b["latitude"]) == (31, 51)
    assert "parent" not in b


@pytest.mark.parametrize(
    ("ids", "message"),
    [
        (["gone", "gone"], "Duplicate candidate"),
        (["x"], "missing"),
        ([None], "missing"),
    ],
)
async def test_invalid_related_choice_cannot_silently_verify_another_row(
    ids: list[str | None], message: str
) -> None:
    candidates = Table(
        columns=[TableColumn(id=k, title=k) for k in ("seat_id", "candidate_id")],
        rows=[{"seat_id": "a", "candidate_id": identity} for identity in ids],
    )
    with pytest.raises(UserFacingNodeError, match=message):
        await ApplyTableDecisionsNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            _config(),
            ApplyTableDecisionsInput(
                items=_items([{"seat_id": "a"}]),
                candidates=candidates,
                decisions=_decisions(
                    [{DECISION_KEY_COL: "a", DECISION_CANDIDATE_COL: "related:gone"}]
                ),
            ),
        )
