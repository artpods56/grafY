import math
from typing import cast
from uuid import UUID

import pytest
from grafy_core.artifacts import JsonObject
from grafy_core.contracts.eval import GeoPointRecord
from grafy_core.contracts.metrics import (
    PrCountsAggregable,
    RatioAggregable,
)
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_core.artifacts import NodeInput
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_core.spatial.contracts import GeoFeatureCollection
from grafy_plugin_gis.evaluation.geo_distance_scorer import (
    GeoDistanceScorerConfig,
    GeodesicPointScorer,
    GeodesicPointScorerNode,
)
from grafy_plugin_gis.evaluation.geo_points import (
    EvalGeoPointsConfig,
    EvalGeoPointsInput,
    EvalGeoPointsNode,
)
from grafy_workbench.eval.nodes import (
    AggregateEvalConfig,
    AggregateEvalInput,
    AggregateEvalNode,
)
from pyproj import Geod

_CONTEXT = NodeExecutionContext(workspace_id=UUID(int=1))
_GEOD = Geod(ellps="WGS84")


def _close(
    actual: object, expected: float, *, rel: float = 1e-9, abs_tol: float = 0.0
) -> bool:
    if isinstance(actual, bool) or not isinstance(actual, int | float):
        return False
    return math.isclose(float(actual), expected, rel_tol=rel, abs_tol=abs_tol)


def _properties(feature: JsonObject) -> dict[str, object]:
    properties = feature.get("properties")
    assert isinstance(properties, dict)
    return cast(dict[str, object], properties)


def _coordinates(feature: JsonObject) -> list[object]:
    geometry = feature.get("geometry")
    assert isinstance(geometry, dict)
    coordinates = cast(dict[str, object], geometry).get("coordinates")
    assert isinstance(coordinates, list)
    return cast(list[object], coordinates)


def _move(
    lon: float, lat: float, kilometers: float, azimuth: float
) -> tuple[float, float]:
    moved_lon, moved_lat, _back_azimuth = _GEOD.fwd(
        lon, lat, azimuth, kilometers * 1000.0
    )
    return float(moved_lon), float(moved_lat)


def _pin(key: str, lon: float, lat: float, name: str | None = None) -> GeoPointRecord:
    return GeoPointRecord(key=key, name=name, longitude=lon, latitude=lat)


def _places_table(
    rows: list[tuple[float | None, float | None]],
    *,
    names: list[str | None] | None = None,
    keys: list[str] | None = None,
    include_lon: bool = True,
    name_column: str | None = None,
) -> Table:
    columns: list[TableColumn] = []
    if include_lon:
        columns.append(
            TableColumn(
                id="longitude", title="Longitude", value_type=TableValueType.NUMBER
            )
        )
    columns.append(
        TableColumn(id="latitude", title="Latitude", value_type=TableValueType.NUMBER)
    )
    if name_column is not None:
        columns.append(
            TableColumn(
                id=name_column, title=name_column, value_type=TableValueType.TEXT
            )
        )
    if keys is not None:
        columns.append(
            TableColumn(id="key", title="Key", value_type=TableValueType.TEXT)
        )
    table_rows: list[dict[str, TableValue]] = []
    for index, (lon, lat) in enumerate(rows):
        row: dict[str, TableValue] = {"latitude": lat}
        if include_lon:
            row["longitude"] = lon
        if name_column is not None:
            row[name_column] = None if names is None else names[index]
        if keys is not None:
            row["key"] = keys[index]
        table_rows.append(row)
    return Table(columns=columns, rows=table_rows)


def _point_features(
    points: list[tuple[float, float, str | None, str | None]],
    *,
    name_field: str = "name",
) -> GeoFeatureCollection:
    features: list[JsonObject] = []
    for lon, lat, name, key in points:
        properties: JsonObject = {}
        if name is not None:
            properties[name_field] = name
        if key is not None:
            properties["key"] = key
        feature: JsonObject = {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
            "properties": properties,
        }
        if key is not None:
            feature["id"] = key
        features.append(feature)
    return GeoFeatureCollection.from_features(features, "test")


def _scorer(**overrides: object) -> GeodesicPointScorer:
    return GeodesicPointScorer(
        GeoDistanceScorerConfig.model_validate({"tolerance_km": 5.0, **overrides})
    )


