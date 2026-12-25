"""End-to-end tests for the gis.gpkg.read operator."""

import asyncio
import math
import sqlite3
import struct
from collections.abc import Sequence
from contextlib import closing
from pathlib import Path
from typing import cast
from uuid import UUID

import pytest
from grafy_core.artifacts.documents import GpkgFile
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_testkit.geopackage import (
    GeoPackageFeature,
    GeoPackageSrsRow,
    GeoPackageTable,
    gpkg_geometry,
    point_wkb,
    write_geopackage,
)
from pydantic import ValidationError
from pyproj import CRS

from grafy_plugin_gis.features import read_gpkg
from grafy_plugin_gis.features.read_gpkg import (
    GpkgReadConfig,
    GpkgReadError,
    GpkgReadInput,
    GpkgReadOutput,
    ReadGpkgNode,
)


async def _run(content: bytes, config: GpkgReadConfig | None = None) -> GpkgReadOutput:
    inputs = GpkgReadInput(
        file=GpkgFile.from_content(
            content, content_type=GpkgFile.media_type, filename="test.gpkg"
        )
    )
    return await ReadGpkgNode().run(
        NodeExecutionContext(workspace_id=UUID(int=1)),
        config or GpkgReadConfig(),
        inputs,
    )


def _content(
    path: Path,
    tables: list[GeoPackageTable],
    *,
    srs: Sequence[GeoPackageSrsRow] = (),
) -> bytes:
    return write_geopackage(path, tables, srs=srs).read_bytes()


def _point_table(
    name: str = "places", *, srs_id: int = 4326, x: float = 1.0, y: float = 2.0
) -> GeoPackageTable:
    return GeoPackageTable(
        name,
        srs_id=srs_id,
        features=[
            GeoPackageFeature(geometry=gpkg_geometry(point_wkb(x, y), srs_id=srs_id))
        ],
    )


async def test_one_layer_is_selected_automatically(tmp_path: Path) -> None:
    content = _content(tmp_path / "one.gpkg", [_point_table()])
    output = await _run(content)
    assert len(output.features.features) == 1
    feature = output.features.features[0]
    assert feature["geometry"] == {"type": "Point", "coordinates": [1.0, 2.0]}
    assert feature["id"] == 1
    assert output.features.source_name == "places"
    assert output.features.bounds == (1.0, 2.0, 1.0, 2.0)


async def test_one_layer_accepts_its_explicit_name(tmp_path: Path) -> None:
    content = _content(tmp_path / "one.gpkg", [_point_table()])
    output = await _run(content, GpkgReadConfig(layer_name="places"))
    assert len(output.features.features) == 1


async def test_epsg_2180_layer_is_reprojected_to_wgs84(tmp_path: Path) -> None:
    content = _content(
        tmp_path / "pl.gpkg",
        [_point_table("roads", srs_id=2180, x=500_000, y=300_000)],
        srs=[GeoPackageSrsRow(2180, "EPSG", 2180)],
    )
    output = await _run(content)
    geometry = output.features.features[0]["geometry"]
    assert isinstance(geometry, dict)
    longitude, latitude = cast(list[float], geometry["coordinates"])
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)
    assert math.isclose(latitude, 50.5670515, abs_tol=1e-6)
    assert output.features.crs == "EPSG:4326"


async def test_several_layers_without_a_name_list_the_choices(tmp_path: Path) -> None:
    content = _content(
        tmp_path / "two.gpkg", [_point_table("alpha"), _point_table("beta")]
    )
    with pytest.raises(GpkgReadError, match="several layers") as raised:
        await _run(content)
    message = str(raised.value)
    assert '"alpha"' in message
    assert '"beta"' in message


async def test_several_layers_with_a_name_read_that_layer(tmp_path: Path) -> None:
    content = _content(
        tmp_path / "two.gpkg",
        [_point_table("alpha", x=1, y=1), _point_table("beta", x=5, y=5)],
    )
    output = await _run(content, GpkgReadConfig(layer_name="beta"))
    geometry = output.features.features[0]["geometry"]
    assert geometry == {"type": "Point", "coordinates": [5.0, 5.0]}


