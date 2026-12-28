"""Exercise the actual CLI, sandbox and binary tar protocol."""

import asyncio
import gzip
import json
import os
import shutil
import subprocess
import sys
import tarfile
from collections.abc import Iterator
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock
from uuid import uuid4

import pytest
from grafy_core.artifacts import ArtifactTypeKey, NodeInput
from grafy_core.artifacts.conversions import PNG_FILE_TO_RASTER
from grafy_core.artifacts.documents import FILE_ARTIFACTS, BlobFile, PngFile
from grafy_core.artifacts.lineage import PortExplicitLineage, PortIdentityLineage
from grafy_core.code.python_ast import analyze_python_source
from grafy_core.contracts.code_execution import (
    CodeExecutionEnvironmentSpec,
    CodeExecutionPolicy,
    PythonExecutionRequest,
    PythonExplicitLineage,
    PythonIdentityLineage,
    PythonInputSpec,
    PythonKeyLineage,
    PythonLineageColumn,
    PythonOutputSpec,
)
from grafy_core.contracts.files import BLOB_FILE, PNG_FILE
from grafy_core.contracts.table import Table
from grafy_core.nodes import (
    NodeExecutionContext,
    PortShape,
    UserFacingNodeError,
    resolve_node_contracts,
)
from grafy_core.plugins import PluginRuntimeContext
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_storage import LocalFileObjectStore
from grafy_testkit.fakes.transactions import GuardedStorage
from grafy_workbench.code import docker_runner
from grafy_workbench.code.docker_environment import (
    DockerEnvironmentConfig,
    DockerEnvironmentNode,
)
from grafy_workbench.code.docker_runner import DockerPythonExecution
from grafy_workbench.code.python_execute import (
    PythonExecuteConfig,
    PythonExecuteInput,
    PythonExecuteNode,
)
from grafy_workbench.code.serialization import deserialize_outputs, read_value
from PIL import Image

IMAGE = os.environ.get("GRAFY_TEST_PYTHON_IMAGE", "grafy-python-data-science:local")
SPEC = CodeExecutionEnvironmentSpec(IMAGE, "Test", max_log_bytes=32)
SERVICE = DockerPythonExecution("docker", "test", SPEC, 1024, 1, 20)
CONTEXT = NodeExecutionContext(workspace_id=uuid4())
INTEGER = ArtifactTypeKey("scalar.integer", 1)
TABLE = ArtifactTypeKey("table.data", 1)


@pytest.fixture(scope="module", autouse=True)
def docker_image() -> None:
    if (
        not shutil.which("docker")
        or subprocess.run(["docker", "info"], capture_output=True).returncode
    ):
        pytest.skip("Docker is unavailable")
    if subprocess.run(
        ["docker", "image", "inspect", IMAGE], capture_output=True
    ).returncode:
        pytest.skip("Python image has not been built")


@pytest.fixture
def root() -> Iterator[Path]:
    with TemporaryDirectory(
        dir=Path.home() if sys.platform == "darwin" else None
    ) as directory:
        yield Path(directory)


def request_for(root: Path, code: str) -> PythonExecutionRequest:
    return PythonExecutionRequest(
        code,
        "",
        (),
        (PythonOutputSpec("result", INTEGER, PortShape.ONE, True, "value"),),
        root,
    )


async def managed() -> set[bytes]:
    proc = await asyncio.create_subprocess_exec(
        "docker",
        "ps",
        "-aq",
        "--filter",
        "label=grafy.managed=python-execution",
        stdout=asyncio.subprocess.PIPE,
    )
    output, _ = await proc.communicate()
    assert proc.returncode == 0
    return set(output.splitlines())


