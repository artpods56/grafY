"""Write small GeoPackages with the standard library.

Geometries are raw bytes: wrap WKB with ``gpkg_geometry``, or pass anything else
to build a broken file. Edit the written database with ``sqlite3`` for shapes a
conforming writer would not produce.
"""

import sqlite3
import struct
from collections.abc import Mapping, Sequence
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

_ENVELOPE_CODES = {0: 0, 4: 1, 6: 2, 8: 4}


@dataclass(frozen=True, slots=True)
class GeoPackageSrsRow:
    srs_id: int
    organization: str
    organization_coordsys_id: int
    definition: str = "undefined"
    srs_name: str = "Test coordinate system"
    definition_12_063: str | None = None


DEFAULT_SRS_ROWS = (
    GeoPackageSrsRow(-1, "NONE", -1),
    GeoPackageSrsRow(0, "NONE", 0),
    GeoPackageSrsRow(4326, "EPSG", 4326),
)


@dataclass(frozen=True, slots=True)
class GeoPackageFeature:
    geometry: bytes | None
    values: Mapping[str, object] = field(default_factory=dict[str, object])
    fid: int | None = None


@dataclass(frozen=True, slots=True)
class GeoPackageTable:
    """One feature layer: its table and its rows in the metadata tables."""

    name: str
    columns: Sequence[tuple[str, str]] = ()
    """Name and declared type of each attribute column."""
    features: Sequence[GeoPackageFeature] = ()
    geometry_column: str = "geom"
    geometry_type: str = "GEOMETRY"
    srs_id: int = 4326
    identifier: str | None = None
    description: str = ""
    bounds: tuple[float, float, float, float] | None = None
    z: int = 0
    m: int = 0
    primary_key: str | None = "fid"


def point_wkb(x: float, y: float) -> bytes:
    return struct.pack("<BIdd", 1, 1, x, y)


def gpkg_geometry(
    wkb: bytes,
    *,
    srs_id: int = 4326,
    envelope: Sequence[float] = (),
    envelope_code: int | None = None,
    byte_order: Literal["little", "big"] = "little",
    empty: bool = False,
    extended: bool = False,
    version: int = 0,
) -> bytes:
    """Prefix WKB with a GeoPackage binary header.

    The envelope code follows the envelope length. Pass it for an XYM envelope
    (3) or for a header that is wrong on purpose.
    """

    code = _ENVELOPE_CODES[len(envelope)] if envelope_code is None else envelope_code
    little = byte_order == "little"
    flags = int(little) | (code << 1) | (int(empty) << 4) | (int(extended) << 5)
    order = "<" if little else ">"
    header = struct.pack(
        f"{order}2sBBi{len(envelope)}d", b"GP", version, flags, srs_id, *envelope
    )
    return header + wkb


def write_geopackage(
    path: Path,
    tables: Sequence[GeoPackageTable] = (),
    *,
    srs: Sequence[GeoPackageSrsRow] = (),
    application_id: bytes = b"GPKG",
    wal: bool = False,
) -> Path:
    """Write a new GeoPackage at ``path``.

    ``srs`` adds to the three rows every GeoPackage has. The optional
    ``definition_12_063`` column exists only when one of them sets it. A WAL file
    is left checkpointed, as an uploaded one is.
    """

    srs_rows = (*DEFAULT_SRS_ROWS, *srs)
    with_wkt2 = any(row.definition_12_063 is not None for row in srs_rows)
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        if wal:
            connection.execute("PRAGMA journal_mode=WAL")
        signed_id = int.from_bytes(application_id, "big", signed=True)
        connection.execute(f"PRAGMA application_id={signed_id}")
        connection.execute("BEGIN")
        _write_metadata_tables(connection, with_wkt2=with_wkt2)
        for row in srs_rows:
            _write_srs(connection, row, with_wkt2=with_wkt2)
        for table in tables:
            _write_table(connection, table)
        connection.execute("COMMIT")
    return path


def _quoted(name: str) -> str:
    escaped = name.replace('"', '""')
    return f'"{escaped}"'


