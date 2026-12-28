import asyncio
import json
import traceback
import zlib
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from threading import Event
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRefSequence,
    ArtifactTypeKey,
    ArtifactTypeSpec,
)
from grafy_core.artifacts.conversion_types import ArtifactConversionKey
from grafy_core.artifacts.documents import FILE_ARTIFACTS
from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.code.python_ast import analyze_python_source
from grafy_core.contracts.artifacts import HTML_PAGE
from grafy_core.contracts.code_execution import (
    PythonExecutionRequest,
    PythonExecutionResult,
    PythonExplicitLineage,
    PythonIdentityLineage,
    PythonInputSpec,
    PythonKeyLineage,
    PythonLineageColumn,
    PythonOutputSpec,
)
from grafy_core.contracts.files import (
    BLOB_FILE,
    CSV_FILE,
    GEOJSON_FILE,
    JSON_FILE,
    PNG_FILE,
)
from grafy_core.contracts.table import TABLE_DATA, Table, TableColumn
from grafy_core.nodes import NodeExecutionContext, PortShape, UserFacingNodeError
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster import codec
from grafy_core.runtime.artifact_values import ArtifactValues, StoredArtifact
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import (
    InputDerivation,
    MaterializationProvenance,
)
from grafy_storage import LocalFileObjectStore
from grafy_testkit.fakes.transactions import GuardedStorage
from grafy_workbench.code import serialization
from grafy_workbench.code.serialization import (
    confirm_file,
    deserialize_outputs,
    read_value,
    stage_inputs,
)
from PIL import Image


class BoundedReader(BytesIO):
    def read(self, size: int | None = -1, /) -> bytes:
        assert size is not None and 0 < size <= 1024 * 1024
        return super().read(size)


async def test_csv_streams_in_chunks_and_closes_reader(tmp_path: Path) -> None:
    data = b"name\n" + b"value\n" * 400000
    stream = BoundedReader(data)
    storage = Mock(spec=FileStoragePort)
    storage.open_chunks = AsyncMock(return_value=stream)
    row = ArtifactObject(
        uuid4(), "file.csv", 1, "text/csv", bucket="files", object_key="stored"
    )
    values = Mock(spec=ArtifactValues)
    values.open = AsyncMock(return_value=StoredArtifact(row, storage))
    port = PythonInputSpec("source", CSV_FILE.key, PortShape.ONE, row.ref())
    request = PythonExecutionRequest("", "", (port,), (), tmp_path)

    staged = await stage_inputs(request, values, row.workspace_id)

    assert stream.closed
    assert staged.inputs[0].staged_paths[0].read_bytes() == data
    values.open.assert_awaited_once_with(row.ref(), row.workspace_id)
    storage.open_chunks.assert_awaited_once_with("files", "stored")


async def test_table_sequence_and_missing_input_round_trip(tmp_path: Path) -> None:
    first = Table.model_validate(
        {
            "columns": [{"id": "a", "title": "A", "value_type": "integer"}],
            "rows": [{"a": 1}],
        }
    )
    second = Table(columns=first.columns, rows=[])
    workspace = uuid4()
    rows = [
        ArtifactObject(workspace, "table.data", 1, "application/json") for _ in range(2)
    ]
    refs = [row.ref() for row in rows]
    sequence = ArtifactRefSequence.from_key(key=TABLE_DATA.key, item_refs=refs)
    values = Mock(spec=ArtifactValues)
    values.open = AsyncMock(side_effect=[StoredArtifact(row, Mock()) for row in rows])
    values.declaration_for.return_value.resolve = AsyncMock(side_effect=[first, second])
    request = PythonExecutionRequest(
        "",
        "",
        (
            PythonInputSpec("data", TABLE_DATA.key, PortShape.MANY, sequence),
            PythonInputSpec(
                "limit",
                ArtifactTypeKey("scalar.integer", 1),
                PortShape.ONE,
                present=False,
                has_default=True,
            ),
        ),
        (),
        tmp_path,
    )

    result = await stage_inputs(request, values, workspace)
    restored = [
        read_value("table.data", path) for path in result.inputs[0].staged_paths
    ]

    assert restored == [first, second]
    assert result.inputs[1].staged_paths == ()
    assert not result.inputs[1].present
    assert result.inputs[1].has_default


