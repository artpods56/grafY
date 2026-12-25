"""The hardened GeoPackage reader: what it lists, and what it refuses."""

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from threading import Barrier

import pytest
from grafy_core.spatial import geopackage
from grafy_core.spatial.geopackage import (
    GeoPackageError,
    GeoPackageSrs,
    count_features,
    list_vector_layers,
    open_geopackage,
    quote_identifier,
    resolve_coordinate_system,
)
from grafy_testkit.geopackage import (
    GeoPackageFeature,
    GeoPackageSrsRow,
    GeoPackageTable,
    gpkg_geometry,
    point_wkb,
    write_geopackage,
)

POINT = gpkg_geometry(point_wkb(21.0, 52.2))


def _edit(path: Path, *statements: str) -> None:
    """Shape the file in ways the conforming writer cannot."""

    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        for statement in statements:
            connection.execute(statement)


def test_layers_carry_their_metadata_in_name_order(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "city.gpkg",
        [
            GeoPackageTable(
                "trams",
                columns=[("name", "TEXT"), ("open", "BOOLEAN")],
                geometry_type="LINESTRING",
                srs_id=2180,
                identifier="Tram lines",
                description="Lines in service",
                bounds=(1.0, 2.0, 3.0, 4.0),
                z=1,
                m=2,
            ),
            GeoPackageTable("benches"),
        ],
        srs=[
            GeoPackageSrsRow(
                2180,
                "EPSG",
                2180,
                definition='PROJCS["PL-1992"]',
                srs_name="PL-1992",
            )
        ],
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [layer.name for layer in layers] == ["benches", "trams"]
    benches, trams = layers
    assert benches.title == "benches"
    assert benches.description is None
    assert benches.bounds is None
    assert (benches.has_z, benches.has_m) == (False, False)
    assert trams.title == "Tram lines"
    assert trams.description == "Lines in service"
    assert trams.geometry_column == "geom"
    assert trams.geometry_type == "LINESTRING"
    assert (trams.has_z, trams.has_m) == (True, True)
    assert trams.bounds == (1.0, 2.0, 3.0, 4.0)
    assert trams.primary_key == "fid"
    assert trams.columns == (
        ("fid", "INTEGER"),
        ("geom", "LINESTRING"),
        ("name", "TEXT"),
        ("open", "BOOLEAN"),
    )
    assert trams.srs == GeoPackageSrs(
        srs_id=2180,
        name="PL-1992",
        organization="EPSG",
        organization_code=2180,
        definition='PROJCS["PL-1992"]',
        definition_12_063=None,
    )


def test_wkt2_definition_is_read_when_the_column_exists(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "wkt2.gpkg",
        [GeoPackageTable("points", srs_id=100_000)],
        srs=[
            GeoPackageSrsRow(
                100_000, "NONE", 100_000, definition_12_063='PROJCRS["local"]'
            )
        ],
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)

    assert layer.srs is not None
    assert layer.srs.definition_12_063 == 'PROJCRS["local"]'
    assert layer.srs.definition == "undefined"


def test_a_layer_whose_coordinate_system_is_missing_has_none(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "no-srs.gpkg", [GeoPackageTable("points", srs_id=9999)]
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)

    assert layer.srs is None


def test_rows_naming_a_missing_table_or_geometry_column_are_skipped(
    tmp_path: Path,
) -> None:
    path = write_geopackage(
        tmp_path / "stale.gpkg",
        [
            GeoPackageTable("dropped"),
            GeoPackageTable("renamed"),
            GeoPackageTable("broken"),
            GeoPackageTable("kept", geometry_column="Geom"),
        ],
    )
    _edit(
        path,
        "DROP TABLE dropped",
        "ALTER TABLE renamed RENAME COLUMN geom TO shape",
        "CREATE TABLE source (geom BLOB)",
        "DROP TABLE broken",
        "CREATE VIEW broken AS SELECT geom FROM source",
        "PRAGMA legacy_alter_table=ON",
        "DROP TABLE source",
        "UPDATE gpkg_geometry_columns SET column_name = 'GEOM' "
        "WHERE table_name = 'kept'",
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [(layer.name, layer.geometry_column) for layer in layers] == [
        ("kept", "Geom")
    ]


def test_a_view_without_a_key_is_a_layer(tmp_path: Path) -> None:
    features = [GeoPackageFeature(POINT), GeoPackageFeature(None)]
    path = write_geopackage(
        tmp_path / "view.gpkg", [GeoPackageTable("points", features=features)]
    )
    _edit(
        path,
        "CREATE VIEW some_points AS SELECT geom FROM points",
        "INSERT INTO gpkg_contents (table_name, data_type) "
        "VALUES ('some_points', 'features')",
        "INSERT INTO gpkg_geometry_columns "
        "VALUES ('some_points', 'geom', 'POINT', 4326, 0, 0)",
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)
        view = layers[1]
        feature_count = count_features(connection, view)

    assert view.name == "some_points"
    assert view.primary_key is None
    assert feature_count == 2


def test_a_geopackage_holding_only_tiles_has_no_vector_layers(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "tiles.gpkg")
    _edit(path, "DROP TABLE gpkg_geometry_columns")

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert layers == ()


def test_hostile_table_and_column_names_are_read_as_names(tmp_path: Path) -> None:
    table = 'my "layer"; DROP TABLE gpkg_contents; --'
    column = 'say "hi"'
    path = write_geopackage(
        tmp_path / "names.gpkg",
        [
            GeoPackageTable(
                table,
                columns=[(column, "TEXT")],
                features=[GeoPackageFeature(POINT, {column: "hello"})],
            )
        ],
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)
        feature_count = count_features(connection, layer)
        value = connection.execute(
            f"SELECT t.{quote_identifier(column)} "
            f"FROM {quote_identifier(layer.name)} AS t"
        ).fetchone()

    assert layer.name == table
    assert feature_count == 1
    assert value == ("hello",)


def test_an_unknown_qualified_column_is_an_error(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "points.gpkg", [GeoPackageTable("points")])

    with pytest.raises(GeoPackageError):
        with open_geopackage(path, timeout_seconds=10) as connection:
            connection.execute('SELECT t."nosuch" FROM "points" AS t')


@pytest.mark.parametrize(
    "name",
    [
        pytest.param("", id="empty"),
        pytest.param("a\x00b", id="nul"),
        pytest.param("a" * 1_025, id="too long"),
    ],
)
def test_quoting_refuses_invalid_names(name: str) -> None:
    with pytest.raises(GeoPackageError, match="name in this GeoPackage"):
        quote_identifier(name)


def test_quoting_doubles_quote_characters() -> None:
    quoted = quote_identifier('a"b')

    assert quoted == '"a""b"'


def test_uri_characters_in_the_path_open_the_named_file(tmp_path: Path) -> None:
    folder = tmp_path / "a?b#c%20 d"
    folder.mkdir()
    path = write_geopackage(folder / "p?#%.gpkg", [GeoPackageTable("points")])

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [layer.name for layer in layers] == ["points"]


def test_a_wal_file_opens_without_creating_side_files(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "wal.gpkg", [GeoPackageTable("points")], wal=True
    )
    # Bytes 18 and 19 of the header are 2 for a database in WAL mode.
    assert path.read_bytes()[18:20] == b"\x02\x02"

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)
        files_while_open = sorted(entry.name for entry in tmp_path.iterdir())

    assert [layer.name for layer in layers] == ["points"]
    assert files_while_open == ["wal.gpkg"]


@pytest.mark.parametrize(
    "statement",
    [
        pytest.param("ATTACH DATABASE ':memory:' AS other", id="attach"),
        pytest.param("INSERT INTO points (geom) VALUES (NULL)", id="insert"),
        pytest.param("UPDATE points SET geom = NULL", id="update"),
        pytest.param("DELETE FROM points", id="delete"),
        pytest.param("CREATE TABLE other (a)", id="create"),
        pytest.param("CREATE TEMP TABLE other (a)", id="create temp"),
        pytest.param("DROP TABLE points", id="drop"),
        pytest.param("PRAGMA query_only=OFF", id="pragma"),
        pytest.param("VACUUM INTO 'copy.gpkg'", id="vacuum into"),
        pytest.param("SELECT load_extension('x')", id="extension"),
        pytest.param("SELECT randomblob(10)", id="function"),
        pytest.param(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) "
            "SELECT i FROM n",
            id="recursive",
        ),
    ],
)
def test_only_reading_is_allowed(tmp_path: Path, statement: str) -> None:
    path = write_geopackage(tmp_path / "points.gpkg", [GeoPackageTable("points")])

    with pytest.raises(GeoPackageError, match="could not be read"):
        with open_geopackage(path, timeout_seconds=10) as connection:
            connection.execute(statement).fetchall()


