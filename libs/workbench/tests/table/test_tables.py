from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import cast
from uuid import UUID

import pytest
from grafy_core.nodes import NodeExecutionContext
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.storage import (
    FileStoragePort,
    SaveFileCommand,
    StoredFile,
    StoredObjectInfo,
)
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_core.runtime.resolvers import ResolutionError
from grafy_core.runtime.table_storage import (
    iter_table_csv,
    load_table_artifact,
    load_table_manifest,
    load_table_page,
)
from grafy_core.contracts.table import (
    TABLE_DATA,
    Table,
    TableColumn,
    TableManifest,
    TableValueType,
)
from pydantic import ValidationError

from grafy_workbench.table.plugin import TABLES

from grafy_workbench.table.persistence import table_artifact

TEST_WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000901")


class FakeFileObjectStore:
    def __init__(self, root: Path) -> None:
        self._root = root

    def _path(self, bucket: str, path: str) -> Path:
        return self._root / bucket / path

    async def save(self, command: SaveFileCommand) -> StoredFile:
        path = self._path(command.bucket, command.path)
        path.parent.mkdir(parents=True, exist_ok=True)
        content = command.stream.read()
        path.write_bytes(content)
        content_sha256 = sha256(content).hexdigest()
        return StoredFile(
            bucket=command.bucket,
            path=command.path,
            etag=content_sha256,
            version_id=None,
            byte_size=len(content),
            sha256=content_sha256,
        )

    async def move(
        self,
        bucket: str,
        source_path: str,
        destination_path: str,
    ) -> None:
        destination = self._path(bucket, destination_path)
        destination.parent.mkdir(parents=True, exist_ok=True)
        self._path(bucket, source_path).replace(destination)

    async def load(self, bucket: str, path: str) -> BytesIO:
        return BytesIO(self._path(bucket, path).read_bytes())

    async def open_chunks(self, bucket: str, path: str):
        return await self.load(bucket, path)

    async def stat(self, bucket: str, path: str) -> StoredObjectInfo | None:
        object_path = self._path(bucket, path)
        if not object_path.is_file():
            return None
        return StoredObjectInfo(
            bucket=bucket,
            path=path,
            byte_size=object_path.stat().st_size,
            etag=None,
            version_id=None,
        )

    async def load_range(
        self,
        bucket: str,
        path: str,
        start: int,
        end_exclusive: int,
    ) -> bytes:
        return self._path(bucket, path).read_bytes()[start:end_exclusive]

    async def delete(self, bucket: str, path: str) -> None:
        self._path(bucket, path).unlink(missing_ok=True)


def _table_values(
    uow: InMemoryUnitOfWork,
    storage: FakeFileObjectStore,
) -> ArtifactValues:
    return ArtifactValues(
        (table_artifact(),),
        uow=uow,
        storage=cast(FileStoragePort, storage),
        bucket="artifacts",
        storage_backend="local",
    )


def test_table_manifest_rejects_unknown_storage_format() -> None:
    payload: dict[str, object] = {
        "format": "unknown",
        "columns": [],
        "row_count": 0,
        "chunks": [],
    }

    with pytest.raises(ValidationError, match="format"):
        TableManifest.model_validate(payload)


def sample_table() -> Table:
    return Table(
        columns=[
            TableColumn(
                id="column_1",
                title="Name",
                value_type=TableValueType.TEXT,
            ),
            TableColumn(
                id="column_2",
                title="Total",
                value_type=TableValueType.DECIMAL,
            ),
        ],
        rows=[
            {"column_1": "Invoice", "column_2": "19.99"},
            {"column_1": "Receipt", "column_2": None},
        ],
    )


def test_table_model_preserves_duplicate_titles_with_stable_column_ids() -> None:
    table = Table(
        columns=[
            TableColumn(
                id="column_1",
                title="name",
                value_type=TableValueType.TEXT,
            ),
            TableColumn(
                id="column_2",
                title="name",
                value_type=TableValueType.TEXT,
            ),
        ],
        rows=[{"column_1": "first", "column_2": "second"}],
    )

    assert [column.id for column in table.columns] == ["column_1", "column_2"]
    assert [column.title for column in table.columns] == ["name", "name"]