def test_ast_preserves_dataframe_aliases_and_defaults() -> None:
    source = """
from pandas import DataFrame as Frame
import polars as custom
def run(a: list[Frame] | None, b: custom.DataFrame, c: Table, *, d: CsvFile | None = None) -> int:
    return 0
"""
    result = analyze_python_source(source)

    assert [(p.annotation_hint, p.has_default) for p in result.parameters] == [
        ("pandas", False),
        ("polars", False),
        ("table", False),
        ("file", True),
    ]


def test_file_signature_must_match(tmp_path: Path) -> None:
    path = tmp_path / "output.bin"
    path.write_bytes(b"not an image")

    with pytest.raises(UserFacingNodeError, match="file.png"):
        confirm_file(PNG_FILE, path)


@pytest.mark.parametrize(
    ("kind", "raw"),
    [
        ("scalar.integer", "true"),
        ("scalar.number", "NaN"),
        ("scalar.number", "1e999"),
        ("scalar.boolean", "1"),
        ("json.data", "[]"),
        ("table.data", '{"columns":[],"rows":[{"x":5}]}'),
    ],
)
def test_host_revalidates_wire_values(tmp_path: Path, kind: str, raw: str) -> None:
    path = tmp_path / "output.json"
    path.write_text(raw)

    with pytest.raises(UserFacingNodeError, match="invalid"):
        read_value(kind, path)


@pytest.mark.parametrize(
    ("limit", "message"),
    [
        ("MAX_JSON_OUTPUT_MEMBER_BYTES", "member byte"),
        ("MAX_AGGREGATE_JSON_OUTPUT_BYTES", "aggregate JSON"),
        ("MAX_OUTPUT_SEQUENCE_ITEMS", "sequence item"),
    ],
)
async def test_run_budgets_precede_parsing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, limit: str, message: str
) -> None:
    path = tmp_path / "output"
    path.write_text("bad")
    monkeypatch.setattr(
        serialization, limit, 1 if limit != "MAX_AGGREGATE_JSON_OUTPUT_BYTES" else 5
    )
    ports = tuple(
        PythonOutputSpec(name, TABLE_DATA.key, PortShape.MANY, True, "value")
        for name in ("left", "right")
    )
    request = PythonExecutionRequest("", "", (), ports, tmp_path)
    result = PythonExecutionResult(
        {}, "", "", 0, output_files={"left": (path,), "right": (path,)}
    )
    context = NodeExecutionContext(workspace_id=uuid4())

    with pytest.raises(UserFacingNodeError, match=message):
        await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)


def test_json_depth_checked_before_decoding(tmp_path: Path) -> None:
    path = tmp_path / "output"
    path.write_text('{"a":' + "[" * 32 + "]" * 32 + "}")

    with pytest.raises(UserFacingNodeError, match="nesting depth"):
        read_value("json.data", path)


@pytest.mark.parametrize(
    ("limit", "rows", "message"),
    [
        ("MAX_TABLE_OUTPUT_ROWS", [dict[str, int](), dict[str, int]()], "row limit"),
        ("MAX_TABLE_OUTPUT_CELLS", [{"a": 1, "b": 2}], "cell limit"),
        ("MAX_TABLE_OUTPUT_CELLS", [dict[str, int]()], "cell limit"),
    ],
)
def test_raw_table_limits_before_pydantic(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    limit: str,
    rows: list[dict[str, int]],
    message: str,
) -> None:
    path = tmp_path / "output"
    path.write_text(json.dumps({"columns": [{"id": "a"}, {"id": "b"}], "rows": rows}))
    monkeypatch.setattr(serialization, limit, 1)
    validate = Mock(side_effect=AssertionError)
    monkeypatch.setattr(Table, "model_validate", validate)

    with pytest.raises(UserFacingNodeError, match=message):
        read_value("table.data", path)

    validate.assert_not_called()


def test_table_error_has_no_private_cell_in_traceback(tmp_path: Path) -> None:
    path = tmp_path / "output"
    path.write_text(
        '{"columns":[{"id":"a","title":"A","value_type":"integer"}],"rows":[{"a":"PRIVATE_MARKER"}]}'
    )

    with pytest.raises(UserFacingNodeError) as error:
        read_value("table.data", path)

    assert "PRIVATE_MARKER" not in str(error.value)
    assert "PRIVATE_MARKER" not in "".join(traceback.format_exception(error.value))


@pytest.mark.parametrize("spec", [JSON_FILE, GEOJSON_FILE])
@pytest.mark.parametrize("constant", ["NaN", "Infinity", "-Infinity"])
def test_strict_file_json(
    tmp_path: Path, spec: ArtifactTypeSpec, constant: str
) -> None:
    path = tmp_path / "output"
    path.write_text('{"n":' + constant + "}")

    with pytest.raises(UserFacingNodeError, match="does not match"):
        confirm_file(spec, path)


