"""Read a GeoPackage as an untrusted SQLite file, with the standard library only.

``open_geopackage`` yields a connection that can only select, so a hostile file
cannot write, attach, recurse or call functions through it, nor read a virtual
table. Time and memory are bounded, and temporary data stays in memory, so reading
writes nothing to disk. Queries must qualify every column with a table alias: SQLite
reads an unknown ``"name"`` as a string literal, while an unknown ``t."name"`` is an
error.
"""

import re
import sqlite3
import time
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from math import isfinite
from pathlib import Path
from typing import Protocol, cast
from urllib.parse import quote

GEOPACKAGE_MAX_BYTES = 256 * 1024 * 1024
GEOPACKAGE_MAX_LAYERS = 1_000
GEOPACKAGE_MAX_COLUMNS = 500
GEOPACKAGE_MAX_VALUE_BYTES = 16 * 1024 * 1024
GEOPACKAGE_MAX_METADATA_BYTES = 4 * 1024 * 1024
"""Most text one layer listing keeps, column names included."""
GEOPACKAGE_MAX_CRS_WKT_LENGTH = 32 * 1024

_MAX_METADATA_VALUE_BYTES = 256 * 1024
_MAX_NAME_LENGTH = 1_024
_PROGRESS_OPCODES = 1_000
_MAX_HEAP_BYTES = 256 * 1024 * 1024
"""SQLite's memory ceiling, shared by every connection in the process."""
_MAX_STATEMENT_BYTES = 256 * 1024
_MAX_EXPRESSION_DEPTH = 64
_MAX_COMPOUND_SELECTS = 16
_MAX_STATEMENT_COLUMNS = GEOPACKAGE_MAX_COLUMNS + 5
_MAX_COUNT_VALUE_BYTES = 256 * 1024
_HARDENING_PRAGMAS = (
    # First, so that loading the schema is bounded too. SQLite can only lower
    # this limit, never raise it, so it stays in force for the life of the process.
    f"PRAGMA hard_heap_limit={_MAX_HEAP_BYTES}",
    "PRAGMA temp_store=MEMORY",
    "PRAGMA query_only=ON",
    "PRAGMA trusted_schema=OFF",
    "PRAGMA cell_size_check=ON",
    "PRAGMA mmap_size=0",
    "PRAGMA cache_size=-8000",
)
_NOT_A_GEOPACKAGE = "This file is not a GeoPackage."
_UNREADABLE = (
    "This GeoPackage could not be read. It may be damaged or use features "
    "that are not supported."
)
_METADATA_TOO_LARGE = "The layer metadata in this GeoPackage is too large."
_OUT_OF_MEMORY = "This GeoPackage needed too much memory to read."
# Whitespace and comments, as SQLite's tokenizer skips them. Possessive, so that a
# long comment cannot make matching backtrack.
_SQL_GAP = r"(?>[\s\ufeff]|--[^\n]*+|/\*(?s:.*?)(?:\*/|\Z))"
_VIRTUAL_TABLE_SQL = re.compile(
    rf"{_SQL_GAP}*+CREATE{_SQL_GAP}++VIRTUAL{_SQL_GAP}++TABLE", re.IGNORECASE
)
_VIEW_SQL = re.compile(
    rf"{_SQL_GAP}*+CREATE{_SQL_GAP}++(?:TEMP(?:ORARY)?{_SQL_GAP}++)?VIEW",
    re.IGNORECASE,
)
_AUTHORITY_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
# WKT keywords of geographic, projected, bound and compound systems.
_WKT_START = re.compile(
    r"(GEOGCS|GEOGCRS|GEOGRAPHICCRS|GEODCRS|GEODETICCRS|PROJCS|PROJCRS"
    r"|PROJECTEDCRS|BOUNDCRS|COMPOUNDCRS|COMPD_CS)\s*[\[(]",
    re.IGNORECASE,
)
# What makes PROJ open a server file named by the definition: PROJ4 extensions,
# grid and parameter files, and method names such as "PROJ tinshift file=...",
# which PROJ runs as a pipeline step.
_WKT_REFUSED = re.compile(
    r'EXTENSION|GRIDS|PARAMETERFILE|["\u201c]\s*PROJ[\s-]', re.IGNORECASE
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
    is_view: bool = False

    @property
    def has_invalid_column_names(self) -> bool:
        """Whether a column's name cannot be quoted, so the layer is unreadable."""

        return not all(_is_valid_identifier(name) for name, _ in self.columns)


@dataclass(frozen=True, slots=True)
class _Column:
    name: str
    declared_type: str
    in_primary_key: bool


def _is_valid_identifier(name: str) -> bool:
    return bool(name) and "\x00" not in name and len(name) <= _MAX_NAME_LENGTH


def quote_identifier(name: str) -> str:
    """Quote a table or column name taken from the file for use in SQL."""

    if not _is_valid_identifier(name):
        raise GeoPackageError("A table or column name in this GeoPackage is not valid.")
    escaped = name.replace('"', '""')
    return f'"{escaped}"'


def _decode_text(raw: bytes) -> str:
    return raw.decode("utf-8", "replace")


class CoordinateSystem(Protocol):
    """What the resolver needs from a parsed CRS, as ``pyproj.CRS`` provides it."""

    @property
    def is_geographic(self) -> bool: ...

    @property
    def is_projected(self) -> bool: ...


def srs_authority(srs: GeoPackageSrs) -> tuple[str, int] | None:
    """The registry entry the file names, such as ``("EPSG", 2180)``."""

    organization = srs.organization.strip().upper()
    if not _AUTHORITY_NAME.fullmatch(organization) or organization == "NONE":
        return None
    if srs.organization_code <= 0:
        return None
    return organization, srs.organization_code


def _safe_wkt(definition: str | None) -> str | None:
    """A definition that is WKT and cannot make PROJ open files, else ``None``."""

    candidate = (definition or "").strip()
    if len(candidate) > GEOPACKAGE_MAX_CRS_WKT_LENGTH:
        return None
    if not _WKT_START.match(candidate) or _WKT_REFUSED.search(candidate):
        return None
    return candidate


def resolve_coordinate_system[CrsT: CoordinateSystem](
    srs: GeoPackageSrs | None,
    *,
    from_authority: Callable[[str, int], CrsT],
    from_wkt: Callable[[str], CrsT],
) -> CrsT:
    """Resolve a layer's CRS by authority first, then by its WKT definitions.

    Pass ``pyproj.CRS.from_authority`` and ``pyproj.CRS.from_wkt``. File text
    must never reach a parser that accepts PROJ strings or paths, such as
    ``CRS.from_user_input``. Only geographic and projected systems are usable.
    """

    # 0 and -1 are the specification's "undefined" systems.
    if srs is None or srs.srs_id in (0, -1):
        raise GeoPackageError("This layer has no coordinate system.")
    crs: CrsT | None = None
    authority = srs_authority(srs)
    if authority is not None:
        try:
            crs = from_authority(*authority)
        except Exception:
            crs = None
    if crs is None:
        for definition in (srs.definition_12_063, srs.definition):
            wkt = _safe_wkt(definition)
            if wkt is None:
                continue
            try:
                crs = from_wkt(wkt)
                break
            except Exception:
                continue
    if crs is None:
        raise GeoPackageError("This layer's coordinate system could not be read.")
    if not (crs.is_geographic or crs.is_projected):
        raise GeoPackageError(
            "This layer's coordinate system is not a geographic or projected one."
        )
    return crs


def _schema_objects(
    connection: sqlite3.Connection,
) -> tuple[frozenset[str], frozenset[str]]:
    """Lower-cased names of the virtual tables and of the views.

    SQLite builds each object from its ``CREATE`` statement and does not care how
    the ``type`` column is spelled, so the statement decides what an object is.
    """

    virtual: set[str] = set()
    views: set[str] = set()
    cursor = connection.execute(
        'SELECT s."type", s."name", s."rootpage", s."sql" FROM "sqlite_schema" AS s'
    )
    for kind, name, rootpage, sql in cursor:
        # SQLite reads a BLOB here as text, so a row that is not text could hide
        # an object from these checks.
        if not isinstance(kind, str) or not isinstance(name, str):
            raise GeoPackageError(_UNREADABLE)
        if sql is not None and not isinstance(sql, str):
            raise GeoPackageError(_UNREADABLE)
        statement = sql or ""
        object_type = kind.lower()
        if _VIRTUAL_TABLE_SQL.match(statement):
            virtual.add(name.lower())
        elif object_type == "view" or _VIEW_SQL.match(statement):
            views.add(name.lower())
        elif object_type == "table" and rootpage == 0:
            # A virtual table has no b-tree of its own.
            virtual.add(name.lower())
    return frozenset(virtual), frozenset(views)


def _authorizer(
    virtual_tables: frozenset[str],
) -> Callable[[int, str | None, str | None, str | None, str | None], int]:
    def authorize(
        action: int,
        first: str | None,
        second: str | None,
        database: str | None,
        source: str | None,
    ) -> int:
        if action == sqlite3.SQLITE_SELECT:
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_READ:
            # Also reached through a view, so a view cannot run a virtual table.
            if first is not None and first.lower() in virtual_tables:
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_FUNCTION and second == "count":
            return sqlite3.SQLITE_OK
        if action == sqlite3.SQLITE_PRAGMA and first == "table_info":
            return sqlite3.SQLITE_OK
        return sqlite3.SQLITE_DENY

    return authorize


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

    Every SQLite error raised inside the block leaves it as ``GeoPackageError``,
    running out of memory included.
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
            connection.setconfig(sqlite3.SQLITE_DBCONFIG_DEFENSIVE, True)
            connection.setconfig(sqlite3.SQLITE_DBCONFIG_TRUSTED_SCHEMA, False)
            # Limits come first: some PRAGMAs load the schema, and SQLite checks
            # the file's CREATE statements against these as it parses them.
            connection.setlimit(sqlite3.SQLITE_LIMIT_ATTACHED, 0)
            connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, GEOPACKAGE_MAX_VALUE_BYTES)
            connection.setlimit(sqlite3.SQLITE_LIMIT_SQL_LENGTH, _MAX_STATEMENT_BYTES)
            connection.setlimit(sqlite3.SQLITE_LIMIT_EXPR_DEPTH, _MAX_EXPRESSION_DEPTH)
            connection.setlimit(
                sqlite3.SQLITE_LIMIT_COMPOUND_SELECT, _MAX_COMPOUND_SELECTS
            )
            for pragma in _HARDENING_PRAGMAS:
                connection.execute(pragma)
            connection.text_factory = _decode_text
            connection.set_progress_handler(should_stop, _PROGRESS_OPCODES)
            virtual_tables, _ = _schema_objects(connection)
            # Lowered once the schema is loaded: a table this wide is only one
            # layer that cannot be read, but a view or subquery is refused.
            connection.setlimit(sqlite3.SQLITE_LIMIT_COLUMN, _MAX_STATEMENT_COLUMNS)
            # The authorizer goes in after the PRAGMAs, which it would refuse.
            connection.set_authorizer(_authorizer(virtual_tables))
            yield connection
    except sqlite3.Error as error:
        raise GeoPackageError(_message_for(error)) from error
    except MemoryError as error:
        # How sqlite3 reports SQLITE_NOMEM, which the heap limit causes.
        raise GeoPackageError(_OUT_OF_MEMORY) from error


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


