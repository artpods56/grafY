"""Gold rows from ``table.apply_decisions@1`` score in ``eval.geo_points``."""

from uuid import UUID

from grafy_core.nodes import NodeExecutionContext
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_plugin_gis.evaluation.geo_distance_scorer import (
    GeoDistanceScorerConfig,
    GeodesicPointScorer,
)
from grafy_plugin_gis.evaluation.geo_points import (
    EvalGeoPointsConfig,
    EvalGeoPointsInput,
    EvalGeoPointsNode,
)
from grafy_workbench.table.decisions import (
    DECISION_KEY_COL,
    DECISION_LAT_COL,
    DECISION_LON_COL,
    DECISION_NOTE_COL,
    DECISION_STATUS_COL,
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
    ReviewEvidence,
)

_CONTEXT = NodeExecutionContext(workspace_id=UUID(int=1))


def _column(column_id: str, title: str, value_type: TableValueType) -> TableColumn:
    return TableColumn(id=column_id, title=title, value_type=value_type)


def _items() -> Table:
    columns = [
        _column("seat_id", "Seat", TableValueType.TEXT),
        _column("name", "Name", TableValueType.TEXT),
        _column("longitude", "Longitude", TableValueType.NUMBER),
        _column("latitude", "Latitude", TableValueType.NUMBER),
    ]
    rows: list[dict[str, TableValue]] = [
        {
            "seat_id": "alpha",
            "name": "Cafe",
            "longitude": 0.0,
            "latitude": 0.0,
        },
        {
            "seat_id": "beta",
            "name": "Rejected",
            "longitude": 1.0,
            "latitude": 1.0,
        },
        {
            "seat_id": "gamma",
            "name": "Waiting",
            "longitude": 2.0,
            "latitude": 2.0,
        },
    ]
    return Table(columns=columns, rows=rows)


def _decisions(evidence: ReviewEvidence) -> Table:
    columns = [
        _column("based_on_hash", "Hash", TableValueType.TEXT),
        _column(DECISION_KEY_COL, "Record key", TableValueType.TEXT),
        _column(DECISION_STATUS_COL, "Status", TableValueType.TEXT),
        _column(DECISION_LON_COL, "Longitude", TableValueType.NUMBER),
        _column(DECISION_LAT_COL, "Latitude", TableValueType.NUMBER),
        _column(DECISION_NOTE_COL, "Note", TableValueType.TEXT),
    ]
    rows: list[dict[str, TableValue]] = [
        {
            DECISION_KEY_COL: "alpha",
            "based_on_hash": evidence.snapshot("alpha"),
            DECISION_STATUS_COL: "manual_pin",
            DECISION_LON_COL: 25.0,
            DECISION_LAT_COL: 25.0,
            DECISION_NOTE_COL: "moved the pin",
        },
        {
            DECISION_KEY_COL: "beta",
            "based_on_hash": evidence.snapshot("beta"),
            DECISION_STATUS_COL: "rejected",
            DECISION_LON_COL: 30.0,
            DECISION_LAT_COL: 30.0,
            DECISION_NOTE_COL: "wrong place",
        },
    ]
    return Table(columns=columns, rows=rows)


def _predicted() -> Table:
    return Table(
        columns=[
            _column("seat_id", "Seat", TableValueType.TEXT),
            _column("name", "Name", TableValueType.TEXT),
            _column("longitude", "Longitude", TableValueType.NUMBER),
            _column("latitude", "Latitude", TableValueType.NUMBER),
        ],
        rows=[
            {
                "seat_id": "alpha",
                "name": "Cafe",
                "longitude": 0.0,
                "latitude": 0.0,
            }
        ],
    )


async def test_verified_decisions_are_reference_places_for_geo_points() -> None:
    items = _items()
    config = ApplyTableDecisionsConfig(
        key_column="seat_id",
        lon_column="longitude",
        lat_column="latitude",
    )
    applied = await ApplyTableDecisionsNode().run(
        _CONTEXT,
        config,
        ApplyTableDecisionsInput(
            items=items, decisions=_decisions(ReviewEvidence(config, items))
        ),
    )

    assert [row["seat_id"] for row in applied.decisions.rows] == ["alpha"]
    assert applied.decisions.rows[0]["longitude"] == 25.0
    assert applied.decisions.rows[0]["latitude"] == 25.0
    assert applied.decisions.rows[0][DECISION_STATUS_COL] == "manual_pin"

    scored = await EvalGeoPointsNode().run(
        _CONTEXT,
        EvalGeoPointsConfig(
            predicted_lon_column="longitude",
            predicted_lat_column="latitude",
            predicted_name_column="name",
            predicted_key_column="seat_id",
            reference_lon_column="longitude",
            reference_lat_column="latitude",
            reference_name_column="name",
            reference_key_column="seat_id",
        ),
        EvalGeoPointsInput(
            predicted=_predicted(),
            reference=applied.decisions,
            scorer=GeodesicPointScorer(GeoDistanceScorerConfig()),
        ),
    )

    assert scored.result.evaluator == "eval.geo_points"
    assert scored.result.metrics["f1"].value == 0.0
    assert [row["status"] for row in scored.matches.rows] == ["fp", "fn"]
    gold = next(row for row in scored.matches.rows if row["status"] == "fn")
    assert gold["gold_key"] == "alpha"
    assert gold["gold_name"] == "Cafe"
    assert gold["gold_longitude"] == 25.0
    assert gold["gold_latitude"] == 25.0