def test_valid_json_file_uses_streaming_confirmation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "output"
    path.write_text('{"n":[' + "0," * 50000 + "1]}")
    monkeypatch.setattr(serialization, "MAX_JSON_OUTPUT_MEMBER_BYTES", 1)
    monkeypatch.setattr(Path, "read_bytes", Mock(side_effect=AssertionError))
    monkeypatch.setattr(json, "load", Mock(side_effect=AssertionError))

    confirm_file(JSON_FILE, path)


def test_png_with_valid_crc_and_bad_pixel_stream(tmp_path: Path) -> None:
    path = tmp_path / "output.png"
    Image.new("RGB", (4, 4)).save(path)
    data = bytearray(path.read_bytes())
    start = data.index(b"IDAT")
    end = start + 4 + int.from_bytes(data[start - 4 : start], "big")
    data[start + 4] = 0
    data[end : end + 4] = zlib.crc32(data[start:end]).to_bytes(4, "big")
    path.write_bytes(data)
    with Image.open(path) as image:
        image.verify()

    with pytest.raises(UserFacingNodeError, match="malformed"):
        codec.verify_staged_png(path)


def test_png_pixel_budget_precedes_load(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "output.png"
    Image.new("RGB", (4, 4)).save(path)
    monkeypatch.setattr(codec, "MAX_STAGED_PNG_PIXELS", 15)

    with pytest.raises(UserFacingNodeError, match="too large"):
        codec.verify_staged_png(path)


@pytest.mark.parametrize(
    ("spec", "media_type"), [(CSV_FILE, "text/csv"), (BLOB_FILE, "application/gzip")]
)
async def test_repeated_file_staged_and_charged_once(
    tmp_path: Path,
    spec: ArtifactTypeSpec,
    media_type: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = b"abc"
    row = ArtifactObject(
        uuid4(),
        spec.key.id,
        1,
        media_type,
        bucket="files",
        object_key="stored",
        byte_size=len(data),
        sha256=sha256(data).hexdigest(),
    )
    monkeypatch.setattr(serialization, "MAX_STAGED_INPUT_BYTES", len(data))
    storage = Mock(spec=FileStoragePort)
    storage.open_chunks = AsyncMock(return_value=BoundedReader(data))
    values = Mock(spec=ArtifactValues)
    values.open = AsyncMock(return_value=StoredArtifact(row, storage))
    sequence = ArtifactRefSequence.from_key(key=spec.key, item_refs=[row.ref()] * 100)
    port = PythonInputSpec("source", spec.key, PortShape.MANY, sequence)
    request = PythonExecutionRequest("", "", (port,), (), tmp_path)

    staged = await stage_inputs(request, values, row.workspace_id)

    paths = staged.inputs[0].staged_paths
    assert paths == (paths[0],) * 100
    assert list((tmp_path / "input" / "data").iterdir()) == [paths[0]]
    storage.open_chunks.assert_awaited_once()


@pytest.mark.parametrize("size", [3, None])
async def test_staged_input_budget_checks_recorded_and_streamed_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, size: int | None
) -> None:
    workspace = uuid4()
    rows = [
        ArtifactObject(
            workspace,
            "file.csv",
            1,
            "text/csv",
            bucket="files",
            object_key=str(i),
            byte_size=size,
        )
        for i in range(2)
    ]
    monkeypatch.setattr(serialization, "MAX_STAGED_INPUT_BYTES", 5)
    storage = Mock(spec=FileStoragePort)
    storage.open_chunks = AsyncMock(
        side_effect=[BoundedReader(b"abc"), BoundedReader(b"abc")]
    )
    values = Mock(spec=ArtifactValues)
    values.open = AsyncMock(side_effect=[StoredArtifact(row, storage) for row in rows])
    ports = tuple(
        PythonInputSpec(str(i), CSV_FILE.key, PortShape.ONE, row.ref())
        for i, row in enumerate(rows)
    )
    request = PythonExecutionRequest("", "", ports, (), tmp_path)

    with pytest.raises(UserFacingNodeError, match="staged input byte limit"):
        await stage_inputs(request, values, workspace)

    assert storage.open_chunks.await_count == (0 if size else 2)
    assert sum(p.stat().st_size for p in (tmp_path / "input" / "data").iterdir()) <= 5


@pytest.mark.parametrize(("data", "message"), [(b"ab", "size"), (b"abd", "digest")])
@pytest.mark.parametrize(
    ("spec", "media_type"), [(CSV_FILE, "text/csv"), (BLOB_FILE, "application/gzip")]
)
async def test_corrupt_input_rejected_and_closed(
    tmp_path: Path, spec: ArtifactTypeSpec, media_type: str, data: bytes, message: str
) -> None:
    row = ArtifactObject(
        uuid4(),
        spec.key.id,
        1,
        media_type,
        bucket="files",
        object_key="stored",
        byte_size=3,
        sha256=sha256(b"abc").hexdigest(),
    )
    stream = BoundedReader(data)
    storage = Mock(spec=FileStoragePort)
    storage.open_chunks = AsyncMock(return_value=stream)
    values = Mock(spec=ArtifactValues)
    values.open = AsyncMock(return_value=StoredArtifact(row, storage))
    port = PythonInputSpec("source", spec.key, PortShape.ONE, row.ref())
    request = PythonExecutionRequest("", "", (port,), (), tmp_path)

    with pytest.raises(UserFacingNodeError, match=message):
        await stage_inputs(request, values, row.workspace_id)

    assert stream.closed


async def test_cancelled_staging_waits_for_reader_before_closing(
    tmp_path: Path,
) -> None:
    loop = asyncio.get_running_loop()
    reading = asyncio.Event()
    release = Event()
    observations: list[bool] = []

    class Reader(BoundedReader):
        def read(self, size: int | None = -1, /) -> bytes:
            loop.call_soon_threadsafe(reading.set)
            release.wait()
            observations.append(self.closed)
            return super().read(size)

    stream = Reader(b"abc")
    row = ArtifactObject(
        uuid4(), "file.csv", 1, "text/csv", bucket="files", object_key="stored"
    )
    storage = Mock(spec=FileStoragePort)
    storage.open_chunks = AsyncMock(return_value=stream)
    values = Mock(spec=ArtifactValues)
    values.open = AsyncMock(return_value=StoredArtifact(row, storage))
    port = PythonInputSpec("source", CSV_FILE.key, PortShape.ONE, row.ref())
    request = PythonExecutionRequest("", "", (port,), (), tmp_path)
    task = asyncio.create_task(stage_inputs(request, values, row.workspace_id))
    await reading.wait()

    task.cancel()
    loop.call_soon(release.set)
    with pytest.raises(asyncio.CancelledError):
        await task

    assert observations == [False]
    assert stream.closed


@pytest.mark.parametrize("foreign", [False, True])
async def test_namedtuple_missing_page_source_writes_no_files(
    tmp_path: Path, foreign: bool
) -> None:
    workspace = uuid4()
    uow = InMemoryUnitOfWork()
    storage = GuardedStorage(LocalFileObjectStore(tmp_path / "objects"))
    values = ArtifactValues(
        FILE_ARTIFACTS,
        uow=uow,
        storage=storage,
        bucket="files",
        storage_backend="local",
    )
    source = ArtifactObject(uuid4(), "file.csv", 1, "text/csv")
    if foreign:
        async with uow:
            await uow.artifacts.add(source)
            await uow.commit()
    csv, page = tmp_path / "csv", tmp_path / "page"
    csv.write_bytes(b"key\n1\n")
    page.write_text(
        json.dumps(
            {
                "html": "{{data}}",
                "sources": {
                    "data": {
                        "artifact_id": str(source.id),
                        "artifact_type": "file.csv",
                        "schema_version": 1,
                    }
                },
            }
        )
    )
    ports = (
        PythonOutputSpec("csv", CSV_FILE.key, PortShape.ONE, True, "file"),
        PythonOutputSpec("page", HTML_PAGE.key, PortShape.ONE, True, "value"),
    )
    request = PythonExecutionRequest(
        "", "", (), ports, tmp_path, return_mode="namedtuple"
    )
    result = PythonExecutionResult(
        {}, "", "", 0, output_files={"csv": (csv,), "page": (page,)}
    )
    context = NodeExecutionContext(workspace_id=workspace)

    with pytest.raises(UserFacingNodeError, match="HTML page source"):
        await deserialize_outputs(request, result, values, context)

    async with uow:
        rows = await uow.artifacts.list_by_type(workspace, CSV_FILE.key)
    assert rows == []
    assert not (tmp_path / "objects").exists()


async def test_staged_file_inherits_conversion_and_run_metadata(tmp_path: Path) -> None:
    workspace = uuid4()
    uow = InMemoryUnitOfWork()
    storage = GuardedStorage(LocalFileObjectStore(tmp_path / "objects"))
    values = ArtifactValues(
        FILE_ARTIFACTS,
        uow=uow,
        storage=storage,
        bucket="files",
        storage_backend="local",
    )
    source = ArtifactObject(workspace, "file.csv", 1, "text/csv")
    csv = tmp_path / "csv"
    csv.write_text("a\n1\n")
    port = PythonOutputSpec("csv", CSV_FILE.key, PortShape.ONE, True, "file")
    request = PythonExecutionRequest("", "", (), (port,), tmp_path)
    result = PythonExecutionResult({}, "", "", 0, output_files={"csv": (csv,)})
    derivation = InputDerivation(
        conversion_keys=(ArtifactConversionKey("read.csv", 1),)
    )
    context = NodeExecutionContext(
        workspace_id=workspace,
        artifact_metadata={"run": "abc"},
        output_metadata={"peak": 100},
        input_provenance=MaterializationProvenance(
            {"data": (source.ref(),)}, {"data": (derivation,)}
        ),
    )

    await deserialize_outputs(request, result, values, context)

    async with uow:
        rows = await uow.artifacts.list_by_type(workspace, CSV_FILE.key)
    assert len(rows) == 1
    metadata = rows[0].metadata
    assert metadata["run"] == "abc"
    assert metadata["peak"] == 100
    assert metadata["provenance"] == {
        "data": [
            {
                "artifact_id": str(source.id),
                "artifact_type": "file.csv",
                "schema_version": 1,
                "conversion_keys": [{"id": "read.csv", "version": 1}],
            }
        ]
    }


async def test_run_row_budget_rejects_split_tables_before_json_load(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ports = tuple(
        PythonOutputSpec(name, TABLE_DATA.key, PortShape.ONE, True, "value")
        for name in ("left", "right")
    )
    files = {port.name: (tmp_path / port.name,) for port in ports}
    for (path,) in files.values():
        path.write_text('{"columns":[],"rows":[' + "{}," * 50_000 + "{}]}")
    request = PythonExecutionRequest("", "", (), ports, tmp_path)
    result = PythonExecutionResult({}, "", "", 0, output_files=files)
    context = NodeExecutionContext(workspace_id=uuid4())
    monkeypatch.setattr(json, "load", Mock(side_effect=AssertionError))

    with pytest.raises(UserFacingNodeError, match="table row limit"):
        await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)


@pytest.mark.parametrize(
    "second",
    [
        '{"rows":[{}],"columns":[{"id":"a"},{"id":"b"}]}',
        '{"columns":[],"rows":[{"a":1,"b":2}]}',
    ],
)
async def test_sequence_cell_budget_checks_width_and_entries_before_json_load(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, second: str
) -> None:
    first_path, second_path = tmp_path / "first", tmp_path / "second"
    first_path.write_text('{"columns":[{"id":"x","title":"X"}],"rows":[{"x":1}]}')
    second_path.write_text(second)
    port = PythonOutputSpec("tables", TABLE_DATA.key, PortShape.MANY, True, "value")
    request = PythonExecutionRequest("", "", (), (port,), tmp_path)
    result = PythonExecutionResult(
        {}, "", "", 0, output_files={"tables": (first_path, second_path)}
    )
    context = NodeExecutionContext(workspace_id=uuid4())
    monkeypatch.setattr(serialization, "MAX_TABLE_OUTPUT_CELLS", 2)
    monkeypatch.setattr(json, "load", Mock(side_effect=AssertionError))

    with pytest.raises(UserFacingNodeError, match="table cell limit"):
        await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)