def _text_bytes(value: object) -> int:
    if isinstance(value, str):
        return len(value.encode("utf-8"))
    if isinstance(value, bytes):
        return len(value)
    return 0


def _check_metadata_size(byte_size: int) -> None:
    if byte_size > GEOPACKAGE_MAX_METADATA_BYTES:
        raise GeoPackageError(_METADATA_TOO_LARGE)


def _metadata_rows(
    connection: sqlite3.Connection, sql: str
) -> tuple[list[tuple[object, ...]], int]:
    """The layer rows of the metadata tables and the bytes they hold."""

    rows: list[tuple[object, ...]] = []
    byte_size = 0
    # Metadata is short text, so it is read under a much smaller value limit.
    connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, _MAX_METADATA_VALUE_BYTES)
    try:
        cursor = connection.execute(sql, (GEOPACKAGE_MAX_LAYERS,))
        for row in cast(Iterator[tuple[object, ...]], cursor):
            byte_size += sum(_text_bytes(value) for value in row)
            _check_metadata_size(byte_size)
            rows.append(row)
    except sqlite3.DataError as error:
        if error.sqlite_errorcode != sqlite3.SQLITE_TOOBIG:
            raise
        raise GeoPackageError(_METADATA_TOO_LARGE) from error
    finally:
        connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, GEOPACKAGE_MAX_VALUE_BYTES)
    return rows, byte_size