async def test_real_isolation_statelessness_and_log_cap(root: Path) -> None:
    probe = """
import os, socket, errno
from pathlib import Path

def run() -> int:
    assert os.getuid() == os.getgid() == 65534
    assert {name for _, name in socket.if_nameindex()} == {"lo"}
    assert socket.socket().connect_ex(("192.0.2.1",443)) == errno.ENETUNREACH
    assert not Path("/var/run/docker.sock").exists()
    assert not any(key.startswith("GRAFY_") for key in os.environ)
    status = Path("/proc/self/status").read_text().splitlines()
    assert "CapEff:\\t0000000000000000" in status
    assert "NoNewPrivs:\\t1" in status
    for target in ["/etc/test", "/input/user_code.py", "/input/manifest.json"]:
        try:
            Path(target).open("ab").close()
        except OSError as exc:
            assert exc.errno == errno.EROFS
        else:
            raise AssertionError
    assert not Path("marker").exists()
    Path("marker").touch()
    print("x" * 1000000)
    os.write(1, b"native stdout")
    return 42
"""
    for i in range(2):
        workdir = root / str(i)
        workdir.mkdir()

        result = await SERVICE.execute(request_for(workdir, probe), context=CONTEXT)

        assert result.stderr == "x" * 32
        assert result.output_files["result"][0].read_text() == "42"
    with tarfile.open(root / "1" / "output.tar") as archive:
        result_stream = archive.extractfile("result.json")
        assert result_stream is not None
        protocol = json.load(result_stream)
    assert "lineage" not in protocol


@pytest.mark.parametrize("cancel", [True, False])
async def test_live_container_removed_on_interruption(
    root: Path, monkeypatch: pytest.MonkeyPatch, cancel: bool
) -> None:
    previous = await managed()
    started = asyncio.Event()

    async def observe(stream: asyncio.StreamReader, limit: int) -> str:
        line = await stream.readline()
        if line == b"ready\n":
            started.set()
        return line.decode()

    monkeypatch.setattr(docker_runner, "_logs", observe)
    request = request_for(
        root,
        'import signal\ndef run() -> int:\n    print("ready", flush=True)\n    signal.pause()',
    )
    service = replace(SERVICE, timeout_seconds=20 if cancel else 3)
    task = asyncio.create_task(service.execute(request, context=CONTEXT))
    await asyncio.wait_for(started.wait(), 10)
    running = await managed()
    assert running - previous

    if cancel:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        with pytest.raises(UserFacingNodeError, match="timed out"):
            await task
    remaining = await managed()

    assert not remaining.intersection(running - previous)


async def test_runtime_exception_exposes_type_and_location_only(root: Path) -> None:
    request = request_for(
        root, 'def run() -> int:\n    raise ValueError("private data")'
    )

    with pytest.raises(UserFacingNodeError, match="ValueError on line 2") as error:
        await SERVICE.execute(request, context=CONTEXT)

    assert "private data" not in str(error.value)


async def test_dataframes_defaults_optional_and_many_round_trip(root: Path) -> None:
    code = """
import pandas as pd
import polars as pl
class Outputs(NamedTuple):
    frames: list[Table]
    values: list[int]
    absent: str | None

def run(a: pl.DataFrame, b: pd.DataFrame, c: Table, nums: list[int], optional: str | None, step: int = 2) -> Outputs:
    assert isinstance(a, pl.DataFrame) and isinstance(b, pd.DataFrame) and isinstance(c, dict)
    assert a.columns == list(b.columns) == ["key"]
    return Outputs([a, b, c], [n*step for n in nums], optional)
"""
    table = root / "table"
    table.write_text(
        json.dumps(
            {
                "columns": [{"id": "key", "title": "key", "value_type": "integer"}],
                "rows": [{"key": 5}],
            }
        )
    )
    empty = root / "empty"
    empty.write_text(
        json.dumps({"columns": [{"id": "key", "title": "key"}], "rows": []})
    )
    first, second = root / "one", root / "two"
    first.write_text("4")
    second.write_text("7")
    text = ArtifactTypeKey("scalar.text", 1)
    request = PythonExecutionRequest(
        code,
        "",
        (
            PythonInputSpec(
                "a",
                TABLE,
                PortShape.ONE,
                staged_paths=(empty,),
                annotation_hint="polars",
            ),
            PythonInputSpec(
                "b",
                TABLE,
                PortShape.ONE,
                staged_paths=(table,),
                annotation_hint="pandas",
            ),
            PythonInputSpec(
                "c",
                TABLE,
                PortShape.ONE,
                staged_paths=(table,),
                annotation_hint="table",
            ),
            PythonInputSpec(
                "nums", INTEGER, PortShape.MANY, staged_paths=(first, second)
            ),
            PythonInputSpec("optional", text, PortShape.ONE, present=False),
            PythonInputSpec(
                "step", INTEGER, PortShape.ONE, present=False, has_default=True
            ),
        ),
        (
            PythonOutputSpec("frames", TABLE, PortShape.MANY, True, "value"),
            PythonOutputSpec("values", INTEGER, PortShape.MANY, True, "value"),
            PythonOutputSpec("absent", text, PortShape.ONE, False, "value"),
        ),
        root,
        return_mode="namedtuple",
    )

    result = await SERVICE.execute(request, context=CONTEXT)
    frames = [read_value("table.data", path) for path in result.output_files["frames"]]

    assert all(isinstance(frame, Table) for frame in frames)
    assert [frame.rows for frame in frames if isinstance(frame, Table)] == [
        [],
        [{"key": 5}],
        [{"key": 5}],
    ]
    assert [path.read_text() for path in result.output_files["values"]] == ["8", "14"]
    assert "absent" not in result.output_files