@pytest.mark.parametrize(
    ("kind", "raw"),
    [
        ("json.data", r'{"nested":["\ud800"]}'),
        ("scalar.text", r'"\ud800"'),
        ("table.data", r'{"columns":[{"id":"x","title":"X"}],"rows":[{"x":"\ud800"}]}'),
    ],
)
async def test_lone_surrogate_rejected_before_writing_csv(
    tmp_path: Path, kind: str, raw: str
) -> None:
    csv, value = tmp_path / "csv", tmp_path / "value"
    csv.write_bytes(b"key\n1\n")
    value.write_text(raw)
    ports = (
        PythonOutputSpec("csv", CSV_FILE.key, PortShape.ONE, True, "file"),
        PythonOutputSpec(
            "value", ArtifactTypeKey(kind, 1), PortShape.ONE, True, "value"
        ),
    )
    request = PythonExecutionRequest(
        "", "", (), ports, tmp_path, return_mode="namedtuple"
    )
    result = PythonExecutionResult(
        {}, "", "", 0, output_files={"csv": (csv,), "value": (value,)}
    )
    context = NodeExecutionContext(workspace_id=uuid4())
    values = Mock(spec=ArtifactValues)

    with pytest.raises(UserFacingNodeError, match="invalid"):
        await deserialize_outputs(request, result, values, context)

    values.write_staged_file.assert_not_called()


