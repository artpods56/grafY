"""Tests for the GeoPackage row decoder: GP header, WKB scan, geometry, rows."""

import math
import sqlite3
import struct
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Literal, cast

import pytest
from grafy_core.artifacts import JsonObject
from grafy_core.spatial.geopackage import (
    GeoPackageLayer,
    GeoPackageSrs,
    list_vector_layers,
    open_geopackage,
)
from grafy_testkit.geopackage import (
    GeoPackageFeature,
    GeoPackageTable,
    gpkg_geometry,
    point_wkb,
    write_geopackage,
)
from pyproj import Transformer
from shapely import to_wkb  # pyright: ignore[reportUnknownVariableType]
from shapely import wkt

from grafy_plugin_gis.features import gpkg_rows
from grafy_plugin_gis.features.gpkg_rows import (
    GpkgRowError,
    convert_property_value,
    decode_gpkg_geometry,
    decode_gpkg_header,
    read_layer_features,
    resolve_layer_transformer,
    scan_wkb,
)


def _wkb(
    shape: str,
    *,
    flavor: Literal["iso", "extended"] = "iso",
    byte_order: Literal[0, 1] = 1,
    output_dimension: Literal[2, 3, 4] = 2,
) -> bytes:
    return to_wkb(
        wkt.loads(shape),
        flavor=flavor,
        byte_order=byte_order,
        output_dimension=output_dimension,
    )


def _layer_with_srs(srs: GeoPackageSrs | None) -> GeoPackageLayer:
    return GeoPackageLayer(
        name="places",
        title="Places",
        description=None,
        geometry_column="geom",
        geometry_type="GEOMETRY",
        has_z=False,
        has_m=False,
        srs=srs,
        bounds=None,
        primary_key="fid",
        columns=(("fid", "INTEGER"), ("geom", "GEOMETRY")),
    )


def _srs(
    srs_id: int,
    organization: str,
    organization_code: int,
    definition: str = "undefined",
    definition_12_063: str | None = None,
) -> GeoPackageSrs:
    return GeoPackageSrs(
        srs_id=srs_id,
        name="Test CRS",
        organization=organization,
        organization_code=organization_code,
        definition=definition,
        definition_12_063=definition_12_063,
    )


def _read_features(
    path: Path,
    *,
    max_features: int = 100,
    transformer: Transformer | None = None,
    cancelled: Callable[[], bool] = lambda: False,
    deadline: float = float("inf"),
) -> list[JsonObject]:
    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)
        return read_layer_features(
            connection,
            layer,
            max_features=max_features,
            transformer=transformer,
            cancelled=cancelled,
            deadline=deadline,
        )


# --- GP binary header -----------------------------------------------------


@pytest.mark.parametrize(
    ("envelope", "envelope_code", "offset"),
    [
        ((), None, 8),
        ((1.0, 2.0, 3.0, 4.0), None, 40),
        ((1.0, 2.0, 3.0, 4.0, 5.0, 6.0), None, 56),
        ((1.0, 2.0, 3.0, 4.0, 5.0, 6.0), 3, 56),
        ((1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0), None, 72),
    ],
)
def test_header_envelope_sizes_shift_the_wkb_offset(
    envelope: tuple[float, ...], envelope_code: int | None, offset: int
) -> None:
    blob = gpkg_geometry(
        point_wkb(1, 2), envelope=envelope, envelope_code=envelope_code
    )
    empty, wkb_offset = decode_gpkg_header(blob)
    assert not empty
    assert wkb_offset == offset
    assert blob[wkb_offset:] == point_wkb(1, 2)


@pytest.mark.parametrize("byte_order", ["little", "big"])
def test_header_accepts_both_byte_orders(byte_order: Literal["little", "big"]) -> None:
    blob = gpkg_geometry(
        point_wkb(1, 2), envelope=(1.0, 2.0, 3.0, 4.0), byte_order=byte_order
    )
    _, wkb_offset = decode_gpkg_header(blob)
    assert blob[wkb_offset:] == point_wkb(1, 2)


@pytest.mark.parametrize("envelope_code", [5, 6, 7])
def test_header_refuses_invalid_envelope_codes(envelope_code: int) -> None:
    blob = gpkg_geometry(point_wkb(1, 2), envelope_code=envelope_code)
    with pytest.raises(GpkgRowError, match="invalid envelope"):
        decode_gpkg_header(blob)