@pytest.mark.parametrize(
    "content",
    [
        pytest.param(b"", id="empty"),
        pytest.param(b"not a database, only text" * 100, id="text"),
    ],
)
def test_other_files_are_not_geopackages(tmp_path: Path, content: bytes) -> None:
    path = tmp_path / "other.gpkg"
    path.write_bytes(content)

    with pytest.raises(GeoPackageError, match="This file is not a GeoPackage."):
        with open_geopackage(path, timeout_seconds=10) as connection:
            list_vector_layers(connection)


def test_a_plain_sqlite_database_is_not_a_geopackage(tmp_path: Path) -> None:
    path = tmp_path / "plain.gpkg"
    _edit(path, "CREATE TABLE notes (body TEXT)")

    with pytest.raises(GeoPackageError, match="This file is not a GeoPackage."):
        with open_geopackage(path, timeout_seconds=10) as connection:
            list_vector_layers(connection)


def test_a_missing_file_is_reported_without_its_path(tmp_path: Path) -> None:
    path = tmp_path / "gone.gpkg"

    with pytest.raises(GeoPackageError) as raised:
        with open_geopackage(path, timeout_seconds=10):
            pass

    assert str(tmp_path) not in str(raised.value)
    assert not path.exists()


def test_a_file_over_the_size_limit_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(tmp_path / "large.gpkg")
    monkeypatch.setattr(geopackage, "GEOPACKAGE_MAX_BYTES", path.stat().st_size - 1)

    with pytest.raises(GeoPackageError, match="is larger than"):
        with open_geopackage(path, timeout_seconds=10):
            pass


