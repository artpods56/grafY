"""``table.apply_decisions@1`` overlays a keyed decision table onto source rows."""

from uuid import uuid4

import pytest

from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy, PluginRegistry
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)
from grafy_workbench.table.plugin import TABLES
from grafy_workbench.table.decisions import (
    DECISION_CANDIDATE_COL,
    DECISION_CONTEXT_COL,
    DECISION_EVIDENCE_COL,
    DECISION_KEY_COL,
    DECISION_LAT_COL,
    DECISION_LON_COL,
    DECISION_NOTE_COL,
    DECISION_PATCH_COL,
    DECISION_STATUS_COL,
    UNVERIFIED_PROPOSAL_STATUSES,
    VERIFIED_DECISION_STATUSES,
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
    ApplyTableDecisionsOutput,
    ReviewEvidence,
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


def _decisions(
    rows: list[dict[str, TableValue]],
    *,
    extra: list[TableColumn] | None = None,
) -> Table:
    columns = [
        _column(DECISION_KEY_COL, "Record key", TableValueType.TEXT),
        _column(DECISION_STATUS_COL, "Status", TableValueType.TEXT),
        _column(DECISION_CANDIDATE_COL, "Candidate", TableValueType.TEXT),
        _column("picked_candidate_source", "Source", TableValueType.TEXT),
        _column(DECISION_LON_COL, "Longitude", TableValueType.NUMBER),
        _column(DECISION_LAT_COL, "Latitude", TableValueType.NUMBER),
        _column(DECISION_NOTE_COL, "Note", TableValueType.TEXT),
        _column(DECISION_PATCH_COL, "Overrides", TableValueType.JSON),
    ]
    if extra is not None:
        columns.extend(extra)
    normalized: list[dict[str, TableValue]] = []
    for row in rows:
        full: dict[str, TableValue] = {column.id: None for column in columns}
        full.update(row)
        normalized.append(full)
    return Table(columns=columns, rows=normalized)


_EVIDENCE_COLUMNS = [
    _column(DECISION_EVIDENCE_COL, "Evidence", TableValueType.JSON),
    _column(DECISION_CONTEXT_COL, "Inspection context", TableValueType.JSON),
]


def _config(**overrides: object) -> ApplyTableDecisionsConfig:
    raw: dict[str, object] = {"key_column": "seat_id"}
    raw.update(overrides)
    return ApplyTableDecisionsConfig.model_validate(raw)


async def _apply(
    items: Table,
    decisions: Table | None,
    candidates: Table | None = None,
    /,
    **overrides: object,
) -> ApplyTableDecisionsOutput:
    config = _config(**overrides)
    # By default, fixtures confirm the current inputs. Tests for changes
    # supply their own snapshot from the original run.
    if decisions and decisions.rows and "based_on_hash" not in decisions.rows[0]:
        evidence = ReviewEvidence(config, items, candidates)
        decisions = decisions.model_copy(deep=True)
        decisions.columns.append(_column("based_on_hash", "Hash", TableValueType.TEXT))
        for row in decisions.rows:
            key = row["record_key"]
            assert isinstance(key, str)
            chosen = (
                row.get("picked_candidate")
                if row.get("picked_candidate_source") == "related"
                else None
            )
            assert chosen is None or isinstance(chosen, str)
            row["based_on_hash"] = evidence.snapshot(key, chosen)
    return await ApplyTableDecisionsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        config,
        ApplyTableDecisionsInput(
            items=items, decisions=decisions, candidates=candidates
        ),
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
                "picked_candidate_source": "group",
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


async def test_unmatched_candidate_cannot_apply_a_correction() -> None:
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
                "picked_candidate_source": "group",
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
    assert row["longitude"] == 1.0
    assert row["latitude"] == 2.0
    assert row["decision_status"] == "stale"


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
    [
        None,
        _decisions([], extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)]),
    ],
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