def _write_metadata_tables(connection: sqlite3.Connection, *, with_wkt2: bool) -> None:
    wkt2_column = ", definition_12_063 TEXT" if with_wkt2 else ""
    connection.execute(
        "CREATE TABLE gpkg_spatial_ref_sys ("
        "srs_name TEXT NOT NULL, srs_id INTEGER PRIMARY KEY, "
        "organization TEXT NOT NULL, organization_coordsys_id INTEGER NOT NULL, "
        f"definition TEXT NOT NULL, description TEXT{wkt2_column})"
    )
    connection.execute(
        "CREATE TABLE gpkg_contents ("
        "table_name TEXT NOT NULL PRIMARY KEY, data_type TEXT NOT NULL, "
        "identifier TEXT UNIQUE, description TEXT DEFAULT '', "
        "last_change DATETIME NOT NULL DEFAULT '2026-01-01T00:00:00.000Z', "
        "min_x DOUBLE, min_y DOUBLE, max_x DOUBLE, max_y DOUBLE, srs_id INTEGER)"
    )
    connection.execute(
        "CREATE TABLE gpkg_geometry_columns ("
        "table_name TEXT NOT NULL, column_name TEXT NOT NULL, "
        "geometry_type_name TEXT NOT NULL, srs_id INTEGER NOT NULL, "
        "z TINYINT NOT NULL, m TINYINT NOT NULL, "
        "PRIMARY KEY (table_name, column_name))"
    )


def _write_srs(
    connection: sqlite3.Connection, row: GeoPackageSrsRow, *, with_wkt2: bool
) -> None:
    values: list[object] = [
        row.srs_name,
        row.srs_id,
        row.organization,
        row.organization_coordsys_id,
        row.definition,
        None,
    ]
    if with_wkt2:
        values.append(row.definition_12_063 or "undefined")
    placeholders = ", ".join("?" for _ in values)
    connection.execute(
        f"INSERT INTO gpkg_spatial_ref_sys VALUES ({placeholders})", values
    )


def _write_table(connection: sqlite3.Connection, table: GeoPackageTable) -> None:
    definitions = [f"{_quoted(table.geometry_column)} {table.geometry_type}"]
    definitions.extend(
        f"{_quoted(name)} {declared_type}" for name, declared_type in table.columns
    )
    if table.primary_key is not None:
        key = f"{_quoted(table.primary_key)} INTEGER PRIMARY KEY AUTOINCREMENT"
        definitions.insert(0, key)
    connection.execute(f"CREATE TABLE {_quoted(table.name)} ({', '.join(definitions)})")

    for feature in table.features:
        cells: dict[str, object] = {table.geometry_column: feature.geometry}
        cells.update(feature.values)
        if feature.fid is not None and table.primary_key is not None:
            cells[table.primary_key] = feature.fid
        names = ", ".join(_quoted(name) for name in cells)
        placeholders = ", ".join("?" for _ in cells)
        connection.execute(
            f"INSERT INTO {_quoted(table.name)} ({names}) VALUES ({placeholders})",
            list(cells.values()),
        )

    min_x, min_y, max_x, max_y = table.bounds or (None, None, None, None)
    connection.execute(
        "INSERT INTO gpkg_contents (table_name, data_type, identifier, description, "
        "min_x, min_y, max_x, max_y, srs_id) "
        "VALUES (?, 'features', ?, ?, ?, ?, ?, ?, ?)",
        (
            table.name,
            table.identifier or table.name,
            table.description,
            min_x,
            min_y,
            max_x,
            max_y,
            table.srs_id,
        ),
    )
    connection.execute(
        "INSERT INTO gpkg_geometry_columns VALUES (?, ?, ?, ?, ?, ?)",
        (
            table.name,
            table.geometry_column,
            table.geometry_type,
            table.srs_id,
            table.z,
            table.m,
        ),
    )


__all__ = [
    "DEFAULT_SRS_ROWS",
    "GeoPackageFeature",
    "GeoPackageSrsRow",
    "GeoPackageTable",
    "gpkg_geometry",
    "point_wkb",
    "write_geopackage",
]
