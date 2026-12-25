"""Read a GeoPackage as an untrusted SQLite file, with the standard library only.

``open_geopackage`` yields a connection that can only select, so a hostile file
cannot write, attach, recurse or call functions through it. Queries must qualify
every column with a table alias: SQLite reads an unknown ``"name"`` as a string
literal, while an unknown ``t."name"`` is an error.
"""

import sqlite3
import time
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from math import isfinite
from pathlib import Path
from typing import cast
from urllib.parse import quote

GEOPACKAGE_MAX_BYTES = 256 * 1024 * 1024
GEOPACKAGE_MAX_LAYERS = 1_000
GEOPACKAGE_MAX_COLUMNS = 500
GEOPACKAGE_MAX_VALUE_BYTES = 16 * 1024 * 1024

_MAX_NAME_LENGTH = 1_024
_PROGRESS_OPCODES = 1_000
_HARDENING_PRAGMAS = (
    "PRAGMA query_only=ON",
    "PRAGMA trusted_schema=OFF",
    "PRAGMA cell_size_check=ON",
    "PRAGMA mmap_size=0",
)
_NOT_A_GEOPACKAGE = "This file is not a GeoPackage."
_UNREADABLE = (
    "This GeoPackage could not be read. It may be damaged or use features "
    "that are not supported."
)


class GeoPackageError(ValueError):
    """A GeoPackage could not be read. The message is safe to show."""


@dataclass(frozen=True, slots=True)
class GeoPackageSrs:
    srs_id: int
    name: str
    organization: str
    organization_code: int
    definition: str
    definition_12_063: str | None


@dataclass(frozen=True, slots=True)
class GeoPackageLayer:
    name: str
    title: str
    description: str | None
    geometry_column: str
    geometry_type: str
    has_z: bool
    has_m: bool
    srs: GeoPackageSrs | None
    bounds: tuple[float, float, float, float] | None
    """``min_x, min_y, max_x, max_y`` in the layer's own coordinate system."""
    primary_key: str | None
    columns: tuple[tuple[str, str], ...]
    """Name and declared type of each column, the geometry and key included."""


@dataclass(frozen=True, slots=True)
class _Column:
    name: str
    declared_type: str
    in_primary_key: bool


def quote_identifier(name: str) -> str:
    """Quote a table or column name taken from the file for use in SQL."""

    if not name or "\x00" in name or len(name) > _MAX_NAME_LENGTH:
        raise GeoPackageError("A table or column name in this GeoPackage is not valid.")
    escaped = name.replace('"', '""')
    return f'"{escaped}"'


def _decode_text(raw: bytes) -> str:
    return raw.decode("utf-8", "replace")


def _authorize(
    action: int,
    first: str | None,
    second: str | None,
    database: str | None,
    source: str | None,
) -> int:
    if action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ):
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_FUNCTION and second == "count":
        return sqlite3.SQLITE_OK
    if action == sqlite3.SQLITE_PRAGMA and first == "table_info":
        return sqlite3.SQLITE_OK
    return sqlite3.SQLITE_DENY


def _message_for(error: sqlite3.Error) -> str:
    # Errors raised by the sqlite3 module itself carry no SQLite result code.
    code = cast(int | None, getattr(error, "sqlite_errorcode", None))
    if code == sqlite3.SQLITE_INTERRUPT:
        return "Reading this GeoPackage took too long and was stopped."
    if code == sqlite3.SQLITE_TOOBIG:
        megabytes = GEOPACKAGE_MAX_VALUE_BYTES // (1024 * 1024)
        return f"A value in this GeoPackage is larger than {megabytes} MiB."
    if code == sqlite3.SQLITE_NOTADB:
        return _NOT_A_GEOPACKAGE
    return _UNREADABLE


def _never_cancelled() -> bool:
    return False


@contextmanager
def open_geopackage(
    path: Path,
    *,
    timeout_seconds: float,
    cancelled: Callable[[], bool] = _never_cancelled,
) -> Iterator[sqlite3.Connection]:
    """Open a GeoPackage for reading; use the connection in the calling thread.

    Every SQLite error raised inside the block leaves it as ``GeoPackageError``.
    """

    try:
        byte_size = path.stat().st_size
    except OSError as error:
        raise GeoPackageError(_UNREADABLE) from error
    if byte_size > GEOPACKAGE_MAX_BYTES:
        megabytes = GEOPACKAGE_MAX_BYTES // (1024 * 1024)
        raise GeoPackageError(f"This GeoPackage is larger than {megabytes} MiB.")

    deadline = time.monotonic() + timeout_seconds

    def should_stop() -> bool:
        return time.monotonic() >= deadline or cancelled()

    # immutable=1 keeps SQLite from creating -wal and -shm files beside the input.
    uri = f"file:{quote(str(path))}?mode=ro&immutable=1"
    try:
        with closing(
            sqlite3.connect(uri, uri=True, isolation_level=None)
        ) as connection:
            for pragma in _HARDENING_PRAGMAS:
                connection.execute(pragma)
            connection.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
            connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, GEOPACKAGE_MAX_VALUE_BYTES)
            connection.text_factory = _decode_text
            # The authorizer goes in after the PRAGMAs, which it would refuse.
            connection.set_authorizer(_authorize)
            connection.set_progress_handler(should_stop, _PROGRESS_OPCODES)
            yield connection
    except sqlite3.Error as error:
        raise GeoPackageError(_message_for(error)) from error