async def test_duplicate_item_keys_require_groups() -> None:
    items = _items(
        [
            {"seat_id": "b", "name": "First b", "longitude": 1.0, "latitude": 1.0},
            {"seat_id": "a", "name": "Only a", "longitude": 2.0, "latitude": 2.0},
            {"seat_id": "b", "name": "Second b", "longitude": 3.0, "latitude": 3.0},
        ]
    )

    with pytest.raises(UserFacingNodeError, match="Duplicate key 'b'"):
        await _apply(items, None)
    result = await _apply(items, None, mode="candidate_groups")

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
                DECISION_STATUS_COL: "edited",
                DECISION_CANDIDATE_COL: "7",
                "picked_candidate_source": "related",
                DECISION_PATCH_COL: {"name": "Edited"},
                DECISION_LON_COL: 31,
            },
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "edited",
                DECISION_LAT_COL: 50,
            },
        ]
    )
    result = await _apply(
        items,
        choices,
        candidates,
        candidate_key_column="parent",
        candidate_id_column="id",
        candidate_lon_column="x",
        candidate_lat_column="y",
        lon_column="longitude",
        lat_column="latitude",
    )
    a, b = result.resolved.rows
    assert a["name"] == "A" and a["detail"] is None and a["latitude"] == 50
    assert b["name"] == "Edited" and b["seat_id"] == "b" and b["detail"] == "b"
    assert (b["longitude"], b["latitude"]) == (31, 51)
    assert "parent" not in b


# --- unverified agent proposals (proposed / handback) -------------------------


def test_status_allowlists_are_explicit() -> None:
    assert VERIFIED_DECISION_STATUSES == frozenset(
        {"approved", "picked", "manual_pin", "edited"}
    )
    assert UNVERIFIED_PROPOSAL_STATUSES == frozenset({"proposed", "handback"})
    assert not VERIFIED_DECISION_STATUSES & UNVERIFIED_PROPOSAL_STATUSES


@pytest.mark.parametrize("status", sorted(UNVERIFIED_PROPOSAL_STATUSES))
async def test_unverified_proposals_never_enter_gold_and_never_mutate_source(
    status: str,
) -> None:
    items = _items(
        [
            {"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0},
            {"seat_id": "b", "name": "Beta", "longitude": 3.0, "latitude": 4.0},
        ]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: status,
                DECISION_CANDIDATE_COL: "geonames",
                "picked_candidate_source": "group",
                DECISION_LON_COL: 11.0,
                DECISION_LAT_COL: 12.0,
                DECISION_NOTE_COL: "agent thinks so",
                DECISION_PATCH_COL: {"name": "Agent override", "longitude": 99.0},
                DECISION_EVIDENCE_COL: {"summary": "ocr page 3", "confidence": 0.9},
                DECISION_CONTEXT_COL: {"graph_id": "main", "view_id": "view-1"},
            },
            {
                DECISION_KEY_COL: "b",
                DECISION_STATUS_COL: status,
                DECISION_NOTE_COL: None,
            },
        ],
        extra=_EVIDENCE_COLUMNS,
    )

    result = await _apply(
        items,
        decisions,
        lon_column="longitude",
        lat_column="latitude",
    )

    resolved = _by_key(result.resolved)
    # The source row's own values stay intact; only status and note are set.
    assert resolved["a"]["name"] == "Alpha"
    assert resolved["a"]["longitude"] == 1.0
    assert resolved["a"]["latitude"] == 2.0
    assert resolved["a"][DECISION_STATUS_COL] == status
    assert resolved["a"][DECISION_NOTE_COL] == "agent thinks so"
    assert resolved["b"]["name"] == "Beta"
    assert resolved["b"]["longitude"] == 3.0
    assert resolved["b"][DECISION_STATUS_COL] == status
    assert resolved["b"][DECISION_NOTE_COL] is None
    # Evidence and inspection context never leak onto the resolved row.
    assert DECISION_EVIDENCE_COL not in resolved["a"]
    assert DECISION_CONTEXT_COL not in resolved["a"]
    # Verified gold stays empty: no unverified proposal is a decision.
    assert result.decisions.rows == []


@pytest.mark.parametrize("status", sorted(UNVERIFIED_PROPOSAL_STATUSES))
async def test_unverified_candidate_group_proposal_does_not_switch_base_row(
    status: str,
) -> None:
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
        ]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: status,
                DECISION_CANDIDATE_COL: "geonames",
                "picked_candidate_source": "group",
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

    [row] = result.resolved.rows
    assert row["name"] == "OCR name"
    assert row["source"] == "ocr"
    assert row["longitude"] == 1.0
    assert row["latitude"] == 2.0
    assert row[DECISION_STATUS_COL] == status
    assert result.decisions.rows == []


