import asyncio
import json
import os
import stat
import tarfile
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from threading import Event
from uuid import uuid4

import pytest
from grafy_core.contracts.code_execution import (
    CodeExecutionEnvironmentSpec,
    PythonExecutionRequest,
    PythonIdentityLineage,
    PythonInputSpec,
    PythonKeyLineage,
    PythonLineageColumn,
)
from grafy_core.contracts.files import CSV_FILE
from grafy_core.nodes import NodeExecutionContext, PortShape, UserFacingNodeError
from grafy_workbench.code import docker_runner
from grafy_workbench.code.docker_runner import (
    DockerPythonExecution,
    cleanup_orphaned_containers,
    extract_archive,
)

DIGEST = "sha256:" + "d" * 64
CID = "a" * 64
SPEC = CodeExecutionEnvironmentSpec("registered:local", "Test", max_log_bytes=6)
SERVICE = DockerPythonExecution("docker", "test", SPEC, 256, 0.5, 5, DIGEST)
CONTEXT = NodeExecutionContext(workspace_id=uuid4())


class Process:
    def __init__(
        self, data: bytes, *, pending: bool = False, stderr: bytes = b"abcdef" * 100_000
    ):
        self.stdout = asyncio.StreamReader()
        self.stderr = asyncio.StreamReader()
        self.stdout.feed_data(data)
        self.stderr.feed_data(stderr)
        self.returncode: int | None = None
        if not pending:
            self.finish()

    def finish(self) -> None:
        self.stdout.feed_eof()
        self.stderr.feed_eof()
        self.returncode = 0

    def kill(self) -> None:
        self.finish()

    async def communicate(self) -> tuple[bytes, bytes]:
        return await self.stdout.read(), await self.stderr.read()

    async def wait(self) -> int:
        assert self.returncode is not None
        return self.returncode


class Docker:
    def __init__(self):
        self.calls: list[tuple[str, ...]] = []
        self.started = asyncio.Event()
        self.pending = False
        self.fail_create = False
        self.label = ""
        self.fail_remove = False
        self.missing = False
        self.payload = BytesIO()
        with tarfile.open(fileobj=self.payload, mode="w") as archive:
            status = b'{"status":"ok","outputs":{}}'
            info = tarfile.TarInfo("result.json")
            info.size = len(status)
            archive.addfile(info, BytesIO(status))

    def result(
        self,
        document: dict[str, object],
        lineage: list[dict[str, object]] | None = None,
    ) -> None:
        self.payload = BytesIO()
        with tarfile.open(fileobj=self.payload, mode="w") as archive:
            data = json.dumps(document).encode()
            info = tarfile.TarInfo("result.json")
            info.size = len(data)
            archive.addfile(info, BytesIO(data))
            if lineage is not None:
                data = json.dumps({"declarations": lineage}).encode()
                info = tarfile.TarInfo("lineage.json")
                info.size = len(data)
                archive.addfile(info, BytesIO(data))

    async def spawn(self, binary: str, *args: str, **kwargs: object) -> Process:
        assert binary == "docker"
        self.calls.append(args)
        if args[0] == "inspect":
            return Process(self.label.encode())
        if args[0] == "create" and self.fail_create:
            raise OSError("name conflict")
        if args[0] == "rm" and self.missing:
            process = Process(b"", stderr=b"Error: No Such Container: " + CID.encode())
            process.returncode = 1
            return process
        if args[0] == "rm" and self.fail_remove:
            raise OSError("unavailable")
        if args[0] == "start":
            self.started.set()
            return Process(self.payload.getvalue(), pending=self.pending)
        return Process(CID.encode())


@pytest.fixture
def docker(monkeypatch: pytest.MonkeyPatch) -> Docker:
    cli = Docker()
    monkeypatch.setattr(asyncio, "create_subprocess_exec", cli.spawn)
    return cli


async def test_fixed_sandbox_and_truncated_stderr(
    docker: Docker, tmp_path: Path
) -> None:
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)

    result = await SERVICE.execute(request, context=CONTEXT)

    create, start, cleanup = docker.calls
    assert {
        "--network=none",
        "--read-only",
        "--user=65534:65534",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--pids-limit=64",
        "--cpus=0.5",
        "--memory=256m",
        "--memory-swap=256m",
        "--log-driver=none",
        "--label=grafy.managed=python-execution",
        "--tmpfs=/work:rw,noexec,nosuid,nodev,size=512m,mode=1777",
        "-w",
        "/work",
        "--pull=never",
    } <= set(create)
    mounts = [arg for arg in create if arg.startswith("type=bind")]
    assert len(mounts) == 2
    assert all(arg.endswith(",readonly") for arg in mounts)
    assert create[-4:] == (DIGEST, "python", "-I", "/runtime/entrypoint.py")
    assert start == ("start", "-a", CID)
    assert cleanup == ("rm", "-f", CID)
    assert result.stderr == "abcdef"