@pytest.mark.parametrize("names", ['["duplicate", "duplicate"]', '[1, "1"]'])
async def test_pandas_columns_must_be_unique_before_converting_to_records(
    root: Path, names: str
) -> None:
    code = f"""
def run() -> pd.DataFrame:
    return pd.DataFrame([[11, 12]], columns={names})
"""
    request = PythonExecutionRequest(
        code,
        "",
        (),
        (PythonOutputSpec("result", TABLE, PortShape.ONE, True, "value"),),
        root,
    )

    with pytest.raises(UserFacingNodeError, match="column names must be unique"):
        await SERVICE.execute(request, context=CONTEXT)


async def test_dataframe_titles_follow_the_declared_sources_per_output(
    root: Path,
) -> None:
    code = """
class Frames(NamedTuple):
    original: pl.DataFrame
    mixed: pl.DataFrame
    unrelated: pl.DataFrame

def run(a: pl.DataFrame, b: pl.DataFrame) -> Frames:
    lineage.identity(output="mixed", source="a")
    lineage.identity(output="mixed", source="b")
    return Frames(a, a + b, pl.DataFrame({"first": [0]}))
"""
    sources: list[PythonInputSpec] = []
    for port, title in (("a", "Population"), ("b", "Area")):
        source = root / port
        source.write_text(
            json.dumps(
                {
                    "columns": [
                        {"id": "first", "title": title},
                        {"id": "second", "title": "Count"},
                    ],
                    "rows": [{"first": 1, "second": 5}],
                }
            )
        )
        sources.append(
            PythonInputSpec(
                port,
                TABLE,
                PortShape.ONE,
                staged_paths=(source,),
                annotation_hint="polars",
            )
        )
    request = PythonExecutionRequest(
        code,
        "",
        tuple(sources),
        tuple(
            PythonOutputSpec(port, TABLE, PortShape.ONE, True, "value")
            for port in ("original", "mixed", "unrelated")
        ),
        root,
        return_mode="namedtuple",
    )

    result = await SERVICE.execute(request, context=CONTEXT)

    titles: dict[str, list[str]] = {}
    for port, paths in result.output_files.items():
        table = read_value("table.data", paths[0])
        assert isinstance(table, Table)
        titles[port] = [column.title for column in table.columns]
    assert titles == {
        "original": ["Population", "Count"],
        "mixed": ["first", "Count"],
        "unrelated": ["first"],
    }