async def test_unverified_related_choice_is_not_applied_and_not_an_error() -> None:
    items = _items([{"seat_id": "a", "name": "A", "longitude": 1.0, "latitude": 2.0}])
    candidates = Table(
        columns=[
            TableColumn(id=k, title=k) for k in ("seat_id", "candidate_id", "name")
        ],
        rows=[{"seat_id": "a", "candidate_id": "c1", "name": "Candidate A"}],
    )
    # An unverified proposal stays unapplied even when its candidate is gone.
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "proposed",
                DECISION_CANDIDATE_COL: "gone",
                "picked_candidate_source": "related",
                "based_on_hash": "0" * 64,
                DECISION_PATCH_COL: {"name": "From candidate"},
            }
        ],
        extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)],
    )

    result = await ApplyTableDecisionsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        _config(
            candidate_key_column="seat_id",
            candidate_id_column="candidate_id",
            lon_column="longitude",
            lat_column="latitude",
        ),
        ApplyTableDecisionsInput(
            items=items, candidates=candidates, decisions=decisions
        ),
    )

    [row] = result.resolved.rows
    assert row["name"] == "A"
    assert row["longitude"] == 1.0
    assert row[DECISION_STATUS_COL] == "proposed"
    assert result.decisions.rows == []


async def test_mixed_queue_gold_holds_only_verified_rows() -> None:
    items = _items(
        [
            {"seat_id": "p", "name": "Proposed", "longitude": 1.0, "latitude": 2.0},
            {"seat_id": "h", "name": "Handback", "longitude": 3.0, "latitude": 4.0},
            {"seat_id": "v", "name": "Verified", "longitude": 5.0, "latitude": 6.0},
            {"seat_id": "r", "name": "Rejected", "longitude": 7.0, "latitude": 8.0},
            {"seat_id": "w", "name": "Waiting", "longitude": 9.0, "latitude": 10.0},
        ]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "p",
                DECISION_STATUS_COL: "proposed",
                DECISION_NOTE_COL: "agent proposal",
                DECISION_LON_COL: 91.0,
                DECISION_LAT_COL: 92.0,
                DECISION_PATCH_COL: {"name": "agent edit"},
            },
            {
                DECISION_KEY_COL: "h",
                DECISION_STATUS_COL: "handback",
                DECISION_NOTE_COL: "handed back",
                DECISION_LON_COL: 93.0,
                DECISION_PATCH_COL: {"name": "stale"},
            },
            {
                DECISION_KEY_COL: "v",
                DECISION_STATUS_COL: "approved",
                DECISION_NOTE_COL: "human",
                DECISION_LON_COL: 51.0,
                DECISION_LAT_COL: 52.0,
                DECISION_PATCH_COL: {"name": "human edit"},
            },
            {DECISION_KEY_COL: "r", DECISION_STATUS_COL: "rejected"},
        ]
    )

    result = await _apply(
        items, decisions, lon_column="longitude", lat_column="latitude"
    )

    resolved = _by_key(result.resolved)
    assert list(_by_key(result.decisions)) == ["v"]
    assert resolved["p"]["name"] == "Proposed"
    assert resolved["p"]["longitude"] == 1.0
    assert resolved["p"][DECISION_STATUS_COL] == "proposed"
    assert resolved["p"][DECISION_NOTE_COL] == "agent proposal"
    assert resolved["h"]["name"] == "Handback"
    assert resolved["h"]["longitude"] == 3.0
    assert resolved["h"][DECISION_STATUS_COL] == "handback"
    assert resolved["v"]["name"] == "human edit"
    assert resolved["v"]["longitude"] == 51.0
    assert resolved["v"]["latitude"] == 52.0
    assert resolved["r"][DECISION_STATUS_COL] == "rejected"
    assert resolved["w"][DECISION_STATUS_COL] == "pending"
    assert result.decisions.rows[0]["name"] == "human edit"


@pytest.mark.parametrize(
    "status", [*sorted(VERIFIED_DECISION_STATUSES - {"picked"}), "rejected", "pending"]
)
async def test_promoted_and_human_statuses_apply_exactly_as_before(
    status: str,
) -> None:
    items = _items(
        [{"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0}]
    )
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: status,
                DECISION_NOTE_COL: "note",
                DECISION_LON_COL: 11.0,
                DECISION_LAT_COL: 12.0,
                DECISION_PATCH_COL: {"name": "edited"},
            }
        ]
    )

    result = await _apply(
        items, decisions, lon_column="longitude", lat_column="latitude"
    )

    [row] = result.resolved.rows
    assert row["name"] == "edited"
    assert row["longitude"] == 11.0
    assert row["latitude"] == 12.0
    assert row[DECISION_STATUS_COL] == status
    if status in VERIFIED_DECISION_STATUSES:
        assert [r["seat_id"] for r in result.decisions.rows] == ["a"]
    else:
        assert result.decisions.rows == []