def test_table_model_rejects_non_rectangular_or_mistyped_rows() -> None:
    columns = [
        TableColumn(
            id="count",
            title="Count",
            value_type=TableValueType.INTEGER,
        ),
    ]

    with pytest.raises(ValidationError, match="missing.*count"):
        Table(columns=columns, rows=[{}])
    with pytest.raises(ValidationError, match="unexpected.*other"):
        Table(columns=columns, rows=[{"count": 1, "other": 2}])
    with pytest.raises(ValidationError, match="declares 'integer'.*str"):
        Table(columns=columns, rows=[{"count": "1"}])


def test_table_plugin_registers_chunked_persistence() -> None:
    registry = PluginRegistry()
    registry.install(TABLES)
    registry.freeze()

    assert TABLES.slug == "table"
    assert TABLES.title == "Table"
    assert [artifact.key for artifact in registry.artifact_types] == [TABLE_DATA.key]
    assert TABLE_DATA.payload_schema == Table.model_json_schema()
    assert [artifact.spec.key for artifact in registry.artifacts] == [TABLE_DATA.key]
    assert registry.artifacts[0].value_type is Table
    assert sample_table().rows[0]["column_2"] == "19.99"
    assert {node.key for node in registry.nodes} == {
        ("table.aggregate", 1),
        ("table.apply_decisions", 1),
        ("table.concat", 1),
        ("table.extract_from_markdown", 1),
        ("table.filter", 1),
        ("table.from_structured", 1),
        ("table.import", 1),
        ("table.join", 1),
        ("table.merge_by_key", 1),
        ("table.expand_abbreviations", 1),
        ("table.split_records", 1),
    }