async def test_lineage_api_round_trips_all_declaration_kinds(root: Path) -> None:
    code = """
class Outputs(NamedTuple):
    matched: Table
    same: Table

def run(source: Table) -> Outputs:
    matched = {
        "columns": source["columns"],
        "rows": [dict(row) for row in reversed(source["rows"])],
    }
    lineage.by_key(
        output="matched",
        source="source",
        on=["District", lineage.column_id("name")],
        cardinality="one_to_one",
        role="key",
    )
    lineage.explicit(
        output="matched", source="source", pairs=[(0, 1), (1, 0)], role="exact"
    )
    lineage.identity(output="same", source="source", role="copy")
    source["rows"][0]["name"] = "mutated only inside the sandbox"
    return Outputs(matched, source)
"""
    source = root / "source"
    source.write_text(
        json.dumps(
            {
                "columns": [
                    {"id": "district", "title": "District"},
                    {"id": "name", "title": "Name"},
                ],
                "rows": [
                    {"district": "A", "name": "One"},
                    {"district": "A", "name": "Two"},
                ],
            }
        )
    )
    request = PythonExecutionRequest(
        code,
        "",
        (
            PythonInputSpec(
                "source",
                TABLE,
                PortShape.ONE,
                staged_paths=(source,),
                annotation_hint="table",
            ),
        ),
        (
            PythonOutputSpec("matched", TABLE, PortShape.ONE, True, "value"),
            PythonOutputSpec("same", TABLE, PortShape.ONE, True, "value"),
        ),
        root,
        return_mode="namedtuple",
    )

    result = await SERVICE.execute(request, context=CONTEXT)
    context = NodeExecutionContext(
        workspace_id=uuid4(), input_provenance=MaterializationProvenance({})
    )
    await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    district = PythonLineageColumn(kind="auto", value="District")
    name = PythonLineageColumn(kind="id", value="name")
    assert result.lineage == (
        PythonKeyLineage(
            output="matched",
            source="source",
            on=((district, district), (name, name)),
            cardinality="one_to_one",
            role="key",
        ),
        PythonExplicitLineage(
            output="matched",
            source="source",
            pairs=((0, 1), (1, 0)),
            role="exact",
        ),
        PythonIdentityLineage(output="same", source="source", role="copy"),
    )
    assert context.output_lineage["matched"].mappings == (
        PortExplicitLineage(
            input_port="source",
            item_kind="row",
            pairs=((0, 1), (1, 0)),
            role="key",
        ),
        PortExplicitLineage(
            input_port="source",
            item_kind="row",
            pairs=((0, 1), (1, 0)),
            role="exact",
        ),
    )
    assert context.output_lineage["same"].mappings == (
        PortIdentityLineage(input_port="source", item_kind="row", count=2, role="copy"),
    )


@pytest.mark.parametrize(
    "keys",
    [
        'on="Code"',
        'on=["Code", "District"]',
        'output_on="Code", source_on=lineage.column_id("column_3")',
        'output_on=[lineage.column_id("code"), "District"], '
        'source_on=[lineage.column_id("column_3"), "district"]',
    ],
)
async def test_lineage_matches_original_input_and_verified_output(
    root: Path, keys: str
) -> None:
    code = f"""
def run(rows: Table) -> Table:
    rows["columns"][0]["title"] = "changed in Python"
    rows["rows"][0]["column_3"] = "changed in Python"
    lineage.by_key(output="result", source="rows", {keys}, strict_text=True)
    return {{
        "columns": [
            {{"id": "code", "title": "Code"}},
            {{"id": "area", "title": "District"}},
        ],
        "rows": [{{"code": "01", "area": "A"}}],
    }}
"""
    source = root / "source"
    source.write_text(
        json.dumps(
            {
                "columns": [
                    {"id": "column_3", "title": "Code"},
                    {"id": "district", "title": "District"},
                    {"id": "other", "title": "column_3"},
                ],
                "rows": [
                    {"column_3": "01", "district": "A", "other": "1"},
                    {"column_3": "1", "district": "A", "other": "01"},
                ],
            }
        )
    )
    request = PythonExecutionRequest(
        code,
        "",
        (
            PythonInputSpec(
                "rows",
                TABLE,
                PortShape.ONE,
                staged_paths=(source,),
                annotation_hint="table",
            ),
        ),
        (PythonOutputSpec("result", TABLE, PortShape.ONE, True, "value"),),
        root,
    )
    context = NodeExecutionContext(
        workspace_id=uuid4(), input_provenance=MaterializationProvenance({})
    )

    result = await SERVICE.execute(request, context=context)
    await deserialize_outputs(request, result, Mock(spec=ArtifactValues), context)

    assert context.output_lineage["result"].mappings == (
        PortExplicitLineage(input_port="rows", item_kind="row", pairs=((0, 0),)),
    )


