"""The GeoPackage layer listing, over real uploads, sessions and access tokens."""

import asyncio
import sqlite3
import struct
import threading
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, closing
from dataclasses import dataclass, replace
from pathlib import Path
from uuid import UUID, uuid4

import httpx
import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.artifacts.geo import geopackage
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import ApiResponse, wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject, artifact_id
from grafy_core.spatial.geopackage import (
    GEOPACKAGE_MAX_BYTES,
    GeoPackageError,
    open_geopackage,
)
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.geopackage import (
    GeoPackageFeature,
    GeoPackageSrsRow,
    GeoPackageTable,
    gpkg_geometry,
    point_wkb,
    write_geopackage,
)
from pyproj import CRS

WKT = CRS.from_epsg(2180).to_wkt()
EPSG_2180 = GeoPackageSrsRow(2180, "EPSG", 2180)


def _points(count: int, *, srs_id: int = 4326) -> list[GeoPackageFeature]:
    geometry = gpkg_geometry(point_wkb(21.0, 52.2), srs_id=srs_id)
    return [GeoPackageFeature(geometry) for _ in range(count)]


@dataclass(frozen=True)
class GpkgStage:
    """A workspace owner who uploads files, in a deployment with two workspaces."""

    stage: Stage
    api: TestSDK
    directory: Path

    def geopackage(
        self,
        tables: list[GeoPackageTable],
        *,
        srs: tuple[GeoPackageSrsRow, ...] = (),
    ) -> UUID:
        path = write_geopackage(self.directory / f"{uuid4()}.gpkg", tables, srs=srs)
        return self.upload("layers.gpkg", path.read_bytes())

    def upload(self, filename: str, content: bytes) -> UUID:
        self._sign_in()
        reserved = self.api.uploads.create_upload(
            workspace_id=self.stage.workspace.id,
            body=wire.CreateUploadRequest(
                filename=filename,
                byte_size=len(content),
                content_type="application/octet-stream",
            ),
        )
        assert reserved.status_code == 201, reserved.text
        target = reserved.data
        sent = self.api.raw.request(
            target.method, target.url, content=content, headers=target.headers
        )
        assert sent.is_success, sent.text
        completed = self.api.uploads.complete_upload(
            workspace_id=self.stage.workspace.id, upload_id=target.upload_id
        )
        self.api.raw.cookies.clear()
        uploaded_id = completed.data.artifact_id
        assert uploaded_id is not None
        return uploaded_id

    def layers(self, artifact_id: UUID) -> ApiResponse[wire.GpkgLayersResponse]:
        """List the layers as the signed-in owner."""
        self._sign_in()
        return self.api.artifacts.get_gpkg_layers(
            workspace_id=self.stage.workspace.id, artifact_id=artifact_id
        )

    def get(
        self,
        artifact_id: UUID,
        *,
        workspace_id: UUID | None = None,
        token: str | None = None,
    ) -> httpx.Response:
        """The unchecked response, as the owner or as a token actor."""
        headers: dict[str, str] = {}
        if token is None:
            self._sign_in()
        else:
            self.api.raw.cookies.clear()
            headers["Authorization"] = f"Bearer {token}"
        return self.api.raw.get(
            f"/v1/workspaces/{workspace_id or self.stage.workspace.id}"
            f"/artifacts/{artifact_id}/gpkg/layers",
            headers=headers,
        )

    def stored(self, artifact_id: UUID) -> ArtifactObject:
        portal = self.stage.client.portal
        assert portal is not None
        content = get_resources(self.stage.client.app).workbench.artifact_content  # pyright: ignore[reportArgumentType]
        artifact = portal.call(content.get, self.stage.workspace.id, artifact_id)
        assert artifact is not None
        return artifact

    def add(self, artifact: ArtifactObject) -> UUID:
        """Store a row no upload would produce."""
        portal = self.stage.client.portal
        assert portal is not None
        sessions = get_resources(self.stage.client.app).database.sessions  # pyright: ignore[reportArgumentType]

        async def write() -> None:
            async with SqlAlchemyUnitOfWork(sessions) as uow:
                await uow.artifacts.add(artifact)
                await uow.commit()

        portal.call(write)
        return artifact.id

    def _sign_in(self) -> None:
        self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
        self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)


@pytest.fixture
def gpkg(tmp_path: Path) -> Iterator[GpkgStage]:
    with stage_for(tmp_path, "gpkg-layers.sqlite3") as stage:
        stage.client.headers.update(
            {"Origin": "http://testserver", "X-CSRF-Token": stage.csrf_value}
        )
        yield GpkgStage(stage, TestSDK(stage.client), tmp_path)