def test_header_empty_flag_marks_the_geometry_empty() -> None:
    blob = gpkg_geometry(point_wkb(1, 2), empty=True)
    empty, wkb_offset = decode_gpkg_header(blob)
    assert empty
    assert wkb_offset == 8


def test_header_refuses_extended_geometry() -> None:
    blob = gpkg_geometry(point_wkb(1, 2), extended=True)
    with pytest.raises(GpkgRowError, match="Extended GeoPackage geometry"):
        decode_gpkg_header(blob)


def test_header_refuses_non_gp_magic() -> None:
    with pytest.raises(GpkgRowError, match="not GeoPackage binary"):
        decode_gpkg_header(point_wkb(1, 2))
    with pytest.raises(GpkgRowError, match="not GeoPackage binary"):
        decode_gpkg_header(b"GP")


def test_header_refuses_unknown_version() -> None:
    blob = gpkg_geometry(point_wkb(1, 2), version=1)
    with pytest.raises(GpkgRowError, match="unsupported GeoPackage binary version"):
        decode_gpkg_header(blob)


def test_header_refuses_a_truncated_envelope() -> None:
    blob = gpkg_geometry(point_wkb(1, 2), envelope=(1.0, 2.0, 3.0, 4.0))[:20]
    with pytest.raises(GpkgRowError, match="truncated"):
        decode_gpkg_header(blob)


# --- WKB scanner ----------------------------------------------------------


@pytest.mark.parametrize("flavor", ["iso", "extended"])
@pytest.mark.parametrize("byte_order", [0, 1])
@pytest.mark.parametrize(
    ("shape", "vertices"),
    [
        ("POINT(1 2)", 1),
        ("LINESTRING(0 0,1 1)", 2),
        ("POLYGON((0 0,1 0,1 1,0 0))", 4),
        ("POLYGON((0 0,1 0,1 1,0 0),(.1 .1,.2 .1,.2 .2,.1 .1))", 8),
        ("MULTIPOINT(0 0,1 1)", 2),
        ("MULTILINESTRING((0 0,1 1),(2 2,3 3))", 4),
        ("MULTIPOLYGON(((0 0,1 0,1 1,0 0)))", 4),
        ("GEOMETRYCOLLECTION(POINT(1 1),MULTILINESTRING((0 0,1 1)))", 3),
        ("GEOMETRYCOLLECTION EMPTY", 0),
        ("POINT EMPTY", 1),
        ("POLYGON EMPTY", 0),
    ],
)
def test_scan_counts_vertices_in_both_flavours_and_byte_orders(
    shape: str,
    vertices: int,
    flavor: Literal["iso", "extended"],
    byte_order: Literal[0, 1],
) -> None:
    assert scan_wkb(_wkb(shape, flavor=flavor, byte_order=byte_order)) == vertices


@pytest.mark.parametrize(
    ("shape", "output_dimension", "vertices"),
    [
        ("POINT Z (1 2 3)", 3, 1),
        ("POINT M (1 2 3)", 3, 1),
        ("POINT ZM (1 2 3 4)", 4, 1),
        ("LINESTRING Z (0 0 5,1 1 5)", 3, 2),
        ("POLYGON Z ((0 0 1,1 0 1,1 1 1,0 0 1))", 3, 4),
        ("MULTIPOLYGON Z (((0 0 1,1 0 1,1 1 1,0 0 1)))", 3, 4),
    ],
)
def test_scan_handles_z_and_m_dimensions(
    shape: str, output_dimension: Literal[2, 3, 4], vertices: int
) -> None:
    assert scan_wkb(_wkb(shape, output_dimension=output_dimension)) == vertices


def test_scan_skips_an_ewkb_srid_word() -> None:
    blob = (
        struct.pack(">BI", 0, 0x20000001)
        + struct.pack(">i", 2180)
        + struct.pack(">dd", 1.0, 2.0)
    )
    assert scan_wkb(blob) == 1


@pytest.mark.parametrize("kind", [8, 9, 10, 11, 12, 13, 14, 15, 16, 17])
def test_scan_refuses_curved_geometry_with_a_helpful_message(kind: int) -> None:
    blob = struct.pack("<BI", 1, kind) + struct.pack("<I", 0)
    with pytest.raises(GpkgRowError, match="convert curved geometry to straight lines"):
        scan_wkb(blob)


