from math import isclose

import pytest
from grafy_core.contracts.table import Table, TableColumn, TableValue
from grafy_core.nodes import MAX_NODE_ERROR_MESSAGE_LENGTH
from grafy_plugin_gis.features.from_table import (
    TableToGeoFeaturesConfig,
    TableToGeoFeaturesError,
    TableToGeoFeaturesInput,
    table_to_geo_features,
)
from pydantic import ValidationError

_COLUMNS = [TableColumn(id=k, title=k) for k in ("longitude", "latitude")]


async def test_saved_wkt_config_keeps_the_same_features() -> None:
    saved = TableToGeoFeaturesConfig.model_validate(
        {"geometry_column": "shape", "source_crs": "EPSG:4326"}
    )
    explicit = TableToGeoFeaturesConfig(
        geometry_mode="wkt", geometry_column="shape", source_crs="EPSG:4326"
    )
    inputs = TableToGeoFeaturesInput(
        table=Table(
            columns=[TableColumn(id=k, title=k) for k in ("shape", "name")],
            rows=[
                {"shape": "POINT (15 50)", "name": "A"},
                {"shape": None, "name": "B"},
            ],
        )
    )

    legacy = await table_to_geo_features(saved, inputs)
    current = await table_to_geo_features(explicit, inputs)

    assert (
        legacy.features.canonical_json_bytes()
        == current.features.canonical_json_bytes()
    )
    assert legacy.features.features == [
        {
            "type": "Feature",
            "properties": {"name": "A"},
            "geometry": {"type": "Point", "coordinates": [15, 50]},
        },
        {"type": "Feature", "properties": {"name": "B"}, "geometry": None},
    ]


@pytest.mark.parametrize(
    "column, crs", [(None, "EPSG:4326"), ("", "EPSG:4326"), ("wkt", None), ("wkt", "")]
)
def test_wkt_requires_geometry_and_crs(column: str | None, crs: str | None) -> None:
    with pytest.raises(ValidationError, match="required in WKT mode"):
        TableToGeoFeaturesConfig(geometry_column=column, source_crs=crs)


@pytest.mark.parametrize("crs", [None, "", "EPSG:4326"])
async def test_lon_lat_keeps_original_properties(crs: str | None) -> None:
    inputs = TableToGeoFeaturesInput(
        table=Table(columns=_COLUMNS, rows=[{"longitude": "19.5", "latitude": 51}])
    )
    config = TableToGeoFeaturesConfig(geometry_mode="lon_lat", source_crs=crs)

    result = await table_to_geo_features(config, inputs)

    assert result.features.features == [
        {
            "type": "Feature",
            "properties": {"longitude": "19.5", "latitude": 51},
            "geometry": {"type": "Point", "coordinates": [19.5, 51]},
        }
    ]


async def test_projected_coordinates_are_range_checked_after_transform() -> None:
    inputs = TableToGeoFeaturesInput(
        table=Table(
            columns=[
                TableColumn(id="x", title="East"),
                TableColumn(id="y", title="North"),
            ],
            rows=[{"x": 111319.49079327357, "y": 222684.20850554405}],
        )
    )
    config = TableToGeoFeaturesConfig(
        geometry_mode="lon_lat",
        lon_column="East",
        lat_column="North",
        source_crs="EPSG:3857",
    )

    result = await table_to_geo_features(config, inputs)

    assert result.features.bounds is not None
    assert all(
        isclose(actual, expected)
        for actual, expected in zip(result.features.bounds, (1, 2, 1, 2), strict=True)
    )
    assert result.features.features[0]["properties"] == inputs.table.rows[0]


@pytest.mark.parametrize("lon, lat", [(None, 42), (" ", 42), (10, ""), ("bad", None)])
async def test_missing_coordinate_keeps_the_row_with_null_geometry(
    lon: TableValue, lat: TableValue
) -> None:
    inputs = TableToGeoFeaturesInput(
        table=Table(columns=_COLUMNS, rows=[{"longitude": lon, "latitude": lat}])
    )
    config = TableToGeoFeaturesConfig(geometry_mode="lon_lat")

    result = await table_to_geo_features(config, inputs)

    assert result.features.features == [
        {"type": "Feature", "properties": inputs.table.rows[0], "geometry": None}
    ]


@pytest.mark.parametrize(
    "lon, lat, message, column",
    [
        ("nan", 0, "finite", "longitude"),
        (0, "inf", "finite", "latitude"),
        (True, 0, "finite", "longitude"),
        ("invalid" * 1000, 0, "finite", "longitude"),
        (181, 0, "outside WGS84", "longitude"),
        (0, -91, "outside WGS84", "latitude"),
    ],
    ids=["nan", "infinity", "bool", "long-text", "longitude", "latitude"],
)
async def test_invalid_coordinates_raise_bounded_errors(
    lon: TableValue, lat: TableValue, message: str, column: str
) -> None:
    inputs = TableToGeoFeaturesInput(
        table=Table(
            columns=_COLUMNS,
            rows=[
                {"longitude": 0, "latitude": 0},
                {"longitude": lon, "latitude": lat},
            ],
        )
    )
    config = TableToGeoFeaturesConfig(geometry_mode="lon_lat")

    with pytest.raises(TableToGeoFeaturesError, match=message) as raised:
        await table_to_geo_features(config, inputs)

    assert len(str(raised.value)) <= MAX_NODE_ERROR_MESSAGE_LENGTH
    assert raised.value.__cause__ is not None
    assert "table row 1" in str(raised.value)
    assert column in str(raised.value)


async def test_coordinate_columns_must_resolve_to_distinct_ids() -> None:
    inputs = TableToGeoFeaturesInput(
        table=Table(columns=[TableColumn(id="x", title="Longitude")], rows=[])
    )
    config = TableToGeoFeaturesConfig(
        geometry_mode="lon_lat", lon_column="x", lat_column="Longitude"
    )

    with pytest.raises(
        TableToGeoFeaturesError, match="distinct longitude and latitude"
    ):
        await table_to_geo_features(config, inputs)


async def test_boolean_feature_id_is_not_an_integer_id() -> None:
    inputs = TableToGeoFeaturesInput(
        table=Table(
            columns=[*_COLUMNS, TableColumn(id="id", title="ID")],
            rows=[{"longitude": 1, "latitude": 2, "id": True}],
        )
    )
    config = TableToGeoFeaturesConfig(geometry_mode="lon_lat", feature_id_column="id")

    with pytest.raises(TableToGeoFeaturesError, match="feature id column"):
        await table_to_geo_features(config, inputs)