async def test_unverified_proposal_note_is_still_validated() -> None:
    items = _items([{"seat_id": "a", "name": "Alpha"}])
    # The note column is untyped here so the raw non-text value reaches the node.
    decisions = Table(
        columns=[
            _column(DECISION_KEY_COL, "Record key", TableValueType.TEXT),
            _column(DECISION_STATUS_COL, "Status", TableValueType.TEXT),
            _column(DECISION_NOTE_COL, "Note", TableValueType.UNKNOWN),
        ],
        rows=[
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "handback",
                DECISION_NOTE_COL: 42,
            }
        ],
    )

    with pytest.raises(UserFacingNodeError, match="note must be text"):
        await _apply(items, decisions)


async def test_promoted_proposal_applies_cleanly_after_handback() -> None:
    """proposed -> handback -> approved: the last, human status wins."""
    items = _items(
        [{"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0}]
    )
    for status, name, lon in (
        ("proposed", "Alpha", 1.0),
        ("handback", "Alpha", 1.0),
        ("approved", "Human pick", 31.0),
    ):
        decisions = _decisions(
            [
                {
                    DECISION_KEY_COL: "a",
                    DECISION_STATUS_COL: status,
                    DECISION_NOTE_COL: f"via {status}",
                    DECISION_LON_COL: 31.0,
                    DECISION_PATCH_COL: {"name": "Human pick"},
                }
            ]
        )
        result = await _apply(
            items, decisions, lon_column="longitude", lat_column="latitude"
        )
        [row] = result.resolved.rows
        assert row[DECISION_STATUS_COL] == status
        if status == "approved":
            assert row["name"] == "Human pick"
            assert row["longitude"] == 31.0
            assert [r["seat_id"] for r in result.decisions.rows] == ["a"]
        else:
            assert row["name"] == name
            assert row["longitude"] == lon
            assert result.decisions.rows == []


@pytest.mark.parametrize("blank", [None, ""])
async def test_blank_review_snapshot_cannot_verify_a_new_row(blank: str | None) -> None:
    items = _items([{"seat_id": "a", "name": "Now"}])
    saved = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "approved",
                "based_on_hash": blank,
            }
        ],
        extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)],
    )
    with pytest.raises(UserFacingNodeError, match="based_on_hash"):
        await _apply(items, saved)


@pytest.mark.parametrize(
    "status", ["approved", "rejected", "picked", "edited", "manual_pin"]
)
async def test_stale_group_keeps_note_without_applying_a_pick_patch_or_rejection(
    status: str,
) -> None:
    items = _items(
        [
            {"seat_id": "a", "source": "ocr", "name": "Now"},
            {"seat_id": "a", "source": "geo", "name": "Other"},
        ]
    )
    saved = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: status,
                DECISION_CANDIDATE_COL: "geo",
                "picked_candidate_source": "group",
                DECISION_LON_COL: 32,
                DECISION_LAT_COL: 54,
                DECISION_PATCH_COL: {"name": "Previous"},
                DECISION_NOTE_COL: "Saved",
                "based_on_hash": "0" * 64,
            }
        ],
        extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)],
    )
    output = await _apply(
        items,
        saved,
        mode="candidate_groups",
        candidate_source_column="source",
        lon_column="longitude",
        lat_column="latitude",
        drop_rejected=True,
    )
    assert output.decisions.rows == []
    assert output.resolved.rows == [
        {**items.rows[0], DECISION_STATUS_COL: "stale", DECISION_NOTE_COL: "Saved"}
    ]