async def test_lineage_declarations_cross_the_sandbox_protocol(
    docker: Docker, tmp_path: Path
) -> None:
    docker.result(
        {
            "status": "ok",
            "outputs": {},
            "lineage": "lineage.json",
        },
        lineage=[
            {
                "kind": "identity",
                "output": "result",
                "source": "źródło",
                "role": "input",
            },
            {
                "kind": "by_key",
                "output": "result",
                "source": "źródło",
                "on": [
                    [
                        {"kind": "auto", "value": "a" * 1_024},
                        {"kind": "id", "value": "b" * 255},
                    ]
                ],
                "strict_text": True,
            },
        ],
    )
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)

    result = await SERVICE.execute(request, context=CONTEXT)

    assert result.lineage == (
        PythonIdentityLineage(output="result", source="źródło", role="input"),
        PythonKeyLineage(
            output="result",
            source="źródło",
            on=(
                (
                    PythonLineageColumn(kind="auto", value="a" * 1_024),
                    PythonLineageColumn(kind="id", value="b" * 255),
                ),
            ),
            strict_text=True,
        ),
    )


@pytest.mark.parametrize(
    ("error_type", "expected"),
    [
        ("DuplicateDataFrameColumns", "DataFrame column names must be unique as text."),
        ("InvalidLineageKeys", "In lineage.by_key, use on="),
        ("InvalidLineageOptions", "In lineage.by_key, strict_text must be"),
    ],
)
async def test_runtime_guidance_never_repeats_untrusted_error_text(
    docker: Docker, tmp_path: Path, error_type: str, expected: str
) -> None:
    docker.result(
        {
            "status": "error",
            "error_type": error_type,
            "message": "secret from user code",
            "traceback": 'File "/input/user_code.py", line 777, secret traceback',
        }
    )
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)

    with pytest.raises(UserFacingNodeError) as error:
        await SERVICE.execute(request, context=CONTEXT)

    assert str(error.value).startswith(expected)
    assert "secret" not in str(error.value)
    assert "777" not in str(error.value)


_COLUMN = {"kind": "auto", "value": "key"}


@pytest.mark.parametrize(
    "fields",
    [
        {"kind": "explicit", "pairs": [[0, -1]]},
        {"kind": "by_key", "on": [["a", "b"]]},
        {"kind": "by_key", "on": []},
        {"kind": "by_key", "on": [[_COLUMN]]},
        {"kind": "by_key", "on": [[_COLUMN, _COLUMN]] * 17},
        {"kind": "by_key", "on": [[_COLUMN, _COLUMN]], "strict_text": 1},
        {"kind": "by_key", "on": [[_COLUMN, _COLUMN]], "strict_text": "false"},
        {"kind": "by_key", "on": [[_COLUMN, _COLUMN]], "cardinality": "all"},
        {"kind": "by_key", "on": [[_COLUMN, {"value": "key"}]]},
        {"kind": "by_key", "on": [[_COLUMN, {"kind": "title", "value": "a"}]]},
        {"kind": "by_key", "on": [[_COLUMN, {"kind": "id", "value": 3}]]},
        {"kind": "by_key", "on": [[_COLUMN, {"kind": "id", "value": ""}]]},
        {"kind": "by_key", "on": [[_COLUMN, {"kind": "id", "value": "x" * 256}]]},
        {"kind": "by_key", "on": [[_COLUMN, {"kind": "auto", "value": "x" * 1_025}]]},
        {"kind": "by_key", "on": [[_COLUMN, {**_COLUMN, "extra": True}]]},
    ],
)
async def test_invalid_lineage_declaration_is_rejected_by_the_host(
    docker: Docker, tmp_path: Path, fields: dict[str, object]
) -> None:
    docker.result(
        {
            "status": "ok",
            "outputs": {},
            "lineage": "lineage.json",
        },
        lineage=[{"output": "result", "source": "source", **fields}],
    )
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)

    with pytest.raises(UserFacingNodeError, match="read its output"):
        await SERVICE.execute(request, context=CONTEXT)


async def test_over_limit_stops_before_eof(docker: Docker, tmp_path: Path) -> None:
    docker.pending = True
    service = replace(SERVICE, spec=replace(SPEC, max_output_bytes=100))
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)

    with pytest.raises(UserFacingNodeError, match="output byte limit"):
        await service.execute(request, context=CONTEXT)

    assert docker.calls[-1] == ("rm", "-f", CID)
    assert (tmp_path / "output.tar").stat().st_size <= 100