def _table_columns(connection: sqlite3.Connection, table: str) -> list[_Column]:
    """Columns of a table or view; empty when there is no such table."""

    rows = cast(
        list[tuple[int, str, str, int, object, int]],
        connection.execute(f"PRAGMA table_info({quote_identifier(table)})").fetchall(),
    )
    return [
        _Column(name=name, declared_type=declared_type, in_primary_key=key > 0)
        for _, name, declared_type, _, _, key in rows
    ]


def _layer_columns(connection: sqlite3.Connection, table: str) -> list[_Column]:
    """Columns of a layer's table; empty when the table cannot be used."""

    try:
        return _table_columns(connection, table)
    except sqlite3.OperationalError as error:
        # A view over a dropped table must not hide the file's other layers.
        if error.sqlite_errorcode != sqlite3.SQLITE_ERROR:
            raise
        return []


def _column_named(columns: list[_Column], name: str) -> _Column | None:
    # SQLite matches identifiers without regard to case.
    for column in columns:
        if column.name.lower() == name.lower():
            return column
    return None


def _text(value: object) -> str:
    return value if isinstance(value, str) else ""


def _integer(value: object) -> int:
    return value if isinstance(value, int) else 0


def _bounds(
    values: tuple[object, object, object, object],
) -> tuple[float, float, float, float] | None:
    numbers: list[float] = []
    for value in values:
        if not isinstance(value, int | float) or not isfinite(value):
            return None
        numbers.append(float(value))
    min_x, min_y, max_x, max_y = numbers
    if min_x > max_x or min_y > max_y:
        return None
    return min_x, min_y, max_x, max_y


def list_vector_layers(
    connection: sqlite3.Connection,
) -> tuple[GeoPackageLayer, ...]:
    """Describe the feature layers, ordered by name.

    Rows naming a missing table or geometry column are skipped.
    """

    if not _table_columns(connection, "gpkg_contents"):
        raise GeoPackageError(_NOT_A_GEOPACKAGE)
    # A GeoPackage that holds only tiles has no geometry column table.
    if not _table_columns(connection, "gpkg_geometry_columns"):
        return ()

    srs_columns = _table_columns(connection, "gpkg_spatial_ref_sys")
    definition_12_063 = "NULL"
    if _column_named(srs_columns, "definition_12_063") is not None:
        definition_12_063 = 's."definition_12_063"'
    rows = cast(
        list[tuple[object, ...]],
        connection.execute(
            'SELECT c."table_name", c."identifier", c."description", '
            'c."min_x", c."min_y", c."max_x", c."max_y", '
            'g."column_name", g."geometry_type_name", g."z", g."m", '
            's."srs_id", s."srs_name", s."organization", '
            f's."organization_coordsys_id", s."definition", {definition_12_063} '
            'FROM "gpkg_contents" AS c '
            'JOIN "gpkg_geometry_columns" AS g ON g."table_name" = c."table_name" '
            'LEFT JOIN "gpkg_spatial_ref_sys" AS s ON s."srs_id" = g."srs_id" '
            "WHERE c.\"data_type\" = 'features' "
            'ORDER BY c."table_name", g."column_name" '
            "LIMIT ?",
            (GEOPACKAGE_MAX_LAYERS,),
        ).fetchall(),
    )

    layers: dict[str, GeoPackageLayer] = {}
    for row in rows:
        (
            table,
            identifier,
            description,
            min_x,
            min_y,
            max_x,
            max_y,
            geometry_column_name,
            geometry_type,
            z,
            m,
            srs_id,
            srs_name,
            organization,
            organization_code,
            definition,
            definition_wkt2,
        ) = row
        if not isinstance(table, str) or table in layers:
            continue
        columns = _layer_columns(connection, table)
        geometry_column = _column_named(columns, _text(geometry_column_name))
        if geometry_column is None:
            continue

        srs: GeoPackageSrs | None = None
        if isinstance(srs_id, int):
            srs = GeoPackageSrs(
                srs_id=srs_id,
                name=_text(srs_name),
                organization=_text(organization),
                organization_code=_integer(organization_code),
                definition=_text(definition),
                definition_12_063=_text(definition_wkt2) or None,
            )
        key_columns = [column.name for column in columns if column.in_primary_key]
        layers[table] = GeoPackageLayer(
            name=table,
            title=_text(identifier).strip() or table,
            description=_text(description).strip() or None,
            geometry_column=geometry_column.name,
            geometry_type=_text(geometry_type),
            has_z=_integer(z) > 0,
            has_m=_integer(m) > 0,
            srs=srs,
            bounds=_bounds((min_x, min_y, max_x, max_y)),
            primary_key=key_columns[0] if len(key_columns) == 1 else None,
            columns=tuple(
                (column.name, column.declared_type)
                for column in columns[:GEOPACKAGE_MAX_COLUMNS]
            ),
        )
    return tuple(layers.values())


def count_features(connection: sqlite3.Connection, layer: GeoPackageLayer) -> int:
    # Without a WHERE clause SQLite counts in one opcode, which the progress
    # handler never interrupts.
    row = cast(
        tuple[int],
        connection.execute(
            f"SELECT COUNT(*) FROM {quote_identifier(layer.name)} AS t WHERE 1"
        ).fetchone(),
    )
    return row[0]


__all__ = [
    "GEOPACKAGE_MAX_BYTES",
    "GEOPACKAGE_MAX_COLUMNS",
    "GEOPACKAGE_MAX_LAYERS",
    "GEOPACKAGE_MAX_VALUE_BYTES",
    "GeoPackageError",
    "GeoPackageLayer",
    "GeoPackageSrs",
    "count_features",
    "list_vector_layers",
    "open_geopackage",
    "quote_identifier",
]