@pytest.mark.parametrize(
    "change", ["none", "replaced", "missing", "ambiguous", "ordinal", "coordinate"]
)
async def test_review_of_related_candidate_covers_the_selected_row(change: str) -> None:
    items = _items([{"seat_id": "a", "name": "First"}])
    candidate: dict[str, TableValue] = {
        "seat_id": "a",
        "candidate_id": "related:7",
        "name": "Picked",
        "match_id": 1,
        "longitude": 5.0,
    }
    config = _config(
        ignored_candidate_columns=["match_id"],
        lon_column="longitude",
        lat_column="latitude",
    )
    columns = [TableColumn(id=k, title=k) for k in candidate]
    original = ReviewEvidence(config, items, Table(columns=columns, rows=[candidate]))
    saved = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "picked",
                DECISION_CANDIDATE_COL: "related:7",
                "picked_candidate_source": "related",
                "based_on_hash": original.snapshot("a", "related:7"),
            }
        ],
        extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)],
    )
    rows = [candidate]
    if change == "ordinal":
        rows = [{**candidate, "match_id": 2}]
    if change == "coordinate":
        rows = [{**candidate, "longitude": 6.0}]
    if change == "replaced":
        rows = [{**candidate, "name": "New"}]
    if change == "missing":
        rows = []
    if change == "ambiguous":
        rows = [candidate, candidate]
    candidates = Table(columns=columns, rows=rows)
    output = await ApplyTableDecisionsNode().run(
        NodeExecutionContext(workspace_id=uuid4()),
        config,
        ApplyTableDecisionsInput(items=items, candidates=candidates, decisions=saved),
    )
    [row] = output.resolved.rows
    if change in {"none", "ordinal"}:
        assert row["name"] == "Picked"
        assert output.decisions.rows == [row]
    else:
        assert row["name"] == "First"
        assert row[DECISION_STATUS_COL] == "stale"
        assert output.decisions.rows == []


def test_snapshot_canonicalizes_column_references_but_preserves_group_order() -> None:
    items = _items(
        [
            {"seat_id": "a", "source": "ocr", "name": "First", "latitude": 1},
            {"seat_id": "a", "source": "geo", "name": "Second", "latitude": 2},
        ]
    )
    ids = _config(mode="candidate_groups", ignored_item_columns=["source", "name"])
    titles = _config(
        mode="candidate_groups",
        key_column="Seat",
        ignored_item_columns=["Name", "Source", "Name"],
    )
    initial = ReviewEvidence(ids, items).snapshot("a")
    assert ReviewEvidence(titles, items).snapshot("a") == initial
    items.rows.reverse()
    assert ReviewEvidence(ids, items).snapshot("a") != initial


@pytest.mark.parametrize("change", ["mapping", "exclusions", "mode"])
async def test_changed_evidence_policy_stales_unchanged_rows(change: str) -> None:
    items = _items([{"seat_id": "a", "name": "First", "longitude": 3, "latitude": 3}])
    config = _config(lon_column="longitude", lat_column="latitude")
    saved = _decisions(
        [
            {
                "record_key": "a",
                "decision_status": "approved",
                "based_on_hash": ReviewEvidence(config, items).snapshot("a"),
            }
        ],
        extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)],
    )
    if change == "mapping":
        config = _config(lon_column="latitude", lat_column="longitude")
    elif change == "exclusions":
        config = config.model_copy(update={"ignored_item_columns": ["source"]})
    else:
        config = config.model_copy(update={"mode": "candidate_groups"})
    result = await _apply(items, saved, **config.model_dump())
    assert result.resolved.rows[0]["decision_status"] == "stale"
    assert result.decisions.rows == []


@pytest.mark.parametrize("column", ["Seat", "source", "Longitude", "latitude"])
def test_cannot_ignore_item_key_group_source_or_point(column: str) -> None:
    items = _items([{"seat_id": "a"}])
    config = _config(
        candidate_source_column="Source",
        lon_column="longitude",
        lat_column="Latitude",
        ignored_item_columns=[column],
    )
    with pytest.raises(UserFacingNodeError, match="protected"):
        ReviewEvidence(config, items)


@pytest.mark.parametrize("column", ["Seat", "source", "Longitude", "latitude"])
def test_cannot_ignore_related_join_identity_or_point(column: str) -> None:
    items = _items([{"seat_id": "a"}])
    candidates = _items([{"seat_id": "a", "source": "c1"}])
    config = _config(
        candidate_key_column="Seat",
        candidate_id_column="Source",
        candidate_lon_column="longitude",
        candidate_lat_column="Latitude",
        ignored_candidate_columns=[column],
    )
    with pytest.raises(UserFacingNodeError, match="protected"):
        ReviewEvidence(config, items, candidates)


@pytest.mark.parametrize("port", ["item", "candidate"])
async def test_cannot_ignore_overridden_columns(port: str) -> None:
    items = _items([{"seat_id": "a"}])
    choices = _decisions(
        [
            {
                "record_key": "a",
                "decision_status": "edited",
                "field_overrides": {"name": "Jane"},
            }
        ]
    )
    with pytest.raises(UserFacingNodeError, match="overridden"):
        await _apply(
            items,
            choices,
            items,
            candidate_id_column="source",
            **{f"ignored_{port}_columns": ["Name"]},
        )