def test_lists_every_layer_with_its_count_and_coordinate_system(
    gpkg: GpkgStage,
) -> None:
    artifact_id = gpkg.geopackage(
        [
            GeoPackageTable(
                name="stations",
                geometry_type="POINT",
                features=_points(1),
            ),
            GeoPackageTable(
                name="parcels",
                identifier="Land parcels",
                geometry_type="POLYGON",
                srs_id=2180,
                features=_points(2, srs_id=2180),
            ),
            GeoPackageTable(name="sketch", srs_id=-1),
        ],
        srs=(EPSG_2180,),
    )

    result = gpkg.layers(artifact_id)

    assert result.status_code == 200, result.text
    assert result.data.layers == [
        wire.GpkgLayerSummary(
            name="parcels",
            title="Land parcels",
            geometry_type="POLYGON",
            feature_count=2,
            crs="EPSG:2180",
            readable=True,
        ),
        wire.GpkgLayerSummary(
            name="sketch",
            title="sketch",
            geometry_type="GEOMETRY",
            feature_count=0,
            crs=None,
            readable=False,
        ),
        wire.GpkgLayerSummary(
            name="stations",
            title="stations",
            geometry_type="POINT",
            feature_count=1,
            crs="EPSG:4326",
            readable=True,
        ),
    ]
    assert result.response.json()["layers"][1]["crs"] is None
    assert result.response.headers["Cache-Control"] == "private, max-age=300"


@pytest.mark.parametrize(
    ("srs", "crs", "readable"),
    [
        pytest.param(
            GeoPackageSrsRow(100, "epsg", 3857),
            "EPSG:3857",
            True,
            id="lowercase-authority",
        ),
        pytest.param(
            GeoPackageSrsRow(100, "  epsg ", 3857),
            "EPSG:3857",
            True,
            id="padded-authority",
        ),
        pytest.param(
            GeoPackageSrsRow(100, "NONE", 0, definition=WKT, srs_name="Site grid"),
            "Site grid",
            True,
            id="wkt-only",
        ),
        pytest.param(
            GeoPackageSrsRow(
                100, "NONE", 0, srs_name="Site grid", definition_12_063=WKT
            ),
            "Site grid",
            True,
            id="wkt2-only",
        ),
        pytest.param(GeoPackageSrsRow(100, "NONE", 0), None, False, id="undefined"),
        pytest.param(
            GeoPackageSrsRow(
                100, "NONE", 0, definition="LOCAL_CS[x]", srs_name="Site grid"
            ),
            "Site grid",
            False,
            id="local",
        ),
        pytest.param(
            GeoPackageSrsRow(
                100,
                "NONE",
                0,
                definition="+proj=longlat +nadgrids=/nonexistent",
                srs_name="Site grid",
            ),
            "Site grid",
            False,
            id="proj-string",
        ),
        pytest.param(
            GeoPackageSrsRow(100, "+nadgrids=/nonexistent", 4326),
            None,
            False,
            id="injected-authority",
        ),
        pytest.param(
            GeoPackageSrsRow(100, "EPSG", 999_999),
            "EPSG:999999",
            False,
            id="unknown-code",
        ),
        pytest.param(
            GeoPackageSrsRow(100, "EPSG", 5701), "EPSG:5701", False, id="vertical"
        ),
        pytest.param(
            GeoPackageSrsRow(100, "EPSG", 4978), "EPSG:4978", False, id="geocentric"
        ),
    ],
)
def test_names_the_coordinate_system_a_layer_declares(
    gpkg: GpkgStage, srs: GeoPackageSrsRow, crs: str | None, readable: bool
) -> None:
    artifact_id = gpkg.geopackage(
        [GeoPackageTable(name="layer", srs_id=100)], srs=(srs,)
    )

    result = gpkg.layers(artifact_id)

    [layer] = result.data.layers
    assert (layer.crs, layer.readable) == (crs, readable)


def test_a_view_that_calls_a_function_is_the_only_unreadable_layer(
    gpkg: GpkgStage,
) -> None:
    path = write_geopackage(
        gpkg.directory / "views.gpkg",
        [
            GeoPackageTable(
                name="places", columns=[("name", "TEXT")], features=_points(2)
            )
        ],
    )
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute(
            "CREATE VIEW shouting AS SELECT fid, geom, lower(name) AS n FROM places"
        )
        connection.execute(
            "INSERT INTO gpkg_contents (table_name, data_type, srs_id) "
            "VALUES ('shouting', 'features', 4326)"
        )
        connection.execute(
            "INSERT INTO gpkg_geometry_columns "
            "VALUES ('shouting', 'geom', 'POINT', 4326, 0, 0)"
        )
    artifact_id = gpkg.upload("views.gpkg", path.read_bytes())

    result = gpkg.layers(artifact_id)

    assert result.status_code == 200, result.text
    summaries = [
        (layer.name, layer.feature_count, layer.readable)
        for layer in result.data.layers
    ]
    assert summaries == [("places", 2, True), ("shouting", None, False)]