async def test_geodesic_distance_uses_wgs84_and_the_tolerance() -> None:
    expected_km = float(_GEOD.inv(0.0, 0.0, 0.0, 1.0)[2]) / 1000.0
    degree = await _scorer().score([_pin("p", 0.0, 0.0)], [_pin("g", 0.0, 1.0)])
    inside_lon, inside_lat = _move(0.0, 0.0, 4.0, 90.0)
    inside = await _scorer().score(
        [_pin("p", inside_lon, inside_lat, "Cafe")],
        [_pin("g", 0.0, 0.0, "Cafe")],
    )
    same = await _scorer().score(
        [_pin("p", 0.0, 0.0)],
        [_pin("g", 0.0, 0.0)],
    )

    assert _close(expected_km, 111.19, abs_tol=1.0)
    assert degree.metrics["f1"].value == 0.0
    assert [match.status for match in degree.matches] == ["fp", "fn"]
    assert _close(degree.matches[0].distance_km, expected_km)
    assert degree.matches[1].distance_km is None
    assert degree.error_summary == "0 matched <= 5 km, 1 wrong, 1 missed"
    assert inside.metrics["f1"].value == 1.0
    assert inside.matches[0].status == "tp"
    assert _close(inside.matches[0].distance_km, 4.0, rel=1e-6)
    assert inside.matches[0].name_matched is True
    assert inside.error_summary is None
    assert same.matches[0].distance_km == 0.0
    assert same.aggregables["pr"] == PrCountsAggregable(tp=1, fp=0, fn=0)


async def test_optimal_matching_keeps_more_pairs_than_greedy() -> None:
    g1 = _move(0.0, 0.0, 6.0, 90.0)
    p1 = _move(0.0, 0.0, 1.0, 90.0)
    p0 = _move(0.0, 0.0, 4.0, 270.0)
    predicted = [_pin("p0", *p0), _pin("p1", *p1)]
    reference = [_pin("g0", 0.0, 0.0), _pin("g1", *g1)]
    optimal = await _scorer(tolerance_km=5.1, matching="optimal").score(
        predicted, reference
    )
    greedy = await _scorer(tolerance_km=5.1, matching="greedy").score(
        predicted, reference
    )

    assert optimal.aggregables["pr"] == PrCountsAggregable(tp=2, fp=0, fn=0)
    assert {(match.pred_key, match.gold_key) for match in optimal.matches} == {
        ("p0", "g0"),
        ("p1", "g1"),
    }
    assert greedy.aggregables["pr"] == PrCountsAggregable(tp=1, fp=1, fn=1)
    assert [
        (match.pred_key, match.gold_key)
        for match in greedy.matches
        if match.status == "tp"
    ] == [("p1", "g0")]


async def test_optimal_matching_prefers_the_shorter_total_distance() -> None:
    a1 = _move(0.0, 0.0, 1.0, 90.0)
    b2 = _move(0.0, 0.0, 3.0, 90.0)
    a2 = _move(0.0, 0.0, 2.0, 270.0)
    predicted = [_pin("a1", *a1), _pin("a2", *a2)]
    reference = [_pin("b1", 0.0, 0.0), _pin("b2", *b2)]
    optimal = await _scorer(tolerance_km=6.0, matching="optimal").score(
        predicted, reference
    )
    greedy = await _scorer(tolerance_km=6.0, matching="greedy").score(
        predicted, reference
    )

    assert optimal.metrics["f1"].value == 1.0
    assert greedy.metrics["f1"].value == 1.0
    assert _close(optimal.metrics["mean_error_km"].value, 2.0, rel=1e-6)
    assert _close(greedy.metrics["mean_error_km"].value, 3.0, rel=1e-6)
    assert {(match.pred_key, match.gold_key) for match in optimal.matches} == {
        ("a1", "b2"),
        ("a2", "b1"),
    }
    assert {(match.pred_key, match.gold_key) for match in greedy.matches} == {
        ("a1", "b1"),
        ("a2", "b2"),
    }


async def test_name_match_is_casefold_and_can_be_case_sensitive() -> None:
    near = _move(0.0, 0.0, 1.0, 0.0)
    predicted = [_pin("p", *near, " Paris ")]
    reference = [_pin("g", 0.0, 0.0, "paris")]
    folded = await _scorer(require_name_match=True).score(predicted, reference)
    sensitive = await _scorer(require_name_match=True, case_sensitive_names=True).score(
        predicted, reference
    )
    blank = await _scorer(require_name_match=True).score(
        [_pin("p", *near, "   ")],
        reference,
    )
    ignored = await _scorer().score(
        [_pin("p", *near, "Paris")],
        [_pin("g", 0.0, 0.0, "Lyon")],
    )

    assert folded.aggregables["pr"] == PrCountsAggregable(tp=1, fp=0, fn=0)
    assert folded.matches[0].name_matched is True
    assert sensitive.aggregables["pr"] == PrCountsAggregable(tp=0, fp=1, fn=1)
    assert blank.aggregables["pr"] == PrCountsAggregable(tp=0, fp=1, fn=1)
    assert ignored.aggregables["pr"] == PrCountsAggregable(tp=1, fp=0, fn=0)
    assert ignored.matches[0].name_matched is False