def test_a_value_over_the_size_limit_is_refused(tmp_path: Path) -> None:
    oversized = bytes(geopackage.GEOPACKAGE_MAX_VALUE_BYTES + 1)
    path = write_geopackage(
        tmp_path / "blob.gpkg",
        [GeoPackageTable("points", features=[GeoPackageFeature(oversized)])],
    )

    with pytest.raises(GeoPackageError, match="larger than 16 MiB"):
        with open_geopackage(path, timeout_seconds=10) as connection:
            connection.execute('SELECT t."geom" FROM "points" AS t').fetchall()


@pytest.mark.parametrize(
    "query",
    [
        pytest.param('SELECT t."geom" FROM "points" AS t', id="rows"),
        pytest.param(None, id="count"),
    ],
)
def test_reading_stops_at_the_deadline(tmp_path: Path, query: str | None) -> None:
    features = [GeoPackageFeature(POINT)] * 2_000
    path = write_geopackage(
        tmp_path / "many.gpkg", [GeoPackageTable("points", features=features)]
    )
    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)

    with pytest.raises(GeoPackageError, match="took too long"):
        with open_geopackage(path, timeout_seconds=0) as connection:
            if query is None:
                count_features(connection, layer)
            else:
                connection.execute(query).fetchall()


def test_reading_stops_when_cancelled(tmp_path: Path) -> None:
    features = [GeoPackageFeature(POINT)] * 2_000
    path = write_geopackage(
        tmp_path / "many.gpkg", [GeoPackageTable("points", features=features)]
    )

    with pytest.raises(GeoPackageError, match="was stopped"):
        with open_geopackage(
            path, timeout_seconds=10, cancelled=lambda: True
        ) as connection:
            (layer,) = list_vector_layers(connection)
            count_features(connection, layer)