@pytest.mark.parametrize(
    "keys",
    [
        "",
        'on=[("out", "in")]',
        'on=[["out", "in"]]',
        'on=("a", "b")',
        'on={"kind": "id", "value": "a"}',
        'on="a", output_on="a", source_on="b"',
        'output_on="a"',
        'source_on="a"',
        'output_on="a", source_on=["b"]',
        'output_on=["a"], source_on=["b", "c"]',
        "on=[]",
        'on=["a"] * 17',
        'on=lineage.column_id("")',
        'on=lineage.column_id("x" * 256)',
        'on="x" * 1025',
    ],
)
async def test_lineage_rejects_invalid_key_syntax(root: Path, keys: str) -> None:
    code = f"""
def run() -> int:
    lineage.by_key(output="result", source="rows", {keys})
    return 0
"""
    request = request_for(root, code)

    with pytest.raises(
        UserFacingNodeError, match=r"lineage\.by_key.*on=.*output_on=.*source_on="
    ):
        await SERVICE.execute(request, context=CONTEXT)


@pytest.mark.parametrize("option", ["strict_text=1", 'cardinality="all"'])
async def test_lineage_rejects_invalid_key_options(root: Path, option: str) -> None:
    code = f"""
def run() -> int:
    lineage.by_key(output="result", source="rows", on="Code", {option})
    return 0
"""
    request = request_for(root, code)

    with pytest.raises(UserFacingNodeError, match="strict_text.*cardinality"):
        await SERVICE.execute(request, context=CONTEXT)


async def test_maximum_explicit_lineage_uses_a_bounded_sidecar(root: Path) -> None:
    code = """
def run(source: Table) -> Table:
    lineage.explicit(
        output="result", source="source", pairs=[(99999, 99999)] * 100000
    )
    return {"columns": [], "rows": []}
"""
    source = root / "source"
    source.write_text('{"columns":[],"rows":[]}')
    request = PythonExecutionRequest(
        code,
        "",
        (
            PythonInputSpec(
                "source",
                TABLE,
                PortShape.ONE,
                staged_paths=(source,),
                annotation_hint="table",
            ),
        ),
        (PythonOutputSpec("result", TABLE, PortShape.ONE, True, "value"),),
        root,
    )

    result = await SERVICE.execute(request, context=CONTEXT)

    (declaration,) = result.lineage
    assert isinstance(declaration, PythonExplicitLineage)
    assert len(declaration.pairs) == 100_000
    assert (root / "output.tar").stat().st_size < SPEC.max_output_bytes


async def test_real_output_limit_removes_container(root: Path) -> None:
    previous = await managed()
    service = replace(SERVICE, spec=replace(SPEC, max_output_bytes=4096))
    request = request_for(root, "def run() -> int: return 1")

    with pytest.raises(UserFacingNodeError, match="output byte limit"):
        await service.execute(request, context=CONTEXT)
    remaining = await managed()

    assert not remaining - previous
    assert (root / "output.tar").stat().st_size <= 4096


async def test_image_and_file_sequences_use_the_same_protocol(root: Path) -> None:
    from grafy_core.raster.codec import verify_staged_png

    code = """
from PIL import Image
class Outputs(NamedTuple):
    image: RasterImage
    files: list[CsvFile]

def run() -> Outputs:
    return Outputs(Image.new("RGB", (4, 3)), [b"first", "second", bytearray(b"third")])
"""
    request = PythonExecutionRequest(
        code,
        "",
        (),
        (
            PythonOutputSpec(
                "image",
                ArtifactTypeKey("image.raster", 1),
                PortShape.ONE,
                True,
                "value",
            ),
            PythonOutputSpec(
                "files", ArtifactTypeKey("file.csv", 1), PortShape.MANY, True, "file"
            ),
        ),
        root,
        return_mode="namedtuple",
    )

    result = await SERVICE.execute(request, context=CONTEXT)
    verify_staged_png(result.output_files["image"][0])

    assert [path.read_bytes() for path in result.output_files["files"]] == [
        b"first",
        b"second",
        b"third",
    ]