@pytest.mark.asyncio
async def test_chunked_table_round_trip_and_cross_chunk_page(tmp_path: Path) -> None:
    uow = InMemoryUnitOfWork()
    storage = FakeFileObjectStore(tmp_path / "artifacts")
    values = _table_values(uow, storage)
    table = Table(
        columns=[
            TableColumn(
                id="row",
                title="Row",
                value_type=TableValueType.INTEGER,
                identity_hint="ordinal",
            ),
            TableColumn(id="value", title="Value", value_type=TableValueType.TEXT),
        ],
        rows=[{"row": index, "value": f"value-{index}"} for index in range(205)],
    )

    ref = await values.write(
        TABLE_DATA.key,
        table,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="table",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    async with uow as uow:
        artifact = await uow.artifacts.get(TEST_WORKSPACE_ID, ref.artifact_id)
        assert artifact is not None
        assert artifact.workspace_id == TEST_WORKSPACE_ID
        assert artifact.object_key is not None
        assert artifact.object_key.startswith(
            f"workspaces/{TEST_WORKSPACE_ID}/table.data/v1/manifests/"
        )
    assert artifact is not None
    assert artifact.inline_payload is None
    assert artifact.metadata["storage_format"] == "grafy.table.chunked-json.v1"
    assert artifact.metadata["row_count"] == 205
    assert artifact.metadata["column_count"] == 2
    assert artifact.metadata["chunk_count"] == 3

    page = await load_table_page(artifact, storage, offset=95, limit=10)
    assert page.columns == table.columns
    assert page.offset == 95
    assert page.total_rows == 205
    assert [row["row"] for row in page.rows] == list(range(95, 105))
    past_end = await load_table_page(artifact, storage, offset=999, limit=10)
    assert past_end.offset == 205
    assert past_end.rows == []
    assert await values.resolve(ref, TEST_WORKSPACE_ID) == table


@pytest.mark.asyncio
async def test_csv_export_streams_rows_across_manifest_chunks(tmp_path: Path) -> None:
    uow = InMemoryUnitOfWork()
    storage = FakeFileObjectStore(tmp_path / "artifacts")
    values = _table_values(uow, storage)
    table = Table(
        columns=[TableColumn(id="name", title="Name")],
        rows=[{"name": f"city, {index}"} for index in range(101)],
    )
    ref = await values.write(
        TABLE_DATA.key,
        table,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID, node_id="table"
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    stored = await values.open(ref, TEST_WORKSPACE_ID)

    parts = [
        part async for part in iter_table_csv(stored.row, storage, buffer_bytes=64)
    ]

    expected = "name\r\n" + "".join(f'"city, {index}"\r\n' for index in range(101))
    assert b"".join(parts) == expected.encode("utf-8-sig")


@pytest.mark.asyncio
async def test_empty_table_remains_resolvable(tmp_path: Path) -> None:
    uow = InMemoryUnitOfWork()
    storage = FakeFileObjectStore(tmp_path / "artifacts")
    values = _table_values(uow, storage)
    empty = Table(
        columns=[
            TableColumn(id="value", title="Value", value_type=TableValueType.TEXT)
        ],
        rows=[],
    )
    empty_ref = await values.write(
        TABLE_DATA.key,
        empty,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="empty-table",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )

    resolved = await values.resolve(empty_ref, TEST_WORKSPACE_ID)

    assert resolved == empty


@pytest.mark.asyncio
async def test_corrupt_table_chunk_reports_artifact_and_offset(tmp_path: Path) -> None:
    uow = InMemoryUnitOfWork()
    storage = FakeFileObjectStore(tmp_path / "artifacts")
    values = _table_values(uow, storage)
    ref = await values.write(
        TABLE_DATA.key,
        sample_table(),
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="table",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    async with uow as uow:
        artifact = await uow.artifacts.get(TEST_WORKSPACE_ID, ref.artifact_id)
    assert artifact is not None
    assert artifact.bucket is not None
    manifest = await load_table_manifest(artifact, storage)
    chunk = manifest.chunks[0]
    await storage.save(
        SaveFileCommand(
            bucket=artifact.bucket,
            path=chunk.object_key,
            stream=BytesIO(b"{}"),
            content_type="application/json",
            metadata={},
            allow_overwrite=True,
        )
    )

    with pytest.raises(
        ResolutionError,
        match=rf"offset 0.*artifact {artifact.id}",
    ):
        await load_table_page(artifact, storage, offset=0, limit=1)


@pytest.mark.asyncio
async def test_large_rows_are_split_by_chunk_byte_budget(tmp_path: Path) -> None:
    uow = InMemoryUnitOfWork()
    storage = FakeFileObjectStore(tmp_path / "artifacts")
    values = _table_values(uow, storage)
    table = Table(
        columns=[
            TableColumn(
                id="geometry",
                title="Geometry",
                value_type=TableValueType.TEXT,
            )
        ],
        rows=[{"geometry": f"{index}-" + "x" * 600_000} for index in range(4)],
    )
    ref = await values.write(
        TABLE_DATA.key,
        table,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="large-table",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    async with uow as uow:
        artifact = await uow.artifacts.get(TEST_WORKSPACE_ID, ref.artifact_id)
    assert artifact is not None
    manifest = await load_table_manifest(artifact, storage)
    page = await load_table_page(artifact, storage, offset=1, limit=2)

    assert [chunk.row_count for chunk in manifest.chunks] == [1, 1, 1, 1]
    assert page.rows == table.rows[1:3]


@pytest.mark.asyncio
async def test_table_manifest_and_logical_content_are_authenticated(
    tmp_path: Path,
) -> None:
    uow = InMemoryUnitOfWork()
    storage = FakeFileObjectStore(tmp_path / "artifacts")
    values = _table_values(uow, storage)
    ref = await values.write(
        TABLE_DATA.key,
        sample_table(),
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="table",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    async with uow as uow:
        artifact = await uow.artifacts.get(TEST_WORKSPACE_ID, ref.artifact_id)
    assert artifact is not None
    assert artifact.bucket is not None
    assert artifact.object_key is not None
    manifest = await load_table_manifest(artifact, storage)
    replacement_manifest = TableManifest(
        columns=[
            column.model_copy(update={"title": f"Altered {column.title}"})
            for column in manifest.columns
        ],
        row_count=manifest.row_count,
        chunks=manifest.chunks,
    )
    await storage.save(
        SaveFileCommand(
            bucket=artifact.bucket,
            path=artifact.object_key,
            stream=BytesIO(replacement_manifest.model_dump_json().encode("utf-8")),
            content_type="application/json",
            metadata={},
            allow_overwrite=True,
        )
    )

    with pytest.raises(ResolutionError, match=rf"manifest.*artifact {artifact.id}"):
        await load_table_manifest(artifact, storage)

    await storage.save(
        SaveFileCommand(
            bucket=artifact.bucket,
            path=artifact.object_key,
            stream=BytesIO(manifest.model_dump_json().encode("utf-8")),
            content_type="application/json",
            metadata={},
            allow_overwrite=True,
        )
    )
    artifact.sha256 = "0" * 64
    with pytest.raises(
        ResolutionError,
        match=rf"artifact {artifact.id}.*SHA-256",
    ):
        await load_table_artifact(artifact, storage)