def test_layers_over_the_limit_are_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(
        tmp_path / "layers.gpkg",
        [GeoPackageTable("c"), GeoPackageTable("a"), GeoPackageTable("b")],
    )
    monkeypatch.setattr(geopackage, "GEOPACKAGE_MAX_LAYERS", 2)

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [layer.name for layer in layers] == ["a", "b"]


def test_columns_over_the_limit_are_left_out(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(
        tmp_path / "wide.gpkg",
        [GeoPackageTable("wide", columns=[("a", "TEXT"), ("b", "TEXT")])],
    )
    monkeypatch.setattr(geopackage, "GEOPACKAGE_MAX_COLUMNS", 3)

    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)

    assert [name for name, _ in layer.columns] == ["fid", "geom", "a"]
    assert layer.primary_key == "fid"


@pytest.mark.parametrize(
    ("tables", "columns"),
    [
        pytest.param(1, 0, id="one-value"),
        pytest.param(30, 0, id="all-values"),
        pytest.param(25, 200, id="column-names"),
    ],
)
def test_oversized_layer_metadata_is_refused(
    tmp_path: Path, tables: int, columns: int
) -> None:
    description = "d" * (300 * 1024 if tables == 1 else 200 * 1024)
    path = write_geopackage(
        tmp_path / "metadata.gpkg",
        [
            GeoPackageTable(
                f"layer{index}",
                description="" if columns else description,
                columns=[(f"{'n' * 1_000}{i}", "TEXT") for i in range(columns)],
            )
            for index in range(tables)
        ],
    )

    with pytest.raises(GeoPackageError, match="metadata .* is too large"):
        with open_geopackage(path, timeout_seconds=10) as connection:
            list_vector_layers(connection)


def test_listing_restores_the_value_limit(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "points.gpkg", [GeoPackageTable("points")])

    with open_geopackage(path, timeout_seconds=10) as connection:
        list_vector_layers(connection)
        limit = connection.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)
        defensive = connection.getconfig(sqlite3.SQLITE_DBCONFIG_DEFENSIVE)

    assert limit == geopackage.GEOPACKAGE_MAX_VALUE_BYTES
    assert defensive


def _add_full_text_layers(path: Path) -> None:
    """An FTS4 table registered as a layer, and a view selecting from it."""

    _edit(
        path,
        "CREATE VIRTUAL TABLE search USING fts4(geom)",
        "INSERT INTO search (geom) VALUES ('words')",
        "CREATE VIEW through AS SELECT geom FROM search",
        *(
            statement
            for name in ("search", "through")
            for statement in (
                "INSERT INTO gpkg_contents (table_name, data_type) "
                f"VALUES ('{name}', 'features')",
                "INSERT INTO gpkg_geometry_columns "
                f"VALUES ('{name}', 'geom', 'POINT', 4326, 0, 0)",
            )
        ),
    )


def test_virtual_tables_are_not_layers(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "fts.gpkg", [GeoPackageTable("points")])
    _add_full_text_layers(path)

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [(layer.name, layer.is_view) for layer in layers] == [
        ("points", False),
        ("through", True),
    ]


def test_a_view_cannot_read_a_virtual_table(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "fts.gpkg", [GeoPackageTable("points")])
    _add_full_text_layers(path)

    with pytest.raises(GeoPackageError, match="could not be read"):
        with open_geopackage(path, timeout_seconds=10) as connection:
            connection.execute('SELECT t."geom" FROM "through" AS t').fetchall()


def _register_view(path: Path, name: str, select: str) -> None:
    _edit(
        path,
        f"CREATE VIEW {name} AS {select}",
        "INSERT INTO gpkg_contents (table_name, data_type) "
        f"VALUES ('{name}', 'features')",
        "INSERT INTO gpkg_geometry_columns "
        f"VALUES ('{name}', 'geom', 'POINT', 4326, 0, 0)",
    )