@pytest.mark.parametrize("alias", ["pd", "pl"])
@pytest.mark.parametrize("value", ["inf", "-inf"])
async def test_dataframe_infinities_are_rejected(
    root: Path, alias: str, value: str
) -> None:
    code = f"""
def run() -> {alias}.DataFrame:
    return {alias}.DataFrame({{"number":[float("{value}")]}})
"""
    request = PythonExecutionRequest(
        code,
        "",
        (),
        (PythonOutputSpec("result", TABLE, PortShape.ONE, True, "value"),),
        root,
    )

    with pytest.raises(UserFacingNodeError, match="ValueError"):
        await SERVICE.execute(request, context=CONTEXT)


@pytest.mark.parametrize("value", ["inf", "-inf", "nan"])
async def test_scalar_nonfinite_rejected(root: Path, value: str) -> None:
    code = f'def run() -> float: return float("{value}")'
    port = PythonOutputSpec(
        "result", ArtifactTypeKey("scalar.number", 1), PortShape.ONE, True, "value"
    )
    request = PythonExecutionRequest(code, "", (), (port,), root)

    with pytest.raises(UserFacingNodeError, match="ValueError"):
        await SERVICE.execute(request, context=CONTEXT)


async def test_output_only_aliases_preserve_empty_schema_and_missing_cells(
    root: Path,
) -> None:
    code = """
class Results(NamedTuple):
    pandas: list[pd.DataFrame]
    polars: list[pl.DataFrame]

def run() -> Results:
    return Results(
        [pd.DataFrame({"n":pd.Series(dtype="Int64")}), pd.DataFrame({"n":[float("nan")]})],
        [pl.DataFrame(schema={"n":pl.Int64}), pl.DataFrame({"n":[float("nan")]})],
    )
"""
    ports = tuple(
        PythonOutputSpec(name, TABLE, PortShape.MANY, True, "value")
        for name in ("pandas", "polars")
    )
    request = PythonExecutionRequest(
        code, "", (), ports, root, return_mode="namedtuple"
    )

    result = await SERVICE.execute(request, context=CONTEXT)

    for name in ("pandas", "polars"):
        empty, missing = [
            read_value("table.data", p) for p in result.output_files[name]
        ]
        assert isinstance(empty, Table) and isinstance(missing, Table)
        assert empty.columns[0].value_type == "integer"
        assert empty.rows == []
        assert missing.columns[0].value_type == "number"
        assert missing.rows == [{"n": None}]


async def test_matplotlib_chart_persists_as_png_and_converts_to_raster(
    root: Path,
) -> None:
    code = """
from pathlib import Path
from typing import Annotated
import matplotlib.pyplot as plt

def run() -> Annotated[Path, "file.png"]:
    fig, ax = plt.subplots(figsize=(6, 4))
    ax.bar(["Łódź", "Śląsk", "Żywiec"], [3, 5, 2])
    ax.set_title("Różnice")
    path = Path("chart.png")
    fig.savefig(path, dpi=150)
    plt.close(fig)
    return path
"""
    analysis = analyze_python_source(code)
    assert analysis.manifest
    config = PythonExecuteConfig(
        code=code, code_sha256=analysis.code_sha256, ports=analysis.manifest
    )
    uow = InMemoryUnitOfWork()
    storage = GuardedStorage(LocalFileObjectStore(root / "objects"))
    values = ArtifactValues(
        FILE_ARTIFACTS,
        uow=uow,
        storage=storage,
        bucket="files",
        storage_backend="local",
    )
    staging = root / "shared" / "runs"
    policy = CodeExecutionPolicy(True, "docker", {"test": SPEC}, staging, staging)
    node = PythonExecuteNode(
        PluginRuntimeContext(
            root, storage, uow, "files", values=values, code_execution=policy
        )
    )
    environment = replace(SERVICE, staging_dir=staging, staging_host_dir=staging)
    context = NodeExecutionContext(workspace_id=uuid4())

    await node.run(context, config, PythonExecuteInput(environment=environment))

    assert not list(staging.iterdir())
    async with uow:
        rows = await uow.artifacts.list_by_type(context.workspace_id, PNG_FILE.key)
    (row,) = rows
    assert row.ref().key() == ArtifactTypeKey("file.png", 1)
    chart = await values.resolve(row.ref(), context.workspace_id)
    assert isinstance(chart, PngFile)
    content = await chart.read(max_bytes=1024 * 1024)
    with Image.open(BytesIO(content)) as image:
        assert image.format == "PNG"
        assert image.size == (900, 600)
        # PNG stores integer pixels per metre, so 150 dpi rounds to 5906 px/m.
        expected_dpi = 5906 * 0.0254
        assert image.info["dpi"] == (expected_dpi, expected_dpi)
        image.verify()

    raster = await PNG_FILE_TO_RASTER.convert(chart)
    converted = await raster.read(max_bytes=len(content))

    assert PNG_FILE_TO_RASTER.id == "builtin.file.png_to_raster"
    assert PNG_FILE_TO_RASTER.target.spec.key == ArtifactTypeKey("image.raster", 1)
    assert raster.content_type == "image/png"
    assert converted == content


