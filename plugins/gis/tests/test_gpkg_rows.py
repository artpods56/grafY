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
from pyproj import CRS, Transformer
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
    ("shape", "work"),
    [
        ("POINT(1 2)", 1),
        ("LINESTRING(0 0,1 1)", 2),
        ("POLYGON((0 0,1 0,1 1,0 0))", 5),
        ("POLYGON((0 0,1 0,1 1,0 0),(.1 .1,.2 .1,.2 .2,.1 .1))", 25),
        ("MULTIPOINT(0 0,1 1)", 19),
        ("MULTILINESTRING((0 0,1 1),(2 2,3 3))", 21),
        ("MULTIPOLYGON(((0 0,1 0,1 1,0 0)))", 6),
        ("GEOMETRYCOLLECTION(POINT(1 1),MULTILINESTRING((0 0,1 1)))", 36),
        ("GEOMETRYCOLLECTION EMPTY", 0),
        ("POINT EMPTY", 1),
        ("POLYGON EMPTY", 0),
    ],
)
def test_scan_counts_work_in_both_flavours_and_byte_orders(
    shape: str,
    work: int,
    flavor: Literal["iso", "extended"],
    byte_order: Literal[0, 1],
) -> None:
    assert scan_wkb(_wkb(shape, flavor=flavor, byte_order=byte_order)) == work


@pytest.mark.parametrize(
    ("shape", "output_dimension", "work"),
    [
        ("POINT Z (1 2 3)", 3, 1),
        ("POINT M (1 2 3)", 3, 1),
        ("POINT ZM (1 2 3 4)", 4, 1),
        ("LINESTRING Z (0 0 5,1 1 5)", 3, 2),
        ("POLYGON Z ((0 0 1,1 0 1,1 1 1,0 0 1))", 3, 5),
        ("MULTIPOLYGON Z (((0 0 1,1 0 1,1 1 1,0 0 1)))", 3, 6),
    ],
)
def test_scan_handles_z_and_m_dimensions(
    shape: str, output_dimension: Literal[2, 3, 4], work: int
) -> None:
    assert scan_wkb(_wkb(shape, output_dimension=output_dimension)) == work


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
    # The first child costs one, the six nested ones 16 each, and the point one.
    assert scan_wkb(blob) == 1 + 6 * 16 + 1


def test_scan_rejects_nesting_one_level_past_the_limit() -> None:
    blob = b"".join(struct.pack("<BII", 1, 7, 1) for _ in range(8))
    blob += point_wkb(1, 2)
    with pytest.raises(GpkgRowError, match="too deep"):
        scan_wkb(blob)


_EMPTY_RINGS = struct.pack("<BII", 1, 3, 1_000_000) + bytes(4 * 1_000_000)
_EMPTY_CHILDREN = struct.pack("<BII", 1, 7, 10_000) + (
    struct.pack("<BII", 1, 7, 0) * 10_000
)


@pytest.mark.parametrize(
    ("blob", "work"),
    [
        pytest.param(_EMPTY_RINGS, 1 + 999_999 * 16, id="empty-rings"),
        pytest.param(_EMPTY_CHILDREN, 1 + 9_999 * 16, id="empty-children"),
    ],
)
def test_scan_charges_empty_rings_and_children(blob: bytes, work: int) -> None:
    assert scan_wkb(blob, max_work=work) == work
    with pytest.raises(GpkgRowError, match="too many vertices, rings and parts"):
        scan_wkb(blob, max_work=1_000)


def test_a_flood_of_empty_collections_is_refused_within_the_default_budget() -> None:
    count = 130_000
    blob = struct.pack("<BII", 1, 7, count) + struct.pack("<BII", 1, 7, 0) * count

    with pytest.raises(GpkgRowError, match="too many vertices, rings and parts"):
        scan_wkb(blob)


def test_simple_multipolygons_cost_one_unit_for_each_object() -> None:
    blob = _wkb("MULTIPOLYGON(((0 0,1 0,1 1,0 0)))")

    work = scan_wkb(blob)

    # One part, one ring and four vertices: ordinary layers are not penalised.
    assert work == 6


@pytest.mark.parametrize("blob", [_EMPTY_RINGS, _EMPTY_CHILDREN])
def test_work_over_the_budget_is_refused_before_shapely_runs(
    monkeypatch: pytest.MonkeyPatch, blob: bytes
) -> None:
    parsed: list[bytes] = []
    monkeypatch.setattr(gpkg_rows, "_from_wkb", parsed.append)

    with pytest.raises(GpkgRowError, match="too many"):
        decode_gpkg_geometry(gpkg_geometry(blob), transformer=None, max_work=1_000)

    assert parsed == []