async def test_empty_predictions_and_references_are_defined() -> None:
    both_empty = await _scorer().score([], [])
    no_predictions = await _scorer().score([], [_pin("g", 1.0, 2.0, "Gold")])
    no_reference = await _scorer().score([_pin("p", 3.0, 4.0, "Pred")], [])

    assert (
        both_empty.metrics["precision"].value,
        both_empty.metrics["recall"].value,
        both_empty.metrics["f1"].value,
    ) == (1.0, 1.0, 1.0)
    assert both_empty.matches == []
    assert both_empty.error_summary is None
    assert both_empty.metrics["mean_error_km"].value == 0.0
    assert no_predictions.aggregables["pr"] == PrCountsAggregable(tp=0, fp=0, fn=1)
    assert no_predictions.metrics["precision"].value == 0.0
    assert no_predictions.metrics["recall"].value == 0.0
    assert no_predictions.matches[0].status == "fn"
    assert no_predictions.matches[0].gold_key == "g"
    assert no_predictions.matches[0].pred_key is None
    assert no_reference.aggregables["pr"] == PrCountsAggregable(tp=0, fp=1, fn=0)
    assert no_reference.matches[0].status == "fp"
    assert no_reference.matches[0].distance_km is None
    assert no_reference.matches[0].pred_longitude == 3.0
    ratio = no_predictions.aggregables["mean_error_km"]
    assert isinstance(ratio, RatioAggregable)
    assert ratio.denominator == 0.0
    assert ratio.direction == "lower_is_better"


def test_provider_node_has_one_service_output() -> None:
    ports = GeodesicPointScorerNode.output_contract.ports
    assert GeodesicPointScorerNode.input_contract.ports == {}
    assert list(ports) == ["scorer"]
    assert ports["scorer"].kind == "service"
    assert ports["scorer"].service_contracts == (
        ServiceContractKey("eval.geo_point_scorer", 1),
    )
    assert GeodesicPointScorerNode.__dict__["__doc__"]
    assert EvalGeoPointsNode.__dict__["__doc__"]


async def test_provider_node_returns_the_configured_scorer() -> None:
    output = await GeodesicPointScorerNode().run(
        _CONTEXT,
        GeoDistanceScorerConfig(tolerance_km=2.0),
        NodeInput(),
    )
    score = await output.scorer.score([], [])

    assert score.scorer_name == "eval.scorer.geo_distance@1"
    assert score.primary_metric == "f1"
    assert score.metrics["f1"].value == 1.0


async def _evaluate(
    predicted: GeoFeatureCollection | Table,
    reference: GeoFeatureCollection | Table,
    **config: object,
):
    return await EvalGeoPointsNode().run(
        _CONTEXT,
        EvalGeoPointsConfig.model_validate(config),
        EvalGeoPointsInput(
            predicted=predicted,
            reference=reference,
            scorer=GeodesicPointScorer(GeoDistanceScorerConfig()),
        ),
    )


@pytest.mark.parametrize("kind", ["table", "features", "mixed"])
async def test_eval_accepts_tables_and_feature_collections(kind: str) -> None:
    if kind == "table":
        predicted: GeoFeatureCollection | Table = _places_table(
            [(0.0, 0.0)], keys=["pred-1"]
        )
        reference: GeoFeatureCollection | Table = _places_table(
            [(0.0, 0.0)], keys=["gold-1"]
        )
        config = {
            "predicted_key_column": "key",
            "reference_key_column": "key",
            "item_key": "sheet",
            "item_label": "Sheet",
        }
    elif kind == "features":
        predicted = _point_features([(0.0, 0.0, "Cafe", "pred-1")])
        reference = _point_features([(0.0, 0.0, "Cafe", "gold-1")])
        config = {"reference_key_column": "key", "predicted_key_column": "key"}
    else:
        predicted = _places_table([(0.0, 0.0)], names=["Cafe"], name_column="text")
        reference = _point_features([(0.0, 0.0, "Cafe", "gold-1")])
        config = {"reference_key_column": "key", "item_key": "mixed"}
    output = await _evaluate(predicted, reference, **config)

    assert output.result.evaluator == "eval.geo_points"
    assert output.result.scorer == "eval.scorer.geo_distance@1"
    assert output.result.primary_metric == "f1"
    assert output.result.metrics["f1"].value == 1.0
    assert output.result.aggregables["pr"] == PrCountsAggregable(tp=1, fp=0, fn=0)
    assert output.matches.rows[0]["status"] == "tp"
    assert output.matches.rows[0]["gold_key"] == "gold-1"
    assert output.diff_features.source_name == "eval.geo_points"
    assert output.diff_features.features[0]["geometry"] == {
        "type": "Point",
        "coordinates": [0.0, 0.0],
    }
    if kind == "table":
        assert output.result.item_key == "sheet"
        assert output.result.item_label == "Sheet"
        assert output.matches.rows[0]["pred_key"] == "pred-1"
    if kind == "mixed":
        assert output.matches.rows[0]["pred_key"] == "row:0"
        assert output.matches.rows[0]["pred_name"] == "Cafe"