@pytest.mark.parametrize("kind", [0, 18, 99])
def test_scan_refuses_unknown_geometry_types(kind: int) -> None:
    blob = struct.pack("<BI", 1, kind) + struct.pack("<I", 0)
    with pytest.raises(GpkgRowError, match="unsupported type"):
        scan_wkb(blob)


def test_scan_refuses_an_invalid_byte_order_byte() -> None:
    blob = struct.pack("<BI", 2, 1) + struct.pack("<dd", 1.0, 2.0)
    with pytest.raises(GpkgRowError, match="invalid byte order"):
        scan_wkb(blob)


@pytest.mark.parametrize(
    "raw_type",
    [
        0x80000000 | 1002,
        0x40000000 | 2002,
        0x20000000 | 1001,
        0x80000000 | 0x40000000 | 3001,
    ],
)
def test_scan_refuses_mixed_iso_and_ewkb_flags(raw_type: int) -> None:
    blob = struct.pack("<BI", 1, raw_type) + b"\x00" * 64
    with pytest.raises(GpkgRowError, match="invalid type"):
        scan_wkb(blob)


def test_scan_refuses_dual_z_nesting_smuggle_probe() -> None:
    depth = 20
    dual_z_linestring = 1002 | 0x80000000
    point = struct.pack("<BIdd", 1, 1, 1.0, 2.0)
    bomb = struct.pack("<BII", 1, 7, 1) * depth + point
    point_count = len(bomb) // 8 + 1
    hidden = bomb + b"\x00" * (8 * point_count - len(bomb))
    blob = (
        struct.pack("<BII", 1, 7, 2)
        + struct.pack("<BII", 1, dual_z_linestring, point_count)
        + b"\x00" * (24 * point_count)
        + hidden
        + point
    )
    with pytest.raises(GpkgRowError, match="invalid type"):
        scan_wkb(blob)


def test_scan_refuses_an_invalid_iso_type_variant() -> None:
    blob = struct.pack("<BI", 1, 4001) + struct.pack("<dd", 1.0, 2.0)
    with pytest.raises(GpkgRowError, match="invalid type"):
        scan_wkb(blob)


@pytest.mark.parametrize(
    "blob",
    [
        b"",
        struct.pack("<B", 1),
        struct.pack("<BI", 1, 1) + struct.pack("<d", 1.0),
        struct.pack("<BII", 1, 2, 0xFFFFFFF0),
        struct.pack("<BII", 1, 3, 0xFFFFFFF0),
        struct.pack("<BII", 1, 7, 0xFFFFFFF0),
        struct.pack("<BII", 1, 2, 2) + struct.pack("<dd", 0.0, 0.0),
        struct.pack("<BII", 1, 3, 1) + struct.pack("<I", 0xFFFFFFF0),
    ],
)
def test_scan_refuses_truncated_geometry(blob: bytes) -> None:
    with pytest.raises(GpkgRowError, match="truncated"):
        scan_wkb(blob)


def test_scan_refuses_trailing_bytes() -> None:
    with pytest.raises(GpkgRowError, match="trailing bytes"):
        scan_wkb(point_wkb(1, 2) + b"\x00")


def test_scan_rejects_deep_nesting_before_shapely_could_crash() -> None:
    blob = b"".join(struct.pack("<BII", 1, 7, 1) for _ in range(200_000))
    blob += point_wkb(1, 2)
    with pytest.raises(GpkgRowError, match="too deep"):
        scan_wkb(blob)


def test_scan_accepts_nesting_up_to_the_depth_limit() -> None:
    blob = b"".join(struct.pack("<BII", 1, 7, 1) for _ in range(7))
    blob += point_wkb(1, 2)
    assert scan_wkb(blob) == 1


def test_scan_rejects_nesting_one_level_past_the_limit() -> None:
    blob = b"".join(struct.pack("<BII", 1, 7, 1) for _ in range(8))
    blob += point_wkb(1, 2)
    with pytest.raises(GpkgRowError, match="too deep"):
        scan_wkb(blob)


# --- Geometry decoding ----------------------------------------------------