@pytest.mark.parametrize("source", ["group", "related"])
async def test_identical_prefixed_ids_select_the_requested_source(source: str) -> None:
    identity = "related:" + "a" * 247
    items = _items(
        [
            {"seat_id": "a", "source": "first", "name": "Original"},
            {"seat_id": "a", "source": identity, "name": "group"},
        ]
    )
    candidates = _items([{"seat_id": "a", "source": identity, "name": "related"}])
    saved = _decisions(
        [
            {
                "record_key": "a",
                "decision_status": "picked",
                "picked_candidate": identity,
                "picked_candidate_source": source,
            }
        ]
    )
    result = await _apply(
        items,
        saved,
        candidates,
        mode="candidate_groups",
        candidate_source_column="source",
        candidate_id_column="source",
    )
    assert result.decisions.rows[0]["name"] == source


@pytest.mark.parametrize("lat", [None, "longitude", "seat_id"])
async def test_manual_pin_requires_distinct_editable_point_columns(
    lat: str | None,
) -> None:
    items = _items([{"seat_id": "a"}])
    saved = _decisions(
        [
            {
                "record_key": "a",
                "decision_status": "manual_pin",
                "decision_lon": 1,
                "decision_lat": 2,
            }
        ]
    )
    result = await _apply(items, saved, lon_column="longitude", lat_column=lat)
    assert result.resolved.rows[0]["decision_status"] == "stale"
    assert result.decisions.rows == []


async def test_decision_without_snapshot_column_is_invalid() -> None:
    with pytest.raises(UserFacingNodeError, match="based_on_hash"):
        await ApplyTableDecisionsNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            _config(),
            ApplyTableDecisionsInput(
                items=_items([{"seat_id": "a"}]),
                decisions=_decisions(
                    [{"record_key": "a", "decision_status": "approved"}]
                ),
            ),
        )


@pytest.mark.parametrize("column", ["record_key", "decision_status", "based_on_hash"])
async def test_even_an_empty_decision_table_requires_the_contract(column: str) -> None:
    schema = _decisions(
        [], extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)]
    )
    incomplete = Table(columns=[c for c in schema.columns if c.id != column], rows=[])
    with pytest.raises(UserFacingNodeError, match=column):
        await _apply(_items([{"seat_id": "a"}]), incomplete)


@pytest.mark.parametrize("column", ["record_key", "decision_status"])
async def test_incomplete_decision_cannot_silently_disappear_or_verify(
    column: str,
) -> None:
    items = _items([{"seat_id": "a"}])
    row: dict[str, TableValue] = {
        "record_key": "a",
        "decision_status": "approved",
        "based_on_hash": ReviewEvidence(_config(), items).snapshot("a"),
    }
    row[column] = " "
    decisions = _decisions(
        [row], extra=[_column("based_on_hash", "Hash", TableValueType.TEXT)]
    )
    with pytest.raises(UserFacingNodeError, match=column):
        await _apply(items, decisions)


def test_numeric_candidate_ids_preserve_exact_keys_on_both_ports() -> None:
    table = Table(
        columns=[
            _column("key", "Key", TableValueType.NUMBER),
            _column("id", "ID", TableValueType.INTEGER),
        ],
        rows=[{"key": 1e-7, "id": 9007199254740993}],
    )
    config = _config(
        key_column="key",
        mode="candidate_groups",
        candidate_source_column="id",
        candidate_id_column="id",
    )
    evidence = ReviewEvidence(config, table, table)
    assert evidence.item_keys == ["1e-07"]
    assert evidence.group_candidate_ids == ["9007199254740993"]
    assert evidence.related_candidate_keys == [("1e-07", "9007199254740993")]
    assert evidence.group_index("1e-07", "9007199254740993") == 0
    assert evidence.snapshot("1e-07", "9007199254740993") != evidence.snapshot("1e-07")


# --- one typed coordinate source (#600) ---------------------------------------

_POINT_CONFIG: dict[str, object] = {
    "lon_column": "longitude",
    "lat_column": "latitude",
}