async def test_table_without_default_name_column_still_scores() -> None:
    output = await _evaluate(
        _places_table([(0.0, 0.0)]),
        _places_table([(0.0, 0.0)]),
    )

    assert output.result.item_key == "item:0"
    assert output.matches.rows[0]["pred_name"] is None
    assert output.matches.rows[0]["gold_name"] is None
    assert output.matches.rows[0]["name_matched"] is False
    assert [column.id for column in output.matches.columns] == [
        "status",
        "pred_key",
        "gold_key",
        "pred_name",
        "gold_name",
        "distance_km",
        "name_matched",
        "pred_longitude",
        "pred_latitude",
        "gold_longitude",
        "gold_latitude",
    ]


async def test_polygon_centroid_matches_a_predicted_point() -> None:
    polygon: JsonObject = {
        "type": "Feature",
        "id": "block",
        "properties": {"name": "Block"},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0], [0.0, 0.0]]
            ],
        },
    }
    reference = GeoFeatureCollection.from_features([polygon], "blocks")
    output = await _evaluate(_places_table([(1.0, 1.0)]), reference)

    assert output.result.metrics["f1"].value == 1.0
    assert _close(output.matches.rows[0]["distance_km"], 0.0, abs_tol=1e-6)
    assert output.matches.rows[0]["gold_key"] == "block"
    assert output.matches.rows[0]["gold_name"] == "Block"
    assert _close(output.matches.rows[0]["gold_longitude"], 1.0)
    assert _close(output.matches.rows[0]["gold_latitude"], 1.0)


async def test_diff_features_cover_true_false_and_missed_pins() -> None:
    predicted = _places_table(
        [(0.0, 0.0), (10.0, 10.0)],
        names=["Paris", "Nowhere"],
        name_column="text",
        keys=["p1", "p2"],
    )
    reference = _point_features([(0.0, 0.0, "Paris", "g1"), (3.0, 0.0, "Lyon", "g2")])
    output = await _evaluate(
        predicted,
        reference,
        predicted_key_column="key",
        reference_key_column="key",
    )

    assert [row["status"] for row in output.matches.rows] == ["tp", "fp", "fn"]
    assert output.diff_features.bounds == (0.0, 0.0, 10.0, 10.0)
    by_status = {
        str(_properties(feature)["status"]): feature
        for feature in output.diff_features.features
    }
    assert _coordinates(by_status["tp"]) == [0.0, 0.0]
    assert _coordinates(by_status["fp"]) == [10.0, 10.0]
    assert _coordinates(by_status["fn"]) == [3.0, 0.0]
    tp_properties = _properties(by_status["tp"])
    fp_properties = _properties(by_status["fp"])
    fn_properties = _properties(by_status["fn"])
    assert tp_properties["pred_key"] == "p1"
    assert tp_properties["gold_key"] == "g1"
    assert tp_properties["name_matched"] is True
    assert tp_properties["gold_longitude"] == 0.0
    assert fp_properties["pred_key"] == "p2"
    assert fp_properties["gold_key"] is None
    assert fp_properties["distance_km"] is not None
    assert fn_properties["gold_key"] == "g2"
    assert fn_properties["pred_key"] is None
    assert fn_properties["gold_latitude"] == 0.0
    assert output.matches.rows[1]["pred_longitude"] == 10.0
    assert output.matches.rows[2]["gold_name"] == "Lyon"
    assert output.result.error_summary == "1 matched <= 5 km, 1 wrong, 1 missed"