def test_decode_strips_z_and_m_and_skips_the_envelope() -> None:
    blob = gpkg_geometry(
        _wkb("POINT ZM (1 2 3 4)", output_dimension=4),
        envelope=(1.0, 2.0, 1.0, 2.0),
    )
    geometry, vertices = decode_gpkg_geometry(blob, transformer=None)
    assert vertices == 1
    assert geometry == {"type": "Point", "coordinates": [1.0, 2.0]}


def test_decode_empty_flag_gives_a_null_geometry() -> None:
    blob = gpkg_geometry(point_wkb(1, 2), empty=True)
    assert decode_gpkg_geometry(blob, transformer=None) == (None, 0)


def test_decode_empty_wkb_gives_a_null_geometry() -> None:
    blob = gpkg_geometry(_wkb("POINT EMPTY"))
    geometry, _vertices = decode_gpkg_geometry(blob, transformer=None)
    assert geometry is None


def test_decode_reprojects_to_wgs84() -> None:
    transformer = resolve_layer_transformer(_layer_with_srs(_srs(2180, "EPSG", 2180)))
    assert transformer is not None
    blob = gpkg_geometry(point_wkb(500_000, 300_000), srs_id=2180)
    geometry, _ = decode_gpkg_geometry(blob, transformer=transformer)
    assert geometry is not None
    longitude, latitude = cast(list[float], geometry["coordinates"])
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)
    assert math.isclose(latitude, 50.5670515, abs_tol=1e-6)


def test_decode_refuses_non_finite_reprojection() -> None:
    transformer = resolve_layer_transformer(_layer_with_srs(_srs(2180, "EPSG", 2180)))
    assert transformer is not None
    blob = gpkg_geometry(point_wkb(1e20, 1e20), srs_id=2180)
    with pytest.raises(GpkgRowError, match="non-finite"):
        decode_gpkg_geometry(blob, transformer=transformer)


def test_decode_refuses_non_finite_source_coordinates() -> None:
    blob = gpkg_geometry(struct.pack("<BIdd", 1, 1, math.inf, 2.0))
    with pytest.raises(GpkgRowError, match="non-finite"):
        decode_gpkg_geometry(blob, transformer=None)


def test_decode_refuses_deep_nesting_before_shapely_runs() -> None:
    deep = b"".join(struct.pack("<BII", 1, 7, 1) for _ in range(200_000))
    deep += point_wkb(1, 2)
    with pytest.raises(GpkgRowError, match="too deep"):
        decode_gpkg_geometry(gpkg_geometry(deep), transformer=None)


def test_decode_refuses_curved_geometry_before_shapely_runs() -> None:
    curve = struct.pack("<BI", 1, 8) + struct.pack("<I", 0)
    with pytest.raises(GpkgRowError, match="convert curved geometry"):
        decode_gpkg_geometry(gpkg_geometry(curve), transformer=None)


def test_decode_big_endian_header_and_wkb() -> None:
    blob = gpkg_geometry(
        _wkb("POINT(1 2)", byte_order=0),
        envelope=(1.0, 2.0, 1.0, 2.0),
        byte_order="big",
    )
    geometry, _ = decode_gpkg_geometry(blob, transformer=None)
    assert geometry == {"type": "Point", "coordinates": [1.0, 2.0]}


# --- Coordinate system resolution -----------------------------------------


def test_missing_srs_is_refused() -> None:
    with pytest.raises(GpkgRowError, match="no coordinate system"):
        resolve_layer_transformer(_layer_with_srs(None))


@pytest.mark.parametrize("srs_id", [0, -1])
def test_undefined_srs_ids_are_refused(srs_id: int) -> None:
    with pytest.raises(GpkgRowError, match="no coordinate system"):
        resolve_layer_transformer(_layer_with_srs(_srs(srs_id, "NONE", srs_id)))


def test_epsg_4326_needs_no_transformer() -> None:
    assert resolve_layer_transformer(_layer_with_srs(_srs(4326, "EPSG", 4326))) is None


def test_authority_resolution_builds_a_transformer() -> None:
    transformer = resolve_layer_transformer(_layer_with_srs(_srs(2180, "EPSG", 2180)))
    assert transformer is not None
    longitude, latitude = transformer.transform(500_000, 300_000)
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)
    assert math.isclose(latitude, 50.5670515, abs_tol=1e-6)


def test_definition_is_the_fallback_when_the_authority_is_unusable() -> None:
    transformer = resolve_layer_transformer(
        _layer_with_srs(_srs(2180, "NONE", -1, definition="EPSG:2180"))
    )
    assert transformer is not None
    longitude, _ = transformer.transform(500_000, 300_000)
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)