@pytest.mark.parametrize("cancel", [True, False])
async def test_interruption_forces_removal(
    docker: Docker, tmp_path: Path, cancel: bool
) -> None:
    docker.pending = True
    service = replace(SERVICE, timeout_seconds=5 if cancel else 1)
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)
    task = asyncio.create_task(service.execute(request, context=CONTEXT))
    await docker.started.wait()

    if cancel:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        with pytest.raises(UserFacingNodeError, match="timed out"):
            await task

    assert docker.calls[-1] == ("rm", "-f", CID)


async def test_startup_removes_only_managed_ids(docker: Docker) -> None:
    await cleanup_orphaned_containers("docker")

    assert docker.calls == [
        ("ps", "-aq", "--no-trunc", "--filter", "label=grafy.managed=python-execution"),
        ("rm", "-f", CID),
    ]


async def test_missing_docker_does_not_prevent_startup() -> None:
    await cleanup_orphaned_containers("/missing/docker")


@pytest.mark.parametrize(
    ("name", "kind"),
    [
        ("../escape", tarfile.REGTYPE),
        ("/absolute", tarfile.REGTYPE),
        ("o0_0.bin", tarfile.SYMTYPE),
        ("o0_0.bin", tarfile.LNKTYPE),
        ("o0_0.bin", tarfile.CHRTYPE),
        ("o0_0.bin", tarfile.FIFOTYPE),
        ("o0_0.bin", tarfile.GNUTYPE_SPARSE),
        ("o0_0.bin", tarfile.XHDTYPE),
    ],
)
def test_archive_rejects_unsafe_members(tmp_path: Path, name: str, kind: bytes) -> None:
    path = tmp_path / "output.tar"
    info = tarfile.TarInfo(name)
    info.type = kind
    path.write_bytes(info.tobuf() + bytes(1024))

    with pytest.raises(UserFacingNodeError, match="invalid output archive"):
        extract_archive(path, tmp_path / "out", 1024)

    assert not list((tmp_path / "out").iterdir())


def test_archive_rejects_oversized_member_before_writing(tmp_path: Path) -> None:
    path = tmp_path / "output.tar"
    info = tarfile.TarInfo("o0_0.bin")
    info.size = 10**8
    path.write_bytes(info.tobuf() + bytes(1024))

    with pytest.raises(UserFacingNodeError, match="invalid output archive"):
        extract_archive(path, tmp_path / "out", 100)

    assert not list((tmp_path / "out").iterdir())


@pytest.mark.parametrize("label", ["", "other", "python-execution"])
async def test_create_collision_requires_managed_label(
    docker: Docker, tmp_path: Path, label: str
) -> None:
    docker.fail_create = True
    docker.label = label
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)

    with pytest.raises(UserFacingNodeError):
        await SERVICE.execute(request, context=CONTEXT)

    name = docker.calls[0][2]
    assert docker.calls[1] == (
        "inspect",
        "--format",
        '{{index .Config.Labels "grafy.managed"}}',
        name,
    )
    assert docker.calls[2:] == (
        [("rm", "-f", name)] if label == "python-execution" else []
    )


@pytest.mark.parametrize("cancel", [True, False])
async def test_failed_cleanup_is_logged_and_retried(
    docker: Docker, tmp_path: Path, cancel: bool, caplog: pytest.LogCaptureFixture
) -> None:
    docker.pending = cancel
    docker.fail_remove = True
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)
    task = asyncio.create_task(SERVICE.execute(request, context=CONTEXT))
    await docker.started.wait()

    if cancel:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        with pytest.raises(UserFacingNodeError, match="remove"):
            await task

    assert CID in caplog.text
    assert docker.calls[-1] == ("rm", "-f", CID)

    docker.fail_remove = docker.pending = False
    docker.calls.clear()
    if cancel:
        await docker_runner.retry_pending_removals("docker")
    else:
        second = tmp_path / "second"
        second.mkdir()
        await SERVICE.execute(replace(request, workdir=second), context=CONTEXT)

    assert docker.calls[0] == ("rm", "-f", CID)
    docker.calls.clear()
    await docker_runner.retry_pending_removals("docker")
    assert docker.calls == []