def _typed_items(
    value_type: TableValueType, lon: TableValue = None, lat: TableValue = None
) -> Table:
    return Table(
        columns=[
            _column("seat_id", "Seat", TableValueType.TEXT),
            _column("longitude", "Longitude", value_type),
            _column("latitude", "Latitude", value_type),
        ],
        rows=[{"seat_id": "a", "longitude": lon, "latitude": lat}],
    )


def _related_candidates(cells: dict[str, TableValue]) -> Table:
    row: dict[str, TableValue] = {"seat_id": "a", "candidate_id": "c1", **cells}
    return Table(columns=[TableColumn(id=k, title=k) for k in row], rows=[row])


def _related_pick(**cells: TableValue) -> Table:
    return _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "picked",
                DECISION_CANDIDATE_COL: "c1",
                "picked_candidate_source": "related",
                **cells,
            }
        ]
    )


@pytest.mark.parametrize(
    ("value_type", "point", "expected"),
    [
        (TableValueType.INTEGER, (21.0, -7.0), (21, -7)),
        (TableValueType.NUMBER, (21.5, -7.25), (21.5, -7.25)),
        (TableValueType.DECIMAL, (21.5, 1e-07), ("21.5", "0.0000001")),
        (TableValueType.TEXT, (-21.5, 1e-07), ("-21.5", "0.0000001")),
    ],
)
async def test_point_is_written_as_the_item_column_type(
    value_type: TableValueType,
    point: tuple[float, float],
    expected: tuple[TableValue, TableValue],
) -> None:
    items = _typed_items(value_type)
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "manual_pin",
                DECISION_LON_COL: point[0],
                DECISION_LAT_COL: point[1],
            }
        ]
    )

    result = await _apply(items, decisions, **_POINT_CONFIG)

    [row] = result.resolved.rows
    written = (row["longitude"], row["latitude"])
    assert written == expected
    assert [type(value) for value in written] == [type(value) for value in expected]


@pytest.mark.parametrize("value_type", [TableValueType.DECIMAL, TableValueType.TEXT])
@pytest.mark.parametrize(
    ("point", "expected"),
    [
        ((5.0, -7.5), ("5.00", "-7.50")),
        ((6.0, -8.5), ("6", "-8.5")),
    ],
)
async def test_unmoved_coordinate_cell_keeps_its_scale(
    value_type: TableValueType,
    point: tuple[float, float],
    expected: tuple[str, str],
) -> None:
    items = _typed_items(value_type, "5.00", "-7.50")
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "manual_pin",
                DECISION_LON_COL: point[0],
                DECISION_LAT_COL: point[1],
            }
        ]
    )

    result = await _apply(items, decisions, **_POINT_CONFIG)

    [row] = result.resolved.rows
    assert (row["longitude"], row["latitude"]) == expected


async def test_old_decision_with_a_point_and_a_coordinate_cell_uses_the_point() -> None:
    items = _typed_items(TableValueType.DECIMAL, "1", "2")
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "edited",
                DECISION_PATCH_COL: {"longitude": "99", "latitude": "88"},
                DECISION_LON_COL: 11.5,
                DECISION_LAT_COL: 12.5,
            }
        ]
    )

    result = await _apply(items, decisions, **_POINT_CONFIG)

    [row] = result.resolved.rows
    assert (row["longitude"], row["latitude"]) == ("11.5", "12.5")


@pytest.mark.parametrize("mapped", [False, True], ids=["same_id", "mapped"])
@pytest.mark.parametrize("absent", [False, True], ids=["null_cell", "no_column"])
@pytest.mark.parametrize(
    "missing",
    [("longitude",), ("latitude",), ("longitude", "latitude")],
    ids=["lon", "lat", "both"],
)
async def test_related_pick_never_borrows_the_item_coordinate(
    mapped: bool, absent: bool, missing: tuple[str, ...]
) -> None:
    items = _typed_items(TableValueType.NUMBER, 1.0, 2.0)
    sources = (
        {"longitude": "x", "latitude": "y"}
        if mapped
        else {"longitude": "longitude", "latitude": "latitude"}
    )
    found: dict[str, TableValue] = {"longitude": 30.5, "latitude": 54.5}
    cells: dict[str, TableValue] = {}
    config = dict(_POINT_CONFIG)
    for item_column, source in sources.items():
        if item_column in missing and absent:
            continue
        cells[source] = None if item_column in missing else found[item_column]
        if mapped:
            key = "candidate_lon_column" if source == "x" else "candidate_lat_column"
            config[key] = source

    result = await _apply(items, _related_pick(), _related_candidates(cells), **config)

    [row] = result.resolved.rows
    assert row[DECISION_STATUS_COL] == "picked"
    assert {column: row[column] for column in found} == {
        column: None if column in missing else value for column, value in found.items()
    }