def _doubled_text(doublings: int) -> str:
    """A subquery yielding ``16 * 2 ** doublings`` characters from a small file."""

    subquery = "(SELECT 'aaaaaaaaaaaaaaaa' AS x)"
    for _ in range(doublings):
        subquery = f"(SELECT z.x || z.x AS x FROM {subquery} AS z LIMIT 1)"
    return subquery


def _distinct_view(columns: int) -> str:
    """A view whose inner query holds ``columns`` values of 8 MiB at once."""

    values = ", ".join(f"b.x || '{i}' AS c{i}" for i in range(columns))
    return (
        "SELECT p.geom AS geom FROM points AS p, "
        f"(SELECT DISTINCT {values} FROM {_doubled_text(19)} AS b) AS q"
    )


def test_a_view_over_an_over_wide_subquery_is_not_a_layer(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "wide.gpkg", [GeoPackageTable("points")])
    _register_view(path, "bomb", _distinct_view(1_500))

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [layer.name for layer in layers] == ["points"]


def test_a_table_too_wide_to_query_leaves_the_file_readable(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "unrelated.gpkg",
        [GeoPackageTable("points", features=[GeoPackageFeature(POINT)])],
    )
    columns = ", ".join(f"c{i}" for i in range(600))
    _edit(path, f"CREATE TABLE unrelated ({columns})")

    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)
        feature_count = count_features(connection, layer)

    assert feature_count == 1


def test_values_built_past_the_heap_limit_are_refused(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "heap.gpkg",
        [GeoPackageTable("points", features=[GeoPackageFeature(POINT)])],
    )
    # 100 values of 8 MiB pass every other limit; a temporary index holds them.
    _register_view(path, "bomb", _distinct_view(100))

    with pytest.raises(GeoPackageError, match="too much memory"):
        with open_geopackage(path, timeout_seconds=10) as connection:
            connection.execute('SELECT t."geom" FROM "bomb" AS t').fetchall()


def test_view_column_names_too_large_to_hold_are_refused(tmp_path: Path) -> None:
    name = "n" * 200_000
    path = write_geopackage(tmp_path / "names.gpkg", [GeoPackageTable("points")])
    fifty_copies = ", ".join(f"wide AS a{i}" for i in range(50))
    ten_copies = ", ".join(f"w1 AS b{i}" for i in range(10))
    _edit(
        path,
        f'CREATE TABLE wide ("{name}" TEXT)',
        f"CREATE VIEW w1 AS SELECT * FROM {fifty_copies}",
    )
    _register_view(
        path,
        "v",
        f"SELECT p.geom AS geom, w.* FROM points AS p, "
        f"(SELECT * FROM {ten_copies}) AS w",
    )

    with pytest.raises(GeoPackageError, match="too much memory"):
        with open_geopackage(path, timeout_seconds=10) as connection:
            list_vector_layers(connection)


def test_a_schema_statement_over_the_length_limit_is_refused(tmp_path: Path) -> None:
    path = write_geopackage(tmp_path / "long.gpkg", [GeoPackageTable("points")])
    _edit(path, f'CREATE TABLE wide ("{"n" * 300_000}" TEXT)')

    with pytest.raises(GeoPackageError, match="could not be read"):
        with open_geopackage(path, timeout_seconds=10):
            pass