@pytest.mark.parametrize("spec", [JSON_FILE, GEOJSON_FILE])
@pytest.mark.parametrize("token", ["string", "key", "fraction", "integer"])
def test_json_file_rejects_oversized_tokens(
    tmp_path: Path, spec: ArtifactTypeSpec, token: str
) -> None:
    path = tmp_path / "output"
    size = 1024 * 1024 + 1
    if token == "key":
        path.write_text('{"' + "a" * size + '":1}')
    elif token == "string":
        path.write_text('{"x":"' + "é" * (size // 2 + 1) + '"}')
    elif token == "fraction":
        path.write_text('{"x":0.' + "0" * size + "1}")
    else:
        path.write_text('{"x":' + "1" * size + "}")

    with pytest.raises(UserFacingNodeError, match="does not match"):
        confirm_file(spec, path)


def test_json_file_accepts_token_at_utf8_limit_with_escaped_quote(
    tmp_path: Path,
) -> None:
    path = tmp_path / "output"
    value = "a" * (64 * 1024 - 7) + '"'
    value += "1" * (1024 * 1024 - len(value))
    path.write_text(json.dumps({"x": value}, separators=(",", ":")))

    confirm_file(JSON_FILE, path)


def _write_table(path: Path, columns: list[str], rows: list[dict[str, object]]) -> None:
    table = Table.model_validate(
        {
            "columns": [{"id": column, "title": column} for column in columns],
            "rows": rows,
        }
    )
    path.write_text(table.model_dump_json())


async def test_python_lineage_supports_composite_keys_and_multiple_sources(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source"
    second = tmp_path / "second"
    output = tmp_path / "output"
    _write_table(
        source,
        ["district", "name"],
        [
            {"district": "A", "name": "One"},
            {"district": "B", "name": "One"},
            {"district": "A", "name": "Two"},
        ],
    )
    _write_table(second, ["code"], [{"code": "x"}, {"code": "y"}])
    _write_table(
        output,
        ["powiat", "name"],
        [
            {"powiat": "A", "name": "Two"},
            {"powiat": "A", "name": "One"},
        ],
    )
    request = PythonExecutionRequest(
        "",
        "",
        (
            PythonInputSpec(
                "gazetteer",
                TABLE_DATA.key,
                PortShape.ONE,
                staged_paths=(source,),
            ),
            PythonInputSpec(
                "evidence",
                TABLE_DATA.key,
                PortShape.ONE,
                staged_paths=(second,),
            ),
        ),
        (PythonOutputSpec("result", TABLE_DATA.key, PortShape.ONE, True, "value"),),
        tmp_path,
    )
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"result": (output,)},
        lineage=(
            PythonKeyLineage(
                output="result",
                source="gazetteer",
                on=(
                    (
                        PythonLineageColumn(kind="auto", value="powiat"),
                        PythonLineageColumn(kind="id", value="district"),
                    ),
                    (
                        PythonLineageColumn(kind="id", value="name"),
                        PythonLineageColumn(kind="auto", value="name"),
                    ),
                ),
                role="match",
            ),
            PythonExplicitLineage(
                output="result",
                source="evidence",
                pairs=((0, 1),),
                role="evidence",
            ),
        ),
    )
    context = NodeExecutionContext(
        workspace_id=uuid4(), input_provenance=MaterializationProvenance({})
    )

    await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert context.output_lineage["result"].mappings == (
        PortExplicitLineage(
            input_port="gazetteer",
            item_kind="row",
            pairs=((0, 2), (1, 0)),
            role="match",
        ),
        PortExplicitLineage(
            input_port="evidence",
            item_kind="row",
            pairs=((0, 1),),
            role="evidence",
        ),
    )


@pytest.fixture
def lineage_tables(tmp_path: Path) -> tuple[PythonExecutionRequest, Path]:
    source = Table(
        columns=[
            TableColumn(id="column_3", title="Code"),
            TableColumn(id="column_4", title="column_3"),
        ],
        rows=[
            {"column_3": "1", "column_4": "01"},
            {"column_3": "01", "column_4": "1"},
        ],
    )
    output = Table(
        columns=[
            TableColumn(id="code", title="Code"),
            TableColumn(id="city", title="P" * 1_024),
            TableColumn(id="town", title="P" * 1_024),
        ],
        rows=[{"code": "01", "city": "A", "town": "B"}],
    )
    source_path = tmp_path / "source"
    output_path = tmp_path / "output"
    source_path.write_text(source.model_dump_json())
    output_path.write_text(output.model_dump_json())
    request = PythonExecutionRequest(
        "",
        "",
        (
            PythonInputSpec(
                "gazetteer", TABLE_DATA.key, PortShape.ONE, staged_paths=(source_path,)
            ),
        ),
        (PythonOutputSpec("matched", TABLE_DATA.key, PortShape.ONE, True, "value"),),
        tmp_path,
    )
    return request, output_path


@pytest.mark.parametrize(
    ("strict_text", "expected"),
    [(False, ((0, 0), (0, 1))), (True, ((0, 1),))],
)
async def test_python_key_lineage_resolves_titles_and_explicit_ids_before_matching(
    lineage_tables: tuple[PythonExecutionRequest, Path],
    strict_text: bool,
    expected: tuple[tuple[int, int], ...],
) -> None:
    request, output = lineage_tables
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"matched": (output,)},
        lineage=(
            PythonKeyLineage(
                output="matched",
                source="gazetteer",
                on=(
                    (
                        PythonLineageColumn(kind="auto", value="Code"),
                        PythonLineageColumn(kind="id", value="column_3"),
                    ),
                ),
                strict_text=strict_text,
            ),
        ),
    )
    context = NodeExecutionContext(
        workspace_id=uuid4(), input_provenance=MaterializationProvenance({})
    )

    await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert context.output_lineage["matched"].mappings == (
        PortExplicitLineage(input_port="gazetteer", item_kind="row", pairs=expected),
    )