async def test_missing_or_invalid_coordinates_are_user_errors() -> None:
    scorer = GeodesicPointScorer(GeoDistanceScorerConfig())
    with pytest.raises(UserFacingNodeError, match="longitude"):
        await _evaluate(
            _places_table([(0.0, 0.0)], include_lon=False),
            _places_table([(0.0, 0.0)]),
        )
    with pytest.raises(UserFacingNodeError, match="missing"):
        await EvalGeoPointsNode().run(
            _CONTEXT,
            EvalGeoPointsConfig(predicted_key_column="missing"),
            EvalGeoPointsInput(
                predicted=_places_table([(0.0, 0.0)]),
                reference=_places_table([(0.0, 0.0)]),
                scorer=scorer,
            ),
        )
    with pytest.raises(UserFacingNodeError, match="WGS84"):
        await _evaluate(
            _places_table([(0.0, 91.0)]),
            _places_table([(0.0, 0.0)]),
        )
    with pytest.raises(UserFacingNodeError, match="finite"):
        await _evaluate(
            _places_table([(0.0, float("nan"))]),
            _places_table([(0.0, 0.0)]),
        )


async def test_null_coordinates_and_null_geometries_are_skipped() -> None:
    predicted = _places_table([(None, 1.0), (0.0, 0.0)])
    reference = GeoFeatureCollection.from_features(
        [
            {
                "type": "Feature",
                "geometry": None,
                "properties": {"name": "skip"},
            },
            {
                "type": "Feature",
                "id": "kept",
                "geometry": {"type": "Point", "coordinates": [0.0, 0.0]},
                "properties": {},
            },
        ],
        "ref",
    )
    output = await _evaluate(predicted, reference)

    assert output.result.aggregables["pr"] == PrCountsAggregable(tp=1, fp=0, fn=0)
    assert output.matches.rows[0]["pred_key"] == "row:1"
    assert output.matches.rows[0]["gold_key"] == "kept"


async def test_aggregate_pools_precision_recall_and_mean_error() -> None:
    sheet_one = await _evaluate(
        _places_table([(0.0, 0.0), (*_move(0.0, 0.0, 20.0, 90.0),)]),
        _places_table([_move(0.0, 0.0, 1.0, 90.0)]),
        item_key="sheet-1",
        item_label="Sheet 1",
    )
    far = [_move(0.0, 0.0, kilometers, 90.0) for kilometers in (30.0, 40.0, 50.0)]
    sheet_two = await _evaluate(
        _places_table([_move(0.0, 0.0, 3.0, 90.0)]),
        _places_table([(0.0, 0.0), *far]),
        item_key="sheet-2",
        item_label="Sheet 2",
    )
    output = await AggregateEvalNode().run(
        _CONTEXT,
        AggregateEvalConfig(run_label="sheets", worst_k=2),
        AggregateEvalInput(results=[sheet_one.result, sheet_two.result]),
    )
    first_error = sheet_one.result.aggregables["mean_error_km"]
    second_error = sheet_two.result.aggregables["mean_error_km"]
    assert isinstance(first_error, RatioAggregable)
    assert isinstance(second_error, RatioAggregable)
    pooled_error = (first_error.numerator + second_error.numerator) / (
        first_error.denominator + second_error.denominator
    )

    assert sheet_one.result.aggregables["pr"] == PrCountsAggregable(tp=1, fp=1, fn=0)
    assert sheet_two.result.aggregables["pr"] == PrCountsAggregable(tp=1, fp=0, fn=3)
    assert _close(first_error.numerator, 1.0, rel=1e-6)
    assert _close(second_error.numerator, 3.0, rel=1e-6)
    summary = output.summary
    assert summary.item_count == 2
    assert _close(summary.micro_metrics["micro_precision"].value, 2 / 3)
    assert _close(summary.micro_metrics["micro_recall"].value, 0.4)
    assert _close(summary.micro_metrics["micro_f1"].value, 0.5)
    assert _close(summary.micro_metrics["mean_error_km"].value, pooled_error)
    assert _close(summary.micro_metrics["mean_error_km"].value, 2.0, rel=1e-6)
    assert summary.micro_metrics["mean_error_km"].direction == "lower_is_better"
    assert summary.micro_metrics["mean_error_km"].unit == "distance_km"
    assert summary.micro_metrics["wrong_pins"].value == 1.0
    assert summary.micro_metrics["missed_pins"].value == 3.0
    assert _close(summary.macro_metrics["f1"].mean, (2 / 3 + 0.4) / 2)
    assert not math.isclose(
        summary.micro_metrics["micro_f1"].value, summary.macro_metrics["f1"].mean
    )
    assert [row["item_key"] for row in output.items.rows] == ["sheet-1", "sheet-2"]