def test_the_work_budget_runs_across_rows(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    polygon = gpkg_geometry(_wkb("POLYGON((0 0,1 0,1 1,0 0))"))
    path = write_geopackage(
        tmp_path / "work.gpkg",
        [GeoPackageTable("areas", features=[GeoPackageFeature(polygon)] * 2)],
    )
    parsed: list[bytes] = []
    original = gpkg_rows._from_wkb  # pyright: ignore[reportPrivateUsage]

    def parse(wkb: bytes) -> object:
        parsed.append(wkb)
        return original(wkb)

    monkeypatch.setattr(gpkg_rows, "_from_wkb", parse)
    monkeypatch.setattr(gpkg_rows, "MAX_TOTAL_VERTICES", 9)

    with pytest.raises(GpkgRowError, match='"areas" has more than 9 vertices'):
        _read_features(path)

    assert len(parsed) == 1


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
        _layer_with_srs(_srs(2180, "NONE", -1, definition=CRS.from_epsg(2180).to_wkt()))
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
                definition=CRS.from_epsg(3857).to_wkt(),
                definition_12_063=CRS.from_epsg(2180).to_wkt(),
            )
        )
    )
    assert transformer is not None
    longitude, _ = transformer.transform(500_000, 300_000)
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)


@pytest.mark.parametrize(
    "srs",
    [
        pytest.param(_srs(1, "  epsg ", 2180), id="padded-authority"),
        pytest.param(
            _srs(1, "NONE", 0, definition=CRS.from_epsg(2180).to_wkt("WKT1_GDAL")),
            id="wkt1",
        ),
    ],
)
def test_usable_systems_build_a_transformer(srs: GeoPackageSrs) -> None:
    transformer = resolve_layer_transformer(_layer_with_srs(srs))

    assert transformer is not None
    longitude, _ = transformer.transform(500_000, 300_000)
    assert math.isclose(longitude, 19.0, abs_tol=1e-6)


_WKT_2180 = CRS.from_epsg(2180).to_wkt()
_PROJ4_TOWGS = "+proj=longlat +ellps=GRS80 +nadgrids=/nonexistent"


def _with_extension(name: str) -> str:
    wkt = CRS.from_epsg(2180).to_wkt("WKT1_GDAL")
    return f'{wkt[:-1]},EXTENSION["{name}","{_PROJ4_TOWGS}"]]'


@pytest.mark.parametrize(
    "definition",
    [
        pytest.param(_PROJ4_TOWGS, id="proj4-string"),
        pytest.param("+nadgrids=/nonexistent", id="nadgrids"),
        pytest.param("EPSG:2180", id="authority-string"),
        pytest.param(_with_extension("PROJ4"), id="proj4-extension"),
        pytest.param(_with_extension("PROJ4_GRIDS"), id="grids-extension"),
        pytest.param(
            _WKT_2180[:-1] + ',PARAMETERFILE["Grid","/nonexistent"]]',
            id="parameter-file",
        ),
        pytest.param(
            _WKT_2180.replace(
                'METHOD["Transverse Mercator"',
                'METHOD["PROJ tinshift file=/nonexistent"',
            ),
            id="proj-method",
        ),
        pytest.param(_WKT_2180 + " " * 32 * 1024 + "x", id="too-long"),
    ],
)
def test_definitions_that_could_open_files_are_refused(definition: str) -> None:
    with pytest.raises(GpkgRowError, match="could not be read"):
        resolve_layer_transformer(
            _layer_with_srs(_srs(1, "NONE", 0, definition=definition))
        )


@pytest.mark.parametrize(
    ("srs", "message"),
    [
        pytest.param(
            _srs(1, "+nadgrids=/nonexistent", 4326),
            "could not be read",
            id="injected-authority",
        ),
        pytest.param(_srs(1, "EPSG", 999_999), "could not be read", id="unknown-code"),
        pytest.param(
            _srs(1, "NONE", 0, definition='LOCAL_CS["Site",UNIT["metre",1]]'),
            "could not be read",
            id="local",
        ),
        pytest.param(_srs(1, "EPSG", 5701), "not a geographic", id="vertical"),
        pytest.param(_srs(1, "EPSG", 4978), "not a geographic", id="geocentric"),
    ],
)
def test_unusable_systems_are_refused(srs: GeoPackageSrs, message: str) -> None:
    with pytest.raises(GpkgRowError, match=message):
        resolve_layer_transformer(_layer_with_srs(srs))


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


def _add_roads(path: Path, key_type: str) -> None:
    """A table whose primary key is not SQLite's integer row id."""

    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute(
            f'CREATE TABLE "roads" ("code" {key_type} PRIMARY KEY, '
            '"geom" GEOMETRY, "name" TEXT)'
        )
        connection.execute(
            'INSERT INTO "roads" VALUES (?, ?, ?)',
            ("r-1", gpkg_geometry(point_wkb(1, 2)), "Main"),
        )
        _register_layer(connection, "roads")


def _register_layer(connection: sqlite3.Connection, name: str) -> None:
    connection.execute(
        "INSERT INTO gpkg_contents (table_name, data_type, identifier, srs_id) "
        "VALUES (?, 'features', ?, 4326)",
        (name, name),
    )
    connection.execute(
        "INSERT INTO gpkg_geometry_columns VALUES (?, 'geom', 'GEOMETRY', 4326, 0, 0)",
        (name,),
    )