@pytest.mark.parametrize(
    ("output_key", "source_key", "expected"),
    [
        (
            PythonLineageColumn(kind="auto", value="P" * 1_024),
            PythonLineageColumn(kind="auto", value="Code"),
            r"output port 'matched'.*ambiguous.*lineage\.column_id.*'city'.*'town'",
        ),
        (
            PythonLineageColumn(kind="auto", value="code"),
            PythonLineageColumn(kind="auto", value="column_3"),
            r"source port 'gazetteer'.*ambiguous.*lineage\.column_id.*'column_3'.*'column_4'",
        ),
        (
            PythonLineageColumn(kind="auto", value="Code"),
            PythonLineageColumn(kind="id", value="Code"),
            "source port 'gazetteer'.*no column id 'Code'",
        ),
        (
            PythonLineageColumn(kind="auto", value="missing"),
            PythonLineageColumn(kind="auto", value="Code"),
            "output port 'matched'.*no column id or title 'missing'",
        ),
    ],
)
async def test_python_key_lookup_errors_identify_the_port_and_candidates(
    lineage_tables: tuple[PythonExecutionRequest, Path],
    output_key: PythonLineageColumn,
    source_key: PythonLineageColumn,
    expected: str,
) -> None:
    request, output = lineage_tables
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"matched": (output,)},
        lineage=(
            PythonKeyLineage(
                output="matched", source="gazetteer", on=((output_key, source_key),)
            ),
        ),
    )
    context = NodeExecutionContext(workspace_id=uuid4())

    with pytest.raises(UserFacingNodeError, match=expected):
        await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert not context.output_lineage