async def test_gzip_blob_round_trips_through_docker_and_python(root: Path) -> None:
    code = """
def run(source: BlobFile) -> Annotated[Path, "file.blob"]:
    target = BlobFile("copy.gz")
    target.write_bytes(source.read_bytes())
    return target
"""
    analysis = analyze_python_source(code)
    assert analysis.manifest
    config = PythonExecuteConfig(
        code=code, code_sha256=analysis.code_sha256, ports=analysis.manifest
    )
    uow = InMemoryUnitOfWork()
    storage = GuardedStorage(LocalFileObjectStore(root / "objects"))
    values = ArtifactValues(
        FILE_ARTIFACTS,
        uow=uow,
        storage=storage,
        bucket="files",
        storage_backend="local",
    )
    staging = root / "shared" / "runs"
    policy = CodeExecutionPolicy(True, "docker", {"test": SPEC}, staging, staging)
    node = PythonExecuteNode(
        PluginRuntimeContext(
            root, storage, uow, "files", values=values, code_execution=policy
        )
    )
    context = NodeExecutionContext(workspace_id=uuid4())
    data = gzip.compress(b"\xff\x00\xfe" * 100)
    source = await values.write(
        BLOB_FILE.key,
        BlobFile.from_content(
            data, content_type="application/gzip", filename="source.gz"
        ),
        ArtifactWriteContext(context, MaterializationProvenance({})),
    )
    docker = await DockerEnvironmentNode(policy).run(
        context, DockerEnvironmentConfig(environment="test"), NodeInput()
    )
    contracts = resolve_node_contracts(node, {}, config.model_dump(mode="json"))
    inputs = contracts.input_contract.model.model_validate(
        {"environment": docker.environment, "source": source}
    )

    output = await node.run(context, config, inputs)

    assert not list(staging.iterdir())
    async with uow:
        rows = await uow.artifacts.list_by_type(context.workspace_id, BLOB_FILE.key)
    (result,) = [row for row in rows if row.id != source.artifact_id]
    assert output.model_dump() == {"result": result.ref().model_dump()}
    blob = await values.resolve(result.ref(), context.workspace_id)
    assert isinstance(blob, BlobFile)
    assert blob.content_type == "application/octet-stream"
    content = await blob.read(max_bytes=len(data))
    assert content == data


@pytest.mark.parametrize("filename", ["", "/etc/passwd"])
async def test_blob_output_requires_a_file_in_the_sandbox(
    root: Path, filename: str
) -> None:
    code = f"def run() -> BlobFile: return Path({filename!r})"
    port = PythonOutputSpec("result", BLOB_FILE.key, PortShape.ONE, True, "file")
    request = PythonExecutionRequest(code, "", (), (port,), root)

    with pytest.raises(UserFacingNodeError, match="ValueError"):
        await SERVICE.execute(request, context=CONTEXT)
