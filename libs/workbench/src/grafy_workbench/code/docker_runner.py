"""One disposable, offline Docker container per invocation."""

import asyncio
import json
import logging
import os
import re
import shutil
import sys
import tarfile
import time
from contextlib import suppress
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from threading import Event
from uuid import uuid4

from grafy_core.contracts.code_execution import (
    MAX_PYTHON_LINEAGE_DECLARATIONS,
    CodeExecutionEnvironmentSpec,
    PythonEnvironmentMetadata,
    PythonExecution,
    PythonExecutionRequest,
    PythonExecutionResult,
    PythonLineageDeclaration,
)
from grafy_core.contracts.table import MAX_TABLE_KEY_PAIRS
from grafy_core.nodes import NodeExecutionContext, PortShape, UserFacingNodeError
from grafy_core.workers import await_completion
from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger(__name__)
MAX_REAP_ATTEMPTS = 10
_PENDING_REAP: dict[tuple[str, str], int] = {}
_MAX_PENDING = 256
_DOCKER_ERRORS = (OSError, TimeoutError, UnicodeError, UserFacingNodeError)
_LABEL = "grafy.managed=python-execution"
_CHUNK = 64 * 1024
_IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
_MEMBER = re.compile(r"o[0-9]+_[0-9]+\.(?:png|json|bin)")
_INVALID = "Python returned an invalid output archive."
_LINEAGE_MEMBER = "lineage.json"
_MAX_LINEAGE_MEMBER_BYTES = 8 * 1024 * 1024
_RUNTIME_ERRORS = {
    "DuplicateDataFrameColumns": "DataFrame column names must be unique as text.",
    "InvalidLineageKeys": (
        'In lineage.by_key, use on="Name" or both output_on="Name" and source_on="Code". '
        f"For composite keys, use equal-length lists of 1 to {MAX_TABLE_KEY_PAIRS} columns. "
        'Each column must be a name or lineage.column_id("Code__2").'
    ),
    "InvalidLineageOptions": (
        "In lineage.by_key, strict_text must be True or False and cardinality must "
        "be one_to_one, one_to_many, many_to_one or many_to_many."
    ),
}


class _ContainerMissing(OSError):
    pass