async def test_python_lineage_rejects_duplicate_pairs_after_column_resolution(
    lineage_tables: tuple[PythonExecutionRequest, Path],
) -> None:
    request, output = lineage_tables
    code = PythonLineageColumn(kind="auto", value="Code")
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"matched": (output,)},
        lineage=(
            PythonKeyLineage(
                output="matched",
                source="gazetteer",
                on=(
                    (code, code),
                    (
                        PythonLineageColumn(kind="auto", value="code"),
                        PythonLineageColumn(kind="id", value="column_3"),
                    ),
                ),
            ),
        ),
    )
    context = NodeExecutionContext(workspace_id=uuid4())

    with pytest.raises(
        UserFacingNodeError, match="pair of key columns must be distinct"
    ):
        await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert not context.output_lineage


@pytest.mark.parametrize(
    ("limit", "expected"),
    [
        ("MAX_PYTHON_LINEAGE_DECLARATIONS", "declaration limit"),
        ("MAX_PYTHON_LINEAGE_PAIRS", "row-pair limit"),
    ],
)
async def test_python_key_lineage_enforces_aggregate_limits_before_registration(
    lineage_tables: tuple[PythonExecutionRequest, Path],
    monkeypatch: pytest.MonkeyPatch,
    limit: str,
    expected: str,
) -> None:
    request, output = lineage_tables
    code = PythonLineageColumn(kind="auto", value="Code")
    monkeypatch.setattr(serialization, limit, 1)
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"matched": (output,)},
        lineage=(
            PythonExplicitLineage(
                output="matched", source="gazetteer", pairs=((0, 0),)
            ),
            PythonKeyLineage(
                output="matched",
                source="gazetteer",
                on=((code, code),),
                strict_text=True,
            ),
        ),
    )
    context = NodeExecutionContext(workspace_id=uuid4())

    with pytest.raises(UserFacingNodeError, match=expected):
        await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert not context.output_lineage