@pytest.mark.parametrize("kind", ["VIEW", "View"])
def test_a_view_is_known_by_its_statement_not_its_type(
    tmp_path: Path, kind: str
) -> None:
    path = write_geopackage(tmp_path / "spoof.gpkg", [GeoPackageTable("points")])
    _register_view(path, "v", "SELECT geom FROM points")
    _edit(
        path,
        "PRAGMA writable_schema=ON",
        f"UPDATE sqlite_schema SET type = '{kind}' WHERE name = 'v'",
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [layer.is_view for layer in layers if layer.name == "v"] == [True]


@pytest.mark.parametrize(
    "statement",
    [
        pytest.param("type = 'TABLE'", id="upper-case-type"),
        pytest.param(
            "sql = 'CREATE/* */VIRTUAL -- x\n TABLE search USING fts4(geom)'",
            id="comments-in-statement",
        ),
    ],
)
def test_a_disguised_virtual_table_is_still_not_read(
    tmp_path: Path, statement: str
) -> None:
    path = write_geopackage(tmp_path / "fts.gpkg", [GeoPackageTable("points")])
    _add_full_text_layers(path)
    _edit(
        path,
        "PRAGMA writable_schema=ON",
        f"UPDATE sqlite_schema SET {statement} WHERE name = 'search'",
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)
    with pytest.raises(GeoPackageError, match="could not be read"):
        with open_geopackage(path, timeout_seconds=10) as connection:
            connection.execute('SELECT t."geom" FROM "through" AS t').fetchall()

    assert [layer.name for layer in layers] == ["points", "through"]


@pytest.mark.parametrize("column", ["name", "type", "sql"])
def test_a_schema_entry_that_is_not_text_refuses_the_file(
    tmp_path: Path, column: str
) -> None:
    path = write_geopackage(tmp_path / "blob.gpkg", [GeoPackageTable("points")])
    _add_full_text_layers(path)
    # SQLite reads the BLOB as text, so the virtual table still exists.
    _edit(
        path,
        "PRAGMA writable_schema=ON",
        f"UPDATE sqlite_schema SET {column} = CAST({column} AS BLOB) "
        "WHERE name = 'search'",
    )

    with pytest.raises(GeoPackageError, match="could not be read"):
        with open_geopackage(path, timeout_seconds=10):
            pass


@pytest.mark.parametrize(
    "name",
    [pytest.param("", id="empty"), pytest.param("z" * 1_025, id="too long")],
)
def test_a_row_with_an_invalid_table_name_is_skipped(tmp_path: Path, name: str) -> None:
    path = write_geopackage(tmp_path / "bad-table.gpkg", [GeoPackageTable("points")])
    _edit(
        path,
        f"INSERT INTO gpkg_contents (table_name, data_type) VALUES ('{name}', "
        "'features')",
        "INSERT INTO gpkg_geometry_columns "
        f"VALUES ('{name}', 'geom', 'POINT', 4326, 0, 0)",
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        layers = list_vector_layers(connection)

    assert [layer.name for layer in layers] == ["points"]


@pytest.mark.parametrize(
    ("column", "invalid"),
    [
        pytest.param("", True, id="empty"),
        pytest.param("c" * 1_025, True, id="too long"),
        pytest.param("c" * 1_024, False, id="longest allowed"),
    ],
)
def test_a_layer_reports_column_names_it_cannot_quote(
    tmp_path: Path, column: str, invalid: bool
) -> None:
    path = write_geopackage(
        tmp_path / "bad-column.gpkg",
        [GeoPackageTable("points", columns=[(column, "TEXT")])],
    )

    with open_geopackage(path, timeout_seconds=10) as connection:
        (layer,) = list_vector_layers(connection)

    assert layer.has_invalid_column_names is invalid


def test_counting_bounds_the_values_a_view_computes(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "count.gpkg",
        [GeoPackageTable("points", features=[GeoPackageFeature(POINT)])],
    )
    _register_view(path, "v", _distinct_view(2))

    with open_geopackage(path, timeout_seconds=10) as connection:
        (_, view) = list_vector_layers(connection)
        limit_before = connection.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)
        with pytest.raises(sqlite3.DataError) as raised:
            count_features(connection, view)
        limit_after = connection.getlimit(sqlite3.SQLITE_LIMIT_LENGTH)

    assert raised.value.sqlite_errorcode == sqlite3.SQLITE_TOOBIG
    assert limit_after == limit_before


def test_four_readers_hold_the_same_file_open_at_once(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "shared.gpkg",
        [GeoPackageTable("points", features=[GeoPackageFeature(POINT)] * 2_000)],
    )
    all_open = Barrier(4, timeout=10)

    def read_all(_: int) -> int:
        with open_geopackage(path, timeout_seconds=10) as connection:
            all_open.wait()
            rows = connection.execute('SELECT t."geom" FROM "points" AS t ORDER BY 1')
            return len(rows.fetchall())

    with ThreadPoolExecutor(max_workers=4) as pool:
        counts = list(pool.map(read_all, range(4)))

    assert counts == [2_000] * 4


@dataclass(frozen=True)
class _Crs:
    is_geographic: bool = True
    is_projected: bool = False


def _srs(organization: str, code: int, definition: str) -> GeoPackageSrs:
    return GeoPackageSrs(
        srs_id=100,
        name="Test",
        organization=organization,
        organization_code=code,
        definition=definition,
        definition_12_063=None,
    )


@pytest.mark.parametrize(
    ("organization", "code", "expected"),
    [
        pytest.param("  epsg ", 2180, [("EPSG", 2180)], id="padded"),
        pytest.param("NONE", 2180, [], id="none"),
        pytest.param("EPSG", 0, [], id="no-code"),
        pytest.param("+nadgrids=/etc/passwd", 1, [], id="injected"),
        pytest.param("EPSG:4326 +x", 1, [], id="not-a-name"),
    ],
)
def test_only_a_plain_authority_reaches_the_registry(
    organization: str, code: int, expected: list[tuple[str, int]]
) -> None:
    asked: list[tuple[str, int]] = []

    def from_authority(name: str, number: int) -> _Crs:
        asked.append((name, number))
        return _Crs()

    try:
        resolve_coordinate_system(
            _srs(organization, code, "undefined"),
            from_authority=from_authority,
            from_wkt=lambda _: _Crs(),
        )
    except GeoPackageError:
        pass

    assert asked == expected


@pytest.mark.parametrize(
    "definition",
    [
        pytest.param("+proj=longlat +nadgrids=/etc/passwd", id="proj4"),
        pytest.param("/etc/passwd", id="path"),
        pytest.param('{"type": "GeographicCRS"}', id="projjson"),
        pytest.param('LOCAL_CS["x"]', id="local"),
        pytest.param('ENGCRS["x"]', id="engineering"),
        pytest.param('VERTCRS["x"]', id="vertical"),
        pytest.param('GEOCCS["x"]', id="geocentric"),
        pytest.param('GEOGCS["x",extension["PROJ4","+a"]]', id="extension"),
        pytest.param('GEOGCS["x",EXTENSION ("PROJ4_GRIDS","/x")]', id="grids"),
        pytest.param('GEOGCRS["x",PARAMETERFILE["f","/x"]]', id="parameter-file"),
        pytest.param('GEOGCRS["x",METHOD["m +NadGrids=/x"]]', id="nadgrids"),
        pytest.param('GEOGCRS["x",METHOD["PROJ tinshift file=/x"]]', id="proj-step"),
        pytest.param('GEOGCRS["x",method( "proj merc init=/x")]', id="proj-case"),
        pytest.param(
            'GEOGCRS["x",METHOD[\u201cPROJ-based operation method: x\u201d]]',
            id="proj-based",
        ),
    ],
)
def test_unsafe_definitions_never_reach_the_parser(definition: str) -> None:
    parsed: list[str] = []

    def from_wkt(wkt: str) -> _Crs:
        parsed.append(wkt)
        return _Crs()

    with pytest.raises(GeoPackageError, match="could not be read"):
        resolve_coordinate_system(
            _srs("NONE", 0, definition),
            from_authority=lambda name, code: _Crs(),
            from_wkt=from_wkt,
        )

    assert parsed == []


def test_a_system_neither_geographic_nor_projected_is_refused() -> None:
    with pytest.raises(GeoPackageError, match="not a geographic or projected"):
        resolve_coordinate_system(
            _srs("EPSG", 5701, "undefined"),
            from_authority=lambda name, code: _Crs(is_geographic=False),
            from_wkt=lambda _: _Crs(),
        )