def test_definition_12_063_is_preferred_over_definition() -> None:
    transformer = resolve_layer_transformer(
        _layer_with_srs(
            _srs(
                2180,
                "NONE",
                -1,
                definition="EPSG:3857",
                definition_12_063="EPSG:2180",
            )
        )
    )
    assert transformer is not None
    longitude, _ = transformer.transform(500_000, 300_000)
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)


@pytest.mark.parametrize("definition", ["", "   ", "undefined", "Undefined"])
def test_blank_or_undefined_definitions_are_skipped(definition: str) -> None:
    with pytest.raises(GpkgRowError, match="could not be read"):
        resolve_layer_transformer(
            _layer_with_srs(_srs(2180, "NONE", -1, definition=definition))
        )


def test_unparseable_definitions_are_refused() -> None:
    with pytest.raises(GpkgRowError, match="could not be read"):
        resolve_layer_transformer(
            _layer_with_srs(_srs(2180, "NONE", -1, definition="not a crs {{{"))
        )


# --- Property values ------------------------------------------------------


@pytest.mark.parametrize(
    ("value", "declared_type", "expected"),
    [
        (None, "TEXT", None),
        ("hello", "TEXT", "hello"),
        (7, "INTEGER", 7),
        (0, "BOOLEAN", False),
        (1, "BOOLEAN", True),
        (5, "BOOLEAN", 5),
        (7, "INTEGER", 7),
        (2**53 - 1, "INTEGER", 2**53 - 1),
        (2**53, "INTEGER", str(2**53)),
        (-(2**53), "INTEGER", str(-(2**53))),
        (1.5, "REAL", 1.5),
        (math.inf, "REAL", None),
        (-math.inf, "REAL", None),
        (math.nan, "REAL", None),
        (b"\x00\x01", "TEXT", None),
        (b"\x00\x01", "BLOB", None),
    ],
)
def test_property_value_conversion(
    value: object, declared_type: str, expected: object
) -> None:
    assert convert_property_value(value, declared_type) == expected


def test_boolean_conversion_requires_the_declared_type() -> None:
    assert convert_property_value(1, "INTEGER") == 1
    assert convert_property_value(1, "boolean") is True


# --- Row reading ----------------------------------------------------------


def test_rows_read_properties_and_skip_blob_columns(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "rows.gpkg",
        [
            GeoPackageTable(
                "places",
                columns=[
                    ("name", "TEXT"),
                    ("payload", "BLOB"),
                    ("flag", "BOOLEAN"),
                    ("big", "INTEGER"),
                    ("ratio", "REAL"),
                ],
                features=[
                    GeoPackageFeature(
                        geometry=gpkg_geometry(point_wkb(1, 2)),
                        values={
                            "name": "A",
                            "payload": b"\x00\x01",
                            "flag": 1,
                            "big": 2**60,
                            "ratio": math.inf,
                        },
                        fid=3,
                    )
                ],
            )
        ],
    )
    features = _read_features(path)
    assert len(features) == 1
    feature = features[0]
    assert feature["id"] == 3
    assert feature["geometry"] == {"type": "Point", "coordinates": [1.0, 2.0]}
    properties = feature["properties"]
    assert isinstance(properties, dict)
    assert properties == {
        "name": "A",
        "flag": True,
        "big": str(2**60),
        "ratio": None,
    }


def test_rows_are_ordered_by_the_primary_key(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "ordered.gpkg",
        [
            GeoPackageTable(
                "places",
                features=[
                    GeoPackageFeature(geometry=gpkg_geometry(point_wkb(5, 5)), fid=5),
                    GeoPackageFeature(geometry=gpkg_geometry(point_wkb(1, 1)), fid=1),
                ],
            )
        ],
    )
    features = _read_features(path)
    assert [feature["id"] for feature in features] == [1, 5]


def test_rows_without_a_primary_key_have_no_id(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "noid.gpkg",
        [
            GeoPackageTable(
                "places",
                primary_key=None,
                features=[GeoPackageFeature(geometry=gpkg_geometry(point_wkb(1, 2)))],
            )
        ],
    )
    features = _read_features(path)
    assert len(features) == 1
    assert "id" not in features[0]