@pytest.mark.parametrize("key_type", ["TEXT", "INT"])
def test_a_text_primary_key_stays_a_property(tmp_path: Path, key_type: str) -> None:
    path = write_geopackage(tmp_path / "textpk.gpkg")
    _add_roads(path, key_type)

    features = _read_features(path)

    assert len(features) == 1
    assert "id" not in features[0]
    assert features[0]["properties"] == {"code": "r-1", "name": "Main"}


def test_a_view_keeps_its_untyped_expression_columns(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "view.gpkg")
    _add_roads(path, "TEXT")
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute(
            "CREATE VIEW labelled AS SELECT code, geom, name || '!' AS label FROM roads"
        )
        _register_layer(connection, "labelled")

    with open_geopackage(path, timeout_seconds=10) as connection:
        (view, _) = list_vector_layers(connection)
        features = read_layer_features(
            connection,
            view,
            max_features=10,
            transformer=None,
            cancelled=lambda: False,
            deadline=float("inf"),
        )

    assert features[0]["properties"] == {"code": "r-1", "label": "Main!"}


def test_a_view_cannot_repeat_a_large_value_across_columns(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(
        tmp_path / "wide.gpkg",
        [
            GeoPackageTable(
                "places",
                columns=[("body", "TEXT")],
                features=[
                    GeoPackageFeature(
                        gpkg_geometry(point_wkb(1, 2)), {"body": "x" * 10_000}
                    )
                ],
            )
        ],
    )
    copies = ", ".join(f"body || '{i}' AS c{i}" for i in range(20))
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute(f"CREATE VIEW wide AS SELECT geom, {copies} FROM places")
        _register_layer(connection, "wide")
    monkeypatch.setattr(gpkg_rows, "MAX_VIEW_ROW_BYTES", 100_000)

    with open_geopackage(path, timeout_seconds=10) as connection:
        (_, view) = list_vector_layers(connection)
        limit_before = connection.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)
        with pytest.raises(GpkgRowError, match='View "wide" has a value too large'):
            read_layer_features(
                connection,
                view,
                max_features=10,
                transformer=None,
                cancelled=lambda: False,
                deadline=float("inf"),
            )
        limit_after = connection.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)

    assert limit_after == limit_before


@pytest.mark.parametrize(
    ("x", "y", "coordinates"),
    [
        pytest.param(180.00000000000006, 2.0, [180.0, 2.0], id="antimeridian"),
        pytest.param(1.0, -90.0000000005, [1.0, -90.0], id="south-pole"),
    ],
)
def test_rounding_overshoots_are_clamped(
    x: float, y: float, coordinates: list[float]
) -> None:
    geometry, _ = decode_gpkg_geometry(gpkg_geometry(point_wkb(x, y)), transformer=None)

    assert geometry == {"type": "Point", "coordinates": coordinates}


@pytest.mark.parametrize(
    ("primary_key", "feature"),
    [
        pytest.param("fid", "Feature with id 2", id="id"),
        pytest.param(None, "Feature in row 2", id="row"),
    ],
)
def test_coordinates_outside_wgs84_name_the_feature(
    tmp_path: Path, primary_key: str | None, feature: str
) -> None:
    path = write_geopackage(
        tmp_path / "outside.gpkg",
        [
            GeoPackageTable(
                "places",
                primary_key=primary_key,
                features=[
                    GeoPackageFeature(gpkg_geometry(point_wkb(1, 2))),
                    GeoPackageFeature(gpkg_geometry(point_wkb(181.0, 2))),
                ],
            )
        ],
    )

    with pytest.raises(GpkgRowError) as raised:
        _read_features(path)

    assert str(raised.value).startswith(f'{feature} of layer "places": ')
    assert "outside WGS84" in str(raised.value)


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


@pytest.mark.parametrize("declared_type", ["TEXT", "BLOB"])
def test_a_column_name_that_cannot_be_quoted_refuses_the_layer(
    tmp_path: Path, declared_type: str
) -> None:
    path = write_geopackage(
        tmp_path / "unnamed.gpkg",
        [GeoPackageTable("places", columns=[("", declared_type)])],
    )

    with pytest.raises(GpkgRowError, match="empty or too long"):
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
    with pytest.raises(GpkgRowError, match="property data"):
        _read_features(path)


@pytest.mark.parametrize("value", [None, 1, 1.5])
def test_values_without_text_still_count_against_the_property_cap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: object
) -> None:
    columns = [(f"c{i}", "INTEGER") for i in range(20)]
    feature = GeoPackageFeature(None, {name: value for name, _ in columns})
    path = write_geopackage(
        tmp_path / "nulls.gpkg",
        [GeoPackageTable("places", columns=columns, features=[feature] * 3)],
    )
    monkeypatch.setattr(gpkg_rows, "MAX_TOTAL_PROPERTY_BYTES", 500)

    with pytest.raises(GpkgRowError, match="property data"):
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