async def _command(binary: str, *args: str) -> str:
    process = await asyncio.create_subprocess_exec(
        binary,
        *args,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        output, stderr = await asyncio.wait_for(process.communicate(), 15)
    finally:
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
            await process.wait()
    if process.returncode != 0:
        if args[0] in {"inspect", "rm"}:
            message = stderr.lower()
            if b"no such container" in message or b"no such object" in message:
                raise _ContainerMissing
        raise UserFacingNodeError(
            "Docker could not complete the Python runtime operation."
        )
    return output.decode("ascii").rstrip("\r\n")


async def resolve_image_digest(binary: str, image: str) -> str:
    try:
        digest = await _command(
            binary, "image", "inspect", "--format", "{{.Id}}", "--", image
        )
        if _IMAGE_ID.fullmatch(digest):
            return digest
    except (OSError, TimeoutError, UnicodeError, UserFacingNodeError) as exc:
        raise UserFacingNodeError(
            "The configured Docker Python image is unavailable."
        ) from exc
    raise UserFacingNodeError("Docker returned an invalid Python image ID.")


def deployment_label(workspace: Path) -> str:
    # Separate API installations can share one Docker daemon.
    return (
        "grafy.deployment="
        + sha256(str(workspace.expanduser().resolve()).encode()).hexdigest()
    )


async def _remove(binary: str, target: str, *, attempts: int = 0) -> bool:
    key = (binary, target)
    try:
        # A failed create may be a name collision. Recheck on every retry.
        if target.startswith("grafy-python-"):
            label = await _command(
                binary,
                "inspect",
                "--format",
                '{{index .Config.Labels "grafy.managed"}}',
                target,
            )
            if label != "python-execution":
                _PENDING_REAP.pop(key, None)
                return False
        await _command(binary, "rm", "-f", target)
    except _ContainerMissing:
        _PENDING_REAP.pop(key, None)
        return True
    except _DOCKER_ERRORS as error:
        attempts = _PENDING_REAP.pop(key, attempts) + 1
        if attempts >= MAX_REAP_ATTEMPTS:
            logger.error(
                "python_container_cleanup_exhausted container=%s attempts=%d error_class=%s",
                target,
                attempts,
                type(error).__name__,
                extra={"container": target, "attempts": attempts},
            )
            return False
        logger.warning(
            "python_container_cleanup_failed container=%s error_class=%s",
            target,
            type(error).__name__,
            extra={"container": target},
        )
        if len(_PENDING_REAP) >= _MAX_PENDING:
            _PENDING_REAP.pop(next(iter(_PENDING_REAP)))
        _PENDING_REAP[key] = attempts
        return False
    _PENDING_REAP.pop(key, None)
    return True


async def retry_pending_removals(binary: str, *, limit: int = 8) -> None:
    """Retry only failed cleanups, never sweep live runs during periodic maintenance."""
    pending = [key for key in _PENDING_REAP if key[0] == binary]
    for key in pending[:limit]:
        if key in _PENDING_REAP:
            attempts = _PENDING_REAP.pop(key)
            await await_completion(_remove(*key, attempts=attempts))


async def cleanup_orphaned_containers(
    docker_binary: str, workspace: Path | None = None
) -> None:
    with suppress(OSError, TimeoutError, UnicodeError, UserFacingNodeError):
        filters = ["--filter", f"label={_LABEL}"]
        if workspace is not None:
            filters.extend(["--filter", f"label={deployment_label(workspace)}"])
        output = await _command(docker_binary, "ps", "-aq", "--no-trunc", *filters)
        ids = [cid for cid in output.splitlines() if re.fullmatch("[0-9a-f]{64}", cid)]
        for cid in ids:
            await await_completion(_remove(docker_binary, cid))


def _prepare_mounts(
    request: PythonExecutionRequest,
    staging_dir: Path | None = None,
    staging_host_dir: Path | None = None,
) -> list[str]:
    root = request.workdir.resolve(strict=True)
    staging = staging_dir.resolve(strict=True) if staging_dir is not None else None
    if staging is not None and staging not in root.parents:
        raise UserFacingNodeError(
            "Python run is outside the configured staging directory."
        )
    if staging_host_dir is not None and staging is None:
        raise UserFacingNodeError(
            "Python run is outside the configured staging directory."
        )

    # Keep the run directory private (0700) so other local users on a shared
    # /tmp cannot traverse it; individual files are bind-mounted read-only by
    # inode and marked 0644 so UID 65534 inside the container can read them.
    input_dir = root / "input"
    root.chmod(0o700)
    for directory in (input_dir, input_dir / "data"):
        if directory.is_symlink():
            raise UserFacingNodeError("Python requires regular staging directories.")
        directory.mkdir(mode=0o700, exist_ok=True)
        directory.chmod(0o700)
    inputs: list[dict[str, object]] = []
    mounts: list[str] = []

    def mount(path: Path, name: str) -> None:
        if path.is_symlink() or not path.is_file():
            raise UserFacingNodeError("Python requires regular staged input files.")
        source = path.resolve(strict=True)
        if not source.is_relative_to(root):
            raise UserFacingNodeError("Python input is outside the staging directory.")
        if not re.fullmatch(r"[a-zA-Z0-9_./-]+", str(source.relative_to(root))):
            source = input_dir / f"staged-{uuid4().hex}"
            shutil.copyfile(path, source)
        source.chmod(0o644)
        if staging_host_dir is not None and staging is not None:
            source = staging_host_dir / source.relative_to(staging)
        if not re.fullmatch(r"[a-zA-Z0-9_./ -]+", str(source)):
            raise UserFacingNodeError(
                "The Python staging directory cannot be mounted safely."
            )
        mounts.extend(["--mount", f"type=bind,src={source},dst=/input/{name},readonly"])

    mounted: dict[Path, str] = {}
    for index, port in enumerate(request.inputs):
        names: list[str] = []
        for i, path in enumerate(port.staged_paths):
            if path not in mounted:
                name = f"data/{index}_{i}"
                mount(path, name)
                mounted[path] = name
            names.append(mounted[path])
        if port.present and port.shape == PortShape.ONE and len(names) != 1:
            raise UserFacingNodeError("Missing a staged Python input.")
        inputs.append(
            dict(
                name=port.name,
                artifact_type=port.artifact_type.id,
                shape=port.shape,
                annotation_hint=port.annotation_hint,
                present=port.present,
                has_default=port.has_default,
                paths=names,
            )
        )
    manifest = dict(
        inputs=inputs,
        return_mode=request.return_mode,
        outputs=[
            dict(
                name=p.name,
                artifact_type=p.artifact_type.id,
                shape=p.shape,
                required=p.required,
            )
            for p in request.outputs
        ],
    )
    for name, content in (
        ("manifest.json", json.dumps(manifest)),
        ("user_code.py", request.code),
    ):
        path = input_dir / name
        with path.open("x", encoding="utf-8") as stream:
            stream.write(content)
        mount(path, name)
    return mounts


async def _logs(stream: asyncio.StreamReader, limit: int) -> str:
    data = bytearray()
    while chunk := await stream.read(_CHUNK):
        data.extend(chunk[: limit - len(data)])
    return data.decode("utf-8", errors="ignore").replace("\x00", "")


async def _archive(stream: asyncio.StreamReader, path: Path, limit: int) -> None:
    with open(
        path, "xb", opener=lambda name, flags: os.open(name, flags, 0o600)
    ) as target:
        while chunk := await stream.read(min(_CHUNK, limit + 1)):
            limit -= len(chunk)
            if limit < 0:
                raise UserFacingNodeError("Python exceeded the output byte limit.")
            await await_completion(asyncio.to_thread(target.write, chunk))


async def _attach(
    binary: str, cid: str, path: Path, spec: CodeExecutionEnvironmentSpec
) -> tuple[int, str]:
    process = await asyncio.create_subprocess_exec(
        binary,
        "start",
        "-a",
        cid,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    assert process.stdout and process.stderr
    try:
        try:
            async with asyncio.TaskGroup() as group:
                group.create_task(_archive(process.stdout, path, spec.max_output_bytes))
                logs = group.create_task(_logs(process.stderr, spec.max_log_bytes))
        except ExceptionGroup as exc:
            raise exc.exceptions[0] from exc
        return await process.wait(), logs.result()
    finally:
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
            # Drain only the CLI's remaining pipe buffers after terminating it.
            await process.communicate()


def extract_archive(
    path: Path, directory: Path, limit: int, cancel_event: Event | None = None
) -> dict[str, Path]:
    """Accept only flat USTAR records. Never interpret links, PAX, sparse or GNU headers."""
    cancel = cancel_event or Event()
    directory.mkdir(mode=0o700)
    files: dict[str, Path] = {}
    with path.open("rb") as stream:
        while True:
            if cancel.is_set():
                raise InterruptedError
            header = stream.read(512)
            if header == bytes(512):
                if stream.read(512) != bytes(512):
                    raise UserFacingNodeError(_INVALID)
                while padding := stream.read(_CHUNK):
                    if cancel.is_set():
                        raise InterruptedError
                    if padding.strip(b"\0"):
                        raise UserFacingNodeError(_INVALID)
                break
            try:
                info = tarfile.TarInfo.frombuf(header, "ascii", "strict")
            except (tarfile.HeaderError, ValueError, UnicodeError):
                raise UserFacingNodeError(_INVALID) from None
            name = info.name
            if (
                info.type not in (tarfile.REGTYPE, tarfile.AREGTYPE)
                or info.linkname
                or name in files
                or len(files) > 10_000
                or not 0 <= info.size <= limit
                or (name == "result.json" and info.size > 1024 * 1024)
                or (name == _LINEAGE_MEMBER and info.size > _MAX_LINEAGE_MEMBER_BYTES)
                or (
                    name not in {"result.json", _LINEAGE_MEMBER}
                    and not _MEMBER.fullmatch(name)
                )
            ):
                raise UserFacingNodeError(_INVALID)
            limit -= info.size
            files[name] = directory / name
            with files[name].open("xb") as target:
                remaining = info.size
                while remaining:
                    if cancel.is_set():
                        raise InterruptedError
                    data = stream.read(min(_CHUNK, remaining))
                    if not data:
                        raise UserFacingNodeError(_INVALID)
                    target.write(data)
                    remaining -= len(data)
            stream.seek(-info.size % 512, 1)
    return files


class _Result(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    status: str
    outputs: dict[str, list[str]] = Field(default_factory=dict)
    lineage: str | None = None
    peak_memory_bytes: int | None = Field(default=None, ge=0, le=2**63 - 1)
    error_type: str = ""
    message: str = ""
    traceback: str = ""


class _LineageResult(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    declarations: list[PythonLineageDeclaration] = Field(
        max_length=MAX_PYTHON_LINEAGE_DECLARATIONS
    )


def _read_result(
    request: PythonExecutionRequest,
    path: Path,
    limit: int,
    code: int,
    cancel_event: Event,
) -> tuple[
    dict[str, tuple[Path, ...]], int | None, tuple[PythonLineageDeclaration, ...]
]:
    if code and not path.stat().st_size:
        raise UserFacingNodeError(
            "Python stopped before returning a result. Check the memory and process limits."
        )
    files = extract_archive(path, request.workdir / "outputs", limit, cancel_event)
    result = _Result.model_validate_json(files.pop("result.json").read_bytes())
    if result.lineage is None:
        lineage: tuple[PythonLineageDeclaration, ...] = ()
    else:
        if result.lineage != _LINEAGE_MEMBER:
            raise UserFacingNodeError(_INVALID)
        lineage_path = files.pop(result.lineage, None)
        if lineage_path is None:
            raise UserFacingNodeError(_INVALID)
        parsed = _LineageResult.model_validate_json(lineage_path.read_bytes())
        lineage = tuple(parsed.declarations)
    if result.status == "error":
        # Neither an arbitrary exception message nor its traceback is safe to publish.
        if message := _RUNTIME_ERRORS.get(result.error_type):
            raise UserFacingNodeError(message)
        kind = (
            result.error_type
            if result.error_type
            in {
                "ValueError",
                "TypeError",
                "NameError",
                "KeyError",
                "IndexError",
                "AssertionError",
                "ZeroDivisionError",
                "MemoryError",
                "ModuleNotFoundError",
                "ImportError",
                "SyntaxError",
                "PermissionError",
                "FileNotFoundError",
                "AttributeError",
                "RuntimeError",
                "OSError",
            }
            else "exception"
        )
        lines = re.findall(
            r'File "/input/user_code.py", line ([0-9]{1,6})', result.traceback
        )
        location = f" on line {lines[-1]}" if lines else ""
        raise UserFacingNodeError(
            f"Python raised {kind}{location}. Check the function and declared outputs."
        )
    if code != 0 or result.status != "ok":
        raise UserFacingNodeError(_INVALID)
    paths: dict[str, tuple[Path, ...]] = {}
    for index, port in enumerate(request.outputs):
        names = result.outputs.pop(port.name, None)
        if names is None and not port.required:
            continue
        if names is None or (port.shape == PortShape.ONE and len(names) != 1):
            raise UserFacingNodeError(_INVALID)
        for i, name in enumerate(names):
            if name not in files or name.partition(".")[0] != f"o{index}_{i}":
                raise UserFacingNodeError(_INVALID)
        paths[port.name] = tuple(files.pop(name) for name in names)
    if files or result.outputs:
        raise UserFacingNodeError(_INVALID)
    return paths, result.peak_memory_bytes, lineage


@dataclass(frozen=True, slots=True)
class DockerPythonExecution(PythonExecution):
    binary: str
    environment_id: str
    spec: CodeExecutionEnvironmentSpec
    memory_mb: int
    cpus: float
    timeout_seconds: int
    image_digest: str | None = None
    deployment: str | None = None
    staging_dir: Path | None = None
    staging_host_dir: Path | None = None

    def environment_metadata(self) -> PythonEnvironmentMetadata:
        return PythonEnvironmentMetadata(
            self.environment_id,
            self.spec.title,
            self.spec.python_version,
            self.spec.packages,
            self.image_digest,
        )

    def create_args(self, name: str, digest: str, mounts: list[str]) -> list[str]:
        if not _IMAGE_ID.fullmatch(digest):
            raise UserFacingNodeError(
                "The configured Docker Python image is unavailable."
            )
        return [
            "create",
            "--name",
            name,
            "--pull=never",
            "--network=none",
            "--read-only",
            "--user=65534:65534",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            f"--pids-limit={self.spec.max_pids}",
            f"--cpus={self.cpus}",
            f"--memory={self.memory_mb}m",
            f"--memory-swap={self.memory_mb}m",
            "--log-driver=none",
            f"--tmpfs=/work:rw,noexec,nosuid,nodev,size={self.spec.tmpfs_mb}m,mode=1777",
            f"--label={_LABEL}",
            *([f"--label={self.deployment}"] if self.deployment else []),
            "-w",
            "/work",
            # Docker CLI proxy defaults can contain deployment credentials.
            *(
                f"--env={key}="
                for proxy in (
                    "HTTP_PROXY",
                    "HTTPS_PROXY",
                    "FTP_PROXY",
                    "NO_PROXY",
                    "ALL_PROXY",
                )
                for key in (proxy, proxy.lower())
            ),
            *mounts,
            digest,
            "python",
            "-I",
            "/runtime/entrypoint.py",
        ]

    async def _run(
        self, request: PythonExecutionRequest, digest: str
    ) -> tuple[int, str]:
        mounts = await await_completion(
            asyncio.to_thread(
                _prepare_mounts, request, self.staging_dir, self.staging_host_dir
            )
        )
        name = f"grafy-python-{uuid4().hex}"
        args = self.create_args(name, digest, mounts)
        target = name
        try:
            # Wait out a create already submitted to the daemon before removing by
            # name. Otherwise a late create can race a successful cancellation.
            cid = await await_completion(_command(self.binary, *args))
            if not re.fullmatch("[0-9a-f]{64}", cid):
                raise UserFacingNodeError("Docker did not create a Python container.")
            target = cid
            return await _attach(
                self.binary, cid, request.workdir / "output.tar", self.spec
            )
        finally:
            original_error = sys.exception()
            removed = await await_completion(_remove(self.binary, target))
            if not removed and original_error is None:
                raise UserFacingNodeError(
                    "Docker could not remove the Python container."
                )

    async def execute(
        self, request: PythonExecutionRequest, *, context: NodeExecutionContext
    ) -> PythonExecutionResult:
        await retry_pending_removals(self.binary, limit=1)
        start = time.monotonic()
        digest = self.image_digest or await resolve_image_digest(
            self.binary, self.spec.image
        )
        timeout = min(
            self.timeout_seconds, request.timeout_seconds or self.timeout_seconds
        )
        try:
            code, logs = await asyncio.wait_for(self._run(request, digest), timeout)
            cancel = Event()
            files, peak, lineage = await await_completion(
                asyncio.to_thread(
                    _read_result,
                    request,
                    request.workdir / "output.tar",
                    self.spec.max_output_bytes,
                    code,
                    cancel,
                ),
                cancel_event=cancel,
            )
        except TimeoutError as exc:
            raise UserFacingNodeError(
                f"Python timed out after {timeout} seconds."
            ) from exc
        except UserFacingNodeError:
            raise
        except (OSError, ValueError, KeyError, tarfile.TarError, OverflowError):
            raise UserFacingNodeError(
                "Could not run Python or read its output. Check the Docker runtime and declared outputs."
            ) from None
        return PythonExecutionResult(
            {},
            "",
            logs,
            time.monotonic() - start,
            peak,
            digest,
            files,
            lineage,
        )