@pytest.mark.parametrize(
    ("value_type", "cell", "expected"),
    [
        (TableValueType.INTEGER, 30, 30),
        (TableValueType.INTEGER, 30.0, 30),
        (TableValueType.NUMBER, 30, 30),
        (TableValueType.DECIMAL, 30.5, "30.5"),
        (TableValueType.DECIMAL, "30.50", "30.50"),
        (TableValueType.TEXT, 30, "30"),
        (TableValueType.NUMBER, "5.1", 5.1),
        (TableValueType.NUMBER, " 5 ", 5.0),
        (TableValueType.INTEGER, "5", 5),
        (TableValueType.INTEGER, "5.0", 5),
        (TableValueType.INTEGER, "9007199254740993", 9007199254740993),
        pytest.param(TableValueType.INTEGER, 10**400, 10**400, id="huge-integer"),
        pytest.param(TableValueType.NUMBER, 10**400, 10**400, id="huge-number"),
        pytest.param(TableValueType.DECIMAL, 10**400, str(10**400), id="huge-decimal"),
    ],
)
async def test_related_coordinate_is_written_as_the_item_column_type(
    value_type: TableValueType, cell: TableValue, expected: TableValue
) -> None:
    items = _typed_items(value_type)
    candidates = _related_candidates({"longitude": cell, "latitude": cell})

    result = await _apply(items, _related_pick(), candidates, **_POINT_CONFIG)

    [row] = result.resolved.rows
    assert (row["longitude"], row["latitude"]) == (expected, expected)
    assert type(row["longitude"]) is type(expected)


async def test_coordinate_cell_edit_replaces_an_unfit_related_coordinate() -> None:
    items = _typed_items(TableValueType.INTEGER, 1, 2)
    candidates = _related_candidates({"longitude": 30.5, "latitude": 54})
    edited: dict[str, TableValue] = {"longitude": 31}
    decisions = _related_pick(**{DECISION_PATCH_COL: edited})

    result = await _apply(items, decisions, candidates, **_POINT_CONFIG)

    [row] = result.resolved.rows
    assert (row["longitude"], row["latitude"]) == (31, 54)


@pytest.mark.parametrize("column", ["longitude", "latitude"])
async def test_fractional_point_cannot_enter_an_integer_column(column: str) -> None:
    items = _typed_items(TableValueType.INTEGER, 1, 2)
    point = {"longitude": 3.0, "latitude": 4.0, column: 4.5}
    decisions = _decisions(
        [
            {
                DECISION_KEY_COL: "a",
                DECISION_STATUS_COL: "manual_pin",
                DECISION_LON_COL: point["longitude"],
                DECISION_LAT_COL: point["latitude"],
            }
        ]
    )

    with pytest.raises(UserFacingNodeError) as failure:
        await _apply(items, decisions, **_POINT_CONFIG)

    message = str(failure.value)
    assert f"integer column '{column}'" in message
    assert "record 'a'" in message


@pytest.mark.parametrize(
    ("value_type", "cell"),
    [
        (TableValueType.INTEGER, 30.5),
        (TableValueType.INTEGER, "30.5"),
        (TableValueType.INTEGER, "not-a-number"),
        (TableValueType.INTEGER, "NaN"),
        (TableValueType.INTEGER, "1e500"),
        (TableValueType.INTEGER, True),
        (TableValueType.NUMBER, "abc"),
        (TableValueType.NUMBER, ""),
        (TableValueType.NUMBER, "Infinity"),
        (TableValueType.NUMBER, "1e500"),
        (TableValueType.NUMBER, True),
        (TableValueType.DECIMAL, "abc"),
        (TableValueType.DECIMAL, True),
    ],
)
async def test_unfit_related_coordinate_names_the_record_and_column(
    value_type: TableValueType, cell: TableValue
) -> None:
    items = _typed_items(value_type)
    candidates = _related_candidates({"longitude": cell, "latitude": None})

    with pytest.raises(UserFacingNodeError) as failure:
        await _apply(items, _related_pick(), candidates, **_POINT_CONFIG)

    message = str(failure.value)
    assert f"{value_type.value} column 'longitude'" in message
    assert "record 'a'" in message