async def test_python_identity_lineage_requires_equal_row_counts(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source"
    output = tmp_path / "output"
    _write_table(source, ["key"], [{"key": 1}, {"key": 2}])
    _write_table(output, ["key"], [{"key": 1}])
    request = PythonExecutionRequest(
        "",
        "",
        (
            PythonInputSpec(
                "source", TABLE_DATA.key, PortShape.ONE, staged_paths=(source,)
            ),
        ),
        (PythonOutputSpec("result", TABLE_DATA.key, PortShape.ONE, True, "value"),),
        tmp_path,
    )
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"result": (output,)},
        lineage=(PythonIdentityLineage(output="result", source="source"),),
    )
    context = NodeExecutionContext(workspace_id=uuid4())

    with pytest.raises(UserFacingNodeError, match="equal table row counts"):
        await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert context.output_lineage == {}


async def test_python_identity_lineage_records_a_compact_mapping(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source"
    output = tmp_path / "output"
    _write_table(source, ["key"], [{"key": 1}, {"key": 2}])
    _write_table(output, ["renamed"], [{"renamed": "a"}, {"renamed": "b"}])
    request = PythonExecutionRequest(
        "",
        "",
        (
            PythonInputSpec(
                "źródło", TABLE_DATA.key, PortShape.ONE, staged_paths=(source,)
            ),
        ),
        (PythonOutputSpec("result", TABLE_DATA.key, PortShape.ONE, True, "value"),),
        tmp_path,
    )
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"result": (output,)},
        lineage=(
            PythonIdentityLineage(output="result", source="źródło", role="source"),
        ),
    )
    context = NodeExecutionContext(
        workspace_id=uuid4(), input_provenance=MaterializationProvenance({})
    )

    await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert context.output_lineage["result"].mappings == (
        PortIdentityLineage(
            input_port="źródło", item_kind="row", count=2, role="source"
        ),
    )


async def test_invalid_python_lineage_precedes_any_staged_file_write(
    tmp_path: Path,
) -> None:
    source, output, csv = tmp_path / "source", tmp_path / "output", tmp_path / "csv"
    _write_table(source, ["key"], [{"key": 1}])
    _write_table(output, ["key"], [{"key": 1}])
    csv.write_text("key\n1\n")
    request = PythonExecutionRequest(
        "",
        "",
        (
            PythonInputSpec(
                "source", TABLE_DATA.key, PortShape.ONE, staged_paths=(source,)
            ),
        ),
        (
            PythonOutputSpec("result", TABLE_DATA.key, PortShape.ONE, True, "value"),
            PythonOutputSpec("csv", CSV_FILE.key, PortShape.ONE, True, "file"),
        ),
        tmp_path,
    )
    result = PythonExecutionResult(
        {},
        "",
        "",
        0,
        output_files={"result": (output,), "csv": (csv,)},
        lineage=(
            PythonExplicitLineage(output="result", source="source", pairs=((0, 1),)),
        ),
    )
    context = NodeExecutionContext(workspace_id=uuid4())
    values = Mock(spec=ArtifactValues)

    with pytest.raises(UserFacingNodeError, match="outside its table"):
        await deserialize_outputs(request, result, values, context)

    values.write_staged_file.assert_not_called()
    assert context.output_lineage == {}