def test_a_layer_too_slow_to_count_is_listed_without_its_count(
    gpkg: GpkgStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    artifact_id = gpkg.geopackage(
        [
            GeoPackageTable(name="large", features=_points(5_000)),
            GeoPackageTable(name="small", features=_points(2)),
        ]
    )

    def open_expired(
        path: Path, *, timeout_seconds: float, cancelled: Callable[[], bool]
    ) -> AbstractContextManager[sqlite3.Connection]:
        return open_geopackage(path, timeout_seconds=0.0, cancelled=cancelled)

    # An expired deadline stops only statements long enough to be checked. Only
    # SQLite's deadline expires here: coordinate systems still have their time.
    monkeypatch.setattr(geopackage, "open_geopackage", open_expired)

    result = gpkg.layers(artifact_id)

    assert result.status_code == 200, result.text
    counts = {layer.name: layer.feature_count for layer in result.data.layers}
    assert counts == {"large": None, "small": 2}


def test_a_token_that_may_view_artifacts_lists_layers(gpkg: GpkgStage) -> None:
    artifact_id = gpkg.geopackage([GeoPackageTable(name="layer")])

    response = gpkg.get(artifact_id, token=gpkg.stage.reader_token)

    assert response.status_code == 200, response.text


def test_a_token_without_artifact_access_is_refused(gpkg: GpkgStage) -> None:
    artifact_id = gpkg.geopackage([GeoPackageTable(name="layer")])

    response = gpkg.get(artifact_id, token=gpkg.stage.blind_token)

    assert response.status_code == 403, response.text


def test_an_artifact_that_is_not_a_geopackage_is_refused(gpkg: GpkgStage) -> None:
    artifact_id = gpkg.upload(
        "points.geojson", b'{"type":"FeatureCollection","features":[]}'
    )

    response = gpkg.get(artifact_id)

    assert response.status_code == 400, response.text
    assert "is not a file.gpkg@1 artifact" in error_body(response).detail


def test_a_missing_artifact_is_not_found(gpkg: GpkgStage) -> None:
    response = gpkg.get(uuid4())

    assert response.status_code == 404, response.text


def test_another_workspaces_artifact_is_not_found(gpkg: GpkgStage) -> None:
    artifact_id = gpkg.geopackage([GeoPackageTable(name="layer")])

    # The owner belongs to both workspaces; only the artifact's scope differs.
    response = gpkg.get(artifact_id, workspace_id=gpkg.stage.other_workspace.id)

    assert response.status_code == 404, response.text


def test_a_recorded_size_over_the_limit_is_refused_before_reading(
    gpkg: GpkgStage,
) -> None:
    # No object exists at this key, so reading it would fail differently.
    artifact_id = gpkg.add(
        ArtifactObject(
            workspace_id=gpkg.stage.workspace.id,
            artifact_type="file.gpkg",
            schema_version=1,
            content_type="application/geopackage+sqlite3",
            bucket="artifacts",
            object_key="never-read.gpkg",
            byte_size=GEOPACKAGE_MAX_BYTES + 1,
        )
    )

    response = gpkg.get(artifact_id)

    assert response.status_code == 413, response.text
    assert error_body(response).code == "artifact.response_too_large"


def test_stored_bytes_over_the_limit_are_refused_while_copying(
    gpkg: GpkgStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    uploaded = gpkg.stored(gpkg.geopackage([GeoPackageTable(name="layer")]))
    unsized = gpkg.add(replace(uploaded, id=artifact_id(), byte_size=None))
    monkeypatch.setattr(geopackage, "GEOPACKAGE_MAX_BYTES", 1_024)

    response = gpkg.get(unsized)

    assert response.status_code == 413, response.text
    assert error_body(response).code == "artifact.response_too_large"


def _sqlite_without_geopackage_tables(path: Path) -> bytes:
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("CREATE TABLE notes (body TEXT)")
        connection.commit()
    return path.read_bytes()


def _damaged_geopackage(path: Path) -> bytes:
    content = write_geopackage(path, [GeoPackageTable(name="layer")]).read_bytes()
    # Keep the header that identifies the format and lose every page behind it.
    return content[:100] + b"\xff" * (len(content) - 100)


@pytest.mark.parametrize(
    "build", [_sqlite_without_geopackage_tables, _damaged_geopackage]
)
def test_a_file_that_cannot_be_read_as_a_geopackage_is_unreadable(
    gpkg: GpkgStage, build: Callable[[Path], bytes]
) -> None:
    artifact_id = gpkg.upload("broken.gpkg", build(gpkg.directory / "broken.gpkg"))

    response = gpkg.get(artifact_id)

    assert response.status_code == 422, response.text
    assert error_body(response).code == "artifact.gpkg_unreadable"


def test_a_stored_object_that_is_gone_is_reported_as_unavailable(
    gpkg: GpkgStage,
) -> None:
    artifact_id = gpkg.add(
        ArtifactObject(
            workspace_id=gpkg.stage.workspace.id,
            artifact_type="file.gpkg",
            schema_version=1,
            content_type="application/geopackage+sqlite3",
            bucket="artifacts",
            object_key="missing.gpkg",
        )
    )

    response = gpkg.get(artifact_id)

    assert response.status_code == 500, response.text
    assert error_body(response).code == "artifact.content_unavailable"


def _write(path: Path, tables: list[GeoPackageTable], *statements: str) -> bytes:
    """A file shaped in ways the conforming writer cannot."""

    write_geopackage(path, tables)
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        for statement in statements:
            connection.execute(statement)
    return path.read_bytes()


def _layer_rows(name: str) -> tuple[str, str]:
    return (
        "INSERT INTO gpkg_contents (table_name, data_type) "
        f"VALUES ('{name}', 'features')",
        "INSERT INTO gpkg_geometry_columns "
        f"VALUES ('{name}', 'geom', 'POINT', 4326, 0, 0)",
    )


def _doubled_text() -> str:
    """A subquery yielding 8 MiB of text from a few hundred bytes."""

    subquery = "(SELECT 'aaaaaaaaaaaaaaaa' AS x)"
    for _ in range(19):
        subquery = f"(SELECT z.x || z.x AS x FROM {subquery} AS z LIMIT 1)"
    return subquery


def test_a_view_over_an_over_wide_subquery_is_left_out(gpkg: GpkgStage) -> None:
    values = ", ".join(f"b.x || '{i}' AS c{i}" for i in range(1_500))
    content = _write(
        gpkg.directory / "wide.gpkg",
        [GeoPackageTable(name="points", features=_points(1))],
        "CREATE VIEW v AS SELECT p.geom AS geom FROM points AS p, "
        f"(SELECT DISTINCT {values} FROM {_doubled_text()} AS b) AS q",
        *_layer_rows("v"),
    )
    artifact_id = gpkg.upload("wide.gpkg", content)

    result = gpkg.layers(artifact_id)

    assert [layer.name for layer in result.data.layers] == ["points"]


def test_view_column_names_too_large_to_hold_are_unreadable(gpkg: GpkgStage) -> None:
    fifty_copies = ", ".join(f"wide AS a{i}" for i in range(50))
    ten_copies = ", ".join(f"w1 AS b{i}" for i in range(10))
    content = _write(
        gpkg.directory / "names.gpkg",
        [GeoPackageTable(name="points")],
        f'CREATE TABLE wide ("{"n" * 200_000}" TEXT)',
        f"CREATE VIEW w1 AS SELECT * FROM {fifty_copies}",
        "CREATE VIEW v AS SELECT p.geom AS geom, w.* FROM points AS p, "
        f"(SELECT * FROM {ten_copies}) AS w",
        *_layer_rows("v"),
    )
    artifact_id = gpkg.upload("names.gpkg", content)

    response = gpkg.get(artifact_id)

    assert response.status_code == 422, response.text
    assert "too much memory" in error_body(response).detail


@pytest.mark.parametrize(
    ("name", "kind"),
    [
        pytest.param("search", "TABLE", id="virtual-table"),
        pytest.param("through", "VIEW", id="view"),
    ],
)
def test_a_disguised_schema_type_does_not_reach_a_virtual_table(
    gpkg: GpkgStage, name: str, kind: str
) -> None:
    content = _write(
        gpkg.directory / "spoof.gpkg",
        [GeoPackageTable(name="points")],
        "CREATE VIRTUAL TABLE search USING fts4(geom)",
        "CREATE VIEW through AS SELECT geom FROM search",
        *_layer_rows("search"),
        *_layer_rows("through"),
        "PRAGMA writable_schema=ON",
        f"UPDATE sqlite_schema SET type = '{kind}' WHERE name = '{name}'",
    )
    artifact_id = gpkg.upload("spoof.gpkg", content)

    result = gpkg.layers(artifact_id)

    summaries = [(layer.name, layer.readable) for layer in result.data.layers]
    assert summaries == [("points", True), ("through", False)]


def test_layers_with_names_that_cannot_be_quoted(gpkg: GpkgStage) -> None:
    content = _write(
        gpkg.directory / "names.gpkg",
        [
            GeoPackageTable(name="good"),
            GeoPackageTable(name="long_column", columns=[("c" * 1_025, "TEXT")]),
        ],
        *_layer_rows("z" * 1_025),
    )
    artifact_id = gpkg.upload("names.gpkg", content)

    result = gpkg.layers(artifact_id)

    summaries = [(layer.name, layer.readable) for layer in result.data.layers]
    assert summaries == [("good", True), ("long_column", False)]


def test_layers_naming_one_authority_resolve_it_once(
    gpkg: GpkgStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    artifact_id = gpkg.geopackage(
        [GeoPackageTable(name=f"layer{i}", srs_id=100 + i) for i in range(3)],
        srs=tuple(
            # The definitions differ, but the registry entry decides.
            GeoPackageSrsRow(100 + i, "EPSG", 2180, definition=f"{WKT} {i}")
            for i in range(3)
        ),
    )
    resolved: list[tuple[str, int]] = []
    from_authority = CRS.from_authority

    def recording(organization: str, code: int) -> CRS:
        resolved.append((organization, code))
        return from_authority(organization, code)

    monkeypatch.setattr(geopackage.CRS, "from_authority", recording)

    result = gpkg.layers(artifact_id)

    assert [layer.readable for layer in result.data.layers] == [True] * 3
    assert resolved == [("EPSG", 2180)]


def test_coordinate_systems_past_the_deadline_refuse_the_file(
    gpkg: GpkgStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    artifact_id = gpkg.geopackage([GeoPackageTable(name="layer")])
    monkeypatch.setattr(geopackage, "_INSPECTION_TIMEOUT_SECONDS", 0.0)

    response = gpkg.get(artifact_id)

    assert response.status_code == 422, response.text
    assert "Timed out" in error_body(response).detail


async def test_cancelling_the_request_stops_coordinate_system_work(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = write_geopackage(
        tmp_path / "slow.gpkg",
        [GeoPackageTable(name=f"layer{i}", srs_id=100 + i) for i in range(3)],
        srs=tuple(GeoPackageSrsRow(100 + i, "EPSG", 2180 + i) for i in range(3)),
    )
    loop = asyncio.get_running_loop()
    resolving = asyncio.Event()
    cancelled = threading.Event()
    resolved: list[int] = []

    def resolve_until_cancelled(organization: str, code: int) -> CRS:
        resolved.append(code)
        loop.call_soon_threadsafe(resolving.set)
        cancelled.wait()
        return CRS.from_epsg(code)

    monkeypatch.setattr(geopackage.CRS, "from_authority", resolve_until_cancelled)
    listing = asyncio.create_task(
        asyncio.to_thread(geopackage._read_layers, path, cancelled.is_set)  # pyright: ignore[reportPrivateUsage]
    )
    await resolving.wait()

    cancelled.set()
    with pytest.raises(GeoPackageError, match="cancelled"):
        await listing

    assert len(resolved) == 1


def test_an_empty_collection_flood_is_listed_without_decoding_it(
    gpkg: GpkgStage,
) -> None:
    count = 200_000
    flood = struct.pack("<BII", 1, 7, count) + struct.pack("<BII", 1, 7, 0) * count
    artifact_id = gpkg.geopackage(
        [
            GeoPackageTable(
                name="flood", features=[GeoPackageFeature(gpkg_geometry(flood))]
            )
        ]
    )

    result = gpkg.layers(artifact_id)

    [layer] = result.data.layers
    assert (layer.feature_count, layer.readable) == (1, True)


async def test_four_listings_of_one_file_succeed_together(tmp_path: Path) -> None:
    path = write_geopackage(
        tmp_path / "shared.gpkg",
        [GeoPackageTable(name="layer", features=_points(2_000))],
    )

    results = await asyncio.gather(
        *(
            asyncio.to_thread(geopackage._read_layers, path, lambda: False)  # pyright: ignore[reportPrivateUsage]
            for _ in range(4)
        )
    )

    assert [result.layers[0].feature_count for result in results] == [2_000] * 4