async def test_cancellation_signals_and_joins_archive_worker(
    docker: Docker, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    loop = asyncio.get_running_loop()
    extracting = asyncio.Event()
    exited = Event()
    original = extract_archive

    def blocked_extract(
        path: Path, directory: Path, limit: int, cancel_event: Event
    ) -> dict[str, Path]:
        loop.call_soon_threadsafe(extracting.set)
        cancel_event.wait()
        try:
            return original(path, directory, limit, cancel_event)
        finally:
            exited.set()

    monkeypatch.setattr(docker_runner, "extract_archive", blocked_extract)
    request = PythonExecutionRequest("pass", "", (), (), tmp_path)
    task = asyncio.create_task(SERVICE.execute(request, context=CONTEXT))
    await extracting.wait()

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert exited.is_set()
    assert not list((tmp_path / "outputs").iterdir())


async def test_missing_container_is_evicted_on_retry(docker: Docker) -> None:
    docker.fail_remove = True
    await cleanup_orphaned_containers("docker")
    docker.calls.clear()
    docker.missing = True

    await docker_runner.retry_pending_removals("docker")
    await docker_runner.retry_pending_removals("docker")

    assert docker.calls == [("rm", "-f", CID)]


async def test_permanent_cleanup_failure_is_evicted_at_attempt_limit(
    docker: Docker, caplog: pytest.LogCaptureFixture
) -> None:
    docker.fail_remove = True
    await cleanup_orphaned_containers("docker")

    for _ in range(docker_runner.MAX_REAP_ATTEMPTS + 1):
        await docker_runner.retry_pending_removals("docker")

    assert docker.calls.count(("rm", "-f", CID)) == docker_runner.MAX_REAP_ATTEMPTS
    errors = [record for record in caplog.records if record.levelname == "ERROR"]
    assert len(errors) == 1
    assert errors[0].__dict__["container"] == CID
    assert errors[0].__dict__["attempts"] == docker_runner.MAX_REAP_ATTEMPTS


async def test_mounts_translate_all_inputs_to_the_daemon_host(
    docker: Docker, tmp_path: Path
) -> None:
    root = tmp_path / "run"
    data = root / "input" / "data" / "0"
    data.parent.mkdir(parents=True)
    data.write_bytes(b"n\n1\n")
    port = PythonInputSpec("source", CSV_FILE.key, PortShape.ONE, staged_paths=(data,))
    request = PythonExecutionRequest("pass", "", (port,), (), root)
    service = replace(
        SERVICE, staging_dir=tmp_path, staging_host_dir=Path("/srv/staging")
    )

    await service.execute(request, context=CONTEXT)

    create = docker.calls[0]
    assert [arg for arg in create if arg.startswith("type=bind")] == [
        "type=bind,src=/srv/staging/run/input/data/0,dst=/input/data/0_0,readonly",
        "type=bind,src=/srv/staging/run/input/manifest.json,dst=/input/manifest.json,readonly",
        "type=bind,src=/srv/staging/run/input/user_code.py,dst=/input/user_code.py,readonly",
    ]


@pytest.mark.parametrize("escape", ["run", "file", "symlink"])
@pytest.mark.parametrize("host_dir", [Path("/srv/staging"), None])
async def test_translated_mounts_reject_paths_outside_staging(
    docker: Docker, tmp_path: Path, escape: str, host_dir: Path | None
) -> None:
    staging = tmp_path / "staging"
    staging.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    root = outside if escape == "run" else staging / "run"
    root.mkdir(exist_ok=True)
    path = outside / "source"
    path.write_text("data")
    if escape == "symlink":
        (root / "link").symlink_to(outside, target_is_directory=True)
        path = root / "link" / "source"
    port = PythonInputSpec("source", CSV_FILE.key, PortShape.ONE, staged_paths=(path,))
    request = PythonExecutionRequest("pass", "", (port,), (), root)
    service = replace(SERVICE, staging_dir=staging, staging_host_dir=host_dir)

    with pytest.raises(UserFacingNodeError, match="outside"):
        await service.execute(request, context=CONTEXT)

    assert not docker.calls


@pytest.mark.parametrize("mask", [0o022, 0o077])
async def test_container_can_read_inputs_but_outputs_stay_private(
    docker: Docker, tmp_path: Path, mask: int
) -> None:
    root = tmp_path / "run"
    inputs = root / "input"
    data = inputs / "data"
    source = data / "0"
    port = PythonInputSpec(
        "source", CSV_FILE.key, PortShape.ONE, staged_paths=(source,)
    )
    request = PythonExecutionRequest("pass", "", (port,), (), root)
    previous = os.umask(mask)
    try:
        root.mkdir(mode=0o700)
        data.mkdir(parents=True)
        source.write_text("data")

        await SERVICE.execute(request, context=CONTEXT)
    finally:
        os.umask(previous)

    for directory in (root, inputs, data):
        assert stat.S_IMODE(directory.stat().st_mode) == 0o700
    for path in (source, inputs / "user_code.py", inputs / "manifest.json"):
        assert stat.S_IMODE(path.stat().st_mode) == 0o644
    assert stat.S_IMODE((root / "output.tar").stat().st_mode) == 0o600
    assert stat.S_IMODE((root / "outputs").stat().st_mode) == 0o700