def test_a_text_primary_key_is_not_used_as_the_feature_id(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "textpk.gpkg")
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute(
            'CREATE TABLE "roads" ("code" TEXT PRIMARY KEY, "geom" GEOMETRY, '
            '"name" TEXT)'
        )
        connection.execute(
            'INSERT INTO "roads" VALUES (?, ?, ?)',
            ("r-1", gpkg_geometry(point_wkb(1, 2)), "Main"),
        )
        connection.execute(
            "INSERT INTO gpkg_contents (table_name, data_type, identifier, srs_id) "
            "VALUES ('roads', 'features', 'roads', 4326)"
        )
        connection.execute(
            "INSERT INTO gpkg_geometry_columns VALUES "
            "('roads', 'geom', 'GEOMETRY', 4326, 0, 0)"
        )
    features = _read_features(path)
    assert len(features) == 1
    assert "id" not in features[0]
    properties = features[0]["properties"]
    assert isinstance(properties, dict)
    assert properties == {"name": "Main"}


def test_null_geometry_becomes_a_null_geojson_geometry(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "null.gpkg",
        [
            GeoPackageTable(
                "places",
                columns=[("name", "TEXT")],
                features=[GeoPackageFeature(geometry=None, values={"name": "A"})],
            )
        ],
    )
    features = _read_features(path)
    assert features[0]["geometry"] is None


def test_a_non_binary_geometry_value_is_refused(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "badgeom.gpkg",
        [
            GeoPackageTable(
                "places",
                features=[GeoPackageFeature(geometry=gpkg_geometry(point_wkb(1, 2)))],
            )
        ],
    )
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute("UPDATE places SET geom = 'not binary'")
    with pytest.raises(GpkgRowError, match="not binary"):
        _read_features(path)


def test_exceeding_max_features_names_the_layer(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "many.gpkg",
        [
            GeoPackageTable(
                "road_network",
                features=[
                    GeoPackageFeature(geometry=gpkg_geometry(point_wkb(i, i)))
                    for i in range(3)
                ],
            )
        ],
    )
    with pytest.raises(GpkgRowError, match="road_network"):
        _read_features(path, max_features=2)


def test_the_column_cap_is_refused_explicitly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(
        tmp_path / "wide.gpkg",
        [GeoPackageTable("wide", columns=[("a", "TEXT"), ("b", "TEXT")])],
    )
    monkeypatch.setattr(gpkg_rows, "GEOPACKAGE_MAX_COLUMNS", 3)
    with pytest.raises(GpkgRowError, match="too many columns"):
        _read_features(path)


def test_the_vertex_cap_is_enforced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(
        tmp_path / "vertices.gpkg",
        [
            GeoPackageTable(
                "places",
                features=[
                    GeoPackageFeature(geometry=gpkg_geometry(point_wkb(i, i)))
                    for i in range(4)
                ],
            )
        ],
    )
    monkeypatch.setattr(gpkg_rows, "MAX_TOTAL_VERTICES", 3)
    with pytest.raises(GpkgRowError, match="vertices"):
        _read_features(path)


def test_the_property_text_cap_is_enforced(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(
        tmp_path / "text.gpkg",
        [
            GeoPackageTable(
                "places",
                columns=[("name", "TEXT")],
                features=[
                    GeoPackageFeature(
                        geometry=gpkg_geometry(point_wkb(i, i)),
                        values={"name": "x" * 100},
                    )
                    for i in range(4)
                ],
            )
        ],
    )
    monkeypatch.setattr(gpkg_rows, "MAX_TOTAL_PROPERTY_BYTES", 250)
    with pytest.raises(GpkgRowError, match="property text"):
        _read_features(path)


def test_cancellation_stops_the_read(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "cancel.gpkg",
        [
            GeoPackageTable(
                "places",
                features=[GeoPackageFeature(geometry=gpkg_geometry(point_wkb(1, 2)))],
            )
        ],
    )
    with pytest.raises(GpkgRowError, match="cancelled"):
        _read_features(path, cancelled=lambda: True)


def test_a_passed_deadline_stops_the_read(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "deadline.gpkg",
        [
            GeoPackageTable(
                "places",
                features=[GeoPackageFeature(geometry=gpkg_geometry(point_wkb(1, 2)))],
            )
        ],
    )
    with pytest.raises(GpkgRowError, match="took too long"):
        _read_features(path, deadline=0.0)