async def test_layer_listing_is_capped_at_ten_names(tmp_path: Path) -> None:
    tables = [_point_table(f"layer{i:02d}") for i in range(12)]
    content = _content(tmp_path / "many.gpkg", tables)
    with pytest.raises(GpkgReadError, match="several layers") as raised:
        await _run(content)
    message = str(raised.value)
    assert '"layer00"' in message
    assert '"layer09"' in message
    assert '"layer10"' not in message
    assert "and 2 more" in message
    assert len(message) <= 1_000


async def test_an_unknown_layer_name_lists_the_available_layers(tmp_path: Path) -> None:
    content = _content(tmp_path / "two.gpkg", [_point_table("alpha")])
    with pytest.raises(GpkgReadError, match="No layer named") as raised:
        await _run(content, GpkgReadConfig(layer_name="nope"))
    assert '"alpha"' in str(raised.value)


async def test_a_file_without_feature_layers_is_refused(tmp_path: Path) -> None:
    content = _content(tmp_path / "empty.gpkg", [])
    with pytest.raises(GpkgReadError, match="no feature layers"):
        await _run(content)


async def test_a_file_that_is_not_a_geopackage_is_refused() -> None:
    with pytest.raises(GpkgReadError, match="not a GeoPackage"):
        await _run(b"this is not a sqlite database at all")


async def test_exceeding_max_features_names_the_layer(tmp_path: Path) -> None:
    table = GeoPackageTable(
        "road_network",
        features=[
            GeoPackageFeature(geometry=gpkg_geometry(point_wkb(i, i))) for i in range(3)
        ],
    )
    content = _content(tmp_path / "many.gpkg", [table])
    with pytest.raises(UserFacingNodeError, match="road_network"):
        await _run(content, GpkgReadConfig(max_features=2))


async def test_null_geometry_and_typed_properties(tmp_path: Path) -> None:
    table = GeoPackageTable(
        "places",
        columns=[
            ("name", "TEXT"),
            ("flag", "BOOLEAN"),
            ("big", "INTEGER"),
            ("payload", "BLOB"),
            ("ratio", "REAL"),
        ],
        features=[
            GeoPackageFeature(
                geometry=None,
                values={
                    "name": "A",
                    "flag": 1,
                    "big": 2**60,
                    "payload": b"\x00\x01",
                    "ratio": math.inf,
                },
            )
        ],
    )
    content = _content(tmp_path / "typed.gpkg", [table])
    output = await _run(content)
    feature = output.features.features[0]
    assert feature["geometry"] is None
    assert feature["properties"] == {
        "name": "A",
        "flag": True,
        "big": str(2**60),
        "ratio": None,
    }


async def test_non_finite_reprojection_is_refused(tmp_path: Path) -> None:
    content = _content(
        tmp_path / "pl.gpkg",
        [_point_table("roads", srs_id=2180, x=1e20, y=1e20)],
        srs=[GeoPackageSrsRow(2180, "EPSG", 2180)],
    )
    with pytest.raises(UserFacingNodeError, match="non-finite"):
        await _run(content)


@pytest.mark.parametrize("srs_id", [-1, 0, 999])
async def test_a_layer_without_a_coordinate_system_is_refused(
    tmp_path: Path, srs_id: int
) -> None:
    content = _content(tmp_path / "nocrs.gpkg", [_point_table(srs_id=srs_id)])
    with pytest.raises(UserFacingNodeError, match="no coordinate system"):
        await _run(content)


async def test_the_definition_is_the_crs_fallback(tmp_path: Path) -> None:
    content = _content(
        tmp_path / "fallback.gpkg",
        [_point_table("roads", srs_id=2180, x=500_000, y=300_000)],
        srs=[
            GeoPackageSrsRow(2180, "NONE", -1, definition=CRS.from_epsg(2180).to_wkt())
        ],
    )
    output = await _run(content)
    geometry = output.features.features[0]["geometry"]
    assert isinstance(geometry, dict)
    longitude, _ = cast(list[float], geometry["coordinates"])
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)