def list_vector_layers(
    connection: sqlite3.Connection,
) -> tuple[GeoPackageLayer, ...]:
    """Describe the feature layers, ordered by name.

    Rows naming a missing table or geometry column, a virtual table or an
    invalid table name are skipped.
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
    rows, metadata_bytes = _metadata_rows(
        connection,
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
    )
    virtual_tables, views = _schema_objects(connection)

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
        if not _is_valid_identifier(table):
            continue
        if table.lower() in virtual_tables:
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
        # A view can repeat one long column name in every layer that selects it.
        metadata_bytes += sum(
            _text_bytes(column.name) + _text_bytes(column.declared_type)
            for column in columns[:GEOPACKAGE_MAX_COLUMNS]
        )
        _check_metadata_size(metadata_bytes)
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
            is_view=table.lower() in views,
        )
    return tuple(layers.values())


def count_features(connection: sqlite3.Connection, layer: GeoPackageLayer) -> int:
    """Count a layer's rows.

    A view may compute values to count its rows, so they get a small size limit;
    ``sqlite3.DataError`` with ``SQLITE_TOOBIG`` means the count is not available.
    """

    previous = connection.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)
    connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, _MAX_COUNT_VALUE_BYTES)
    try:
        # Without a WHERE clause SQLite counts in one opcode, which the progress
        # handler never interrupts.
        row = cast(
            tuple[int],
            connection.execute(
                f"SELECT COUNT(*) FROM {quote_identifier(layer.name)} AS t WHERE 1"
            ).fetchone(),
        )
    finally:
        connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, previous)
    return row[0]


__all__ = [
    "GEOPACKAGE_MAX_BYTES",
    "GEOPACKAGE_MAX_COLUMNS",
    "GEOPACKAGE_MAX_CRS_WKT_LENGTH",
    "GEOPACKAGE_MAX_LAYERS",
    "GEOPACKAGE_MAX_METADATA_BYTES",
    "GEOPACKAGE_MAX_VALUE_BYTES",
    "CoordinateSystem",
    "GeoPackageError",
    "GeoPackageLayer",
    "GeoPackageSrs",
    "count_features",
    "list_vector_layers",
    "open_geopackage",
    "quote_identifier",
    "resolve_coordinate_system",
    "srs_authority",
]