async def test_source_name_defaults_to_the_layer_title(tmp_path: Path) -> None:
    table = GeoPackageTable("roads", identifier="Road network 2180")
    content = _content(tmp_path / "title.gpkg", [table])
    output = await _run(content)
    assert output.features.source_name == "Road network 2180"


async def test_a_custom_source_name_wins(tmp_path: Path) -> None:
    content = _content(tmp_path / "one.gpkg", [_point_table()])
    output = await _run(content, GpkgReadConfig(source_name="My places"))
    assert output.features.source_name == "My places"


async def test_an_oversized_file_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(read_gpkg, "GEOPACKAGE_MAX_BYTES", 10)
    with pytest.raises(GpkgReadError, match="larger than"):
        await _run(b"x" * 20)


def test_config_rejects_a_source_name_with_surrounding_whitespace() -> None:
    with pytest.raises(ValidationError, match="whitespace"):
        GpkgReadConfig(source_name=" padded ")


async def test_a_layer_name_with_surrounding_whitespace_is_read(
    tmp_path: Path,
) -> None:
    content = _content(
        tmp_path / "padded.gpkg", [_point_table(" padded "), _point_table("other")]
    )

    output = await _run(content, GpkgReadConfig(layer_name=" padded "))

    assert len(output.features.features) == 1
    assert output.features.source_name == "padded"


@pytest.mark.parametrize("max_features", [0, 250_001])
def test_config_bounds_the_feature_limit(max_features: int) -> None:
    with pytest.raises(ValidationError):
        GpkgReadConfig(max_features=max_features)


def _add_view_layer(path: Path, name: str, select: str) -> None:
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute(f"CREATE VIEW {name} AS {select}")
        connection.execute(
            "INSERT INTO gpkg_contents (table_name, data_type) "
            f"VALUES ('{name}', 'features')"
        )
        connection.execute(
            "INSERT INTO gpkg_geometry_columns "
            f"VALUES ('{name}', 'geom', 'POINT', 4326, 0, 0)"
        )


async def test_a_view_with_a_disguised_type_keeps_the_view_value_limit(
    tmp_path: Path,
) -> None:
    path = write_geopackage(tmp_path / "spoof.gpkg", [_point_table()])
    # 100 columns of 2 MiB each, from a few kilobytes of file.
    doubled = "(SELECT 'aaaaaaaaaaaaaaaa' AS x)"
    for _ in range(17):
        doubled = f"(SELECT z.x || z.x AS x FROM {doubled} AS z LIMIT 1)"
    copies = ", ".join(f"b.x || '{i}' AS c{i}" for i in range(100))
    _add_view_layer(
        path, "v", f"SELECT p.geom AS geom, {copies} FROM places AS p, {doubled} AS b"
    )
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute("PRAGMA writable_schema=ON")
        connection.execute("UPDATE sqlite_schema SET type = 'VIEW' WHERE name = 'v'")

    with pytest.raises(UserFacingNodeError, match='View "v" has a value too large'):
        await _run(path.read_bytes(), GpkgReadConfig(layer_name="v"))


async def test_an_empty_collection_flood_is_refused(tmp_path: Path) -> None:
    count = 200_000
    collection = struct.pack("<BII", 1, 7, count) + (
        struct.pack("<BII", 1, 7, 0) * count
    )
    content = _content(
        tmp_path / "flood.gpkg",
        [
            GeoPackageTable(
                "places", features=[GeoPackageFeature(gpkg_geometry(collection))]
            )
        ],
    )

    with pytest.raises(UserFacingNodeError, match="vertices, rings and parts"):
        await _run(content)


async def test_four_reads_of_one_file_succeed_together(tmp_path: Path) -> None:
    features = [GeoPackageFeature(gpkg_geometry(point_wkb(1, 2)))] * 2_000
    content = _content(
        tmp_path / "shared.gpkg", [GeoPackageTable("places", features=features)]
    )

    results = await asyncio.gather(*(_run(content) for _ in range(4)))

    assert [len(result.features.features) for result in results] == [2_000] * 4
