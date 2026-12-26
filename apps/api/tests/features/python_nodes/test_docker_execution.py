"""Real upload, service binding, scheduler, persistence, and deterministic reuse."""

import shutil
import subprocess
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from grafy_api.bootstrap.workbench import (
    build_workbench_components,
    code_execution_policy,
)
from grafy_api.features.runs.facts import ApplicationFactsFactory, pin_service_revisions
from grafy_core.artifacts import ArtifactRef
from grafy_core.code.python_ast import analyze_python_source
from grafy_core.contracts.files import CSV_FILE
from grafy_core.kernel.expansion import expand_canvas
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.kernel.scheduler import build_scheduler
from grafy_core.ports.node_secrets import UnavailableNodeSecretResolver
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.table_storage import load_table_artifact
from grafy_shared.config import CodeExecutionConfig
from grafy_storage import LocalFileObjectStore
from grafy_testkit.fakes.transactions import GuardedStorage
from grafy_testkit.kernel.builders import make_edge, make_node, make_origin
from grafy_workbench.code.docker_runner import resolve_image_digest
from grafy_workbench.implementation_identity import RegistryImplementationDigests

IMAGE = "grafy-python-data-science:local"
SOURCE = """
from typing import NamedTuple, Annotated
from pathlib import Path
import polars as pl
from rapidfuzz import fuzz

class Result(NamedTuple):
    matches: pl.DataFrame
    count: int
    csv: Annotated[Path, "file.csv"]

def run(data: CsvFile) -> Result:
    names = pl.read_csv(data)["name"].to_list()
    matches = pl.DataFrame({"name": names, "score": [fuzz.ratio(n, "ABC") for n in names]})
    target = Path("matches.csv")
    matches.write_csv(target)
    print("processed", matches.height)
    return Result(matches, matches.height, target)
"""


@pytest.fixture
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


@pytest.mark.usefixtures("docker_image")
async def test_python_run_persists_three_outputs_and_reuses_only_an_exact_result(
    tmp_path: Path,
) -> None:
    workspace, project = uuid4(), uuid4()
    uow = InMemoryUnitOfWork()
    storage = GuardedStorage(LocalFileObjectStore(tmp_path / "objects"))
    policy = code_execution_policy(CodeExecutionConfig(code_execution_enabled=True))
    components = build_workbench_components(
        workspace=tmp_path, unit_of_work=uow, storage=storage, code_execution=policy
    )
    registry = components.plugin_registry
    data = b"name\nABC\nXYZ\n"
    target = await components.uploads.create_upload(
        workspace_id=workspace,
        created_by_user_id=None,
        filename="names.csv",
        byte_size=len(data),
    )
    await components.uploads.receive_content(
        workspace_id=workspace, upload_id=target.upload_id, stream=BytesIO(data)
    )
    uploaded = await components.uploads.complete_upload(
        workspace_id=workspace, upload_id=target.upload_id
    )
    assert uploaded.upload.artifact_id and uploaded.artifact_type == CSV_FILE.key
    source = ArtifactRef.from_key(
        artifact_id=uploaded.upload.artifact_id,
        key=CSV_FILE.key,
        content_hash=uploaded.upload.sha256,
    )
    analysis = analyze_python_source(SOURCE)
    assert analysis.manifest
    provider = make_node("docker", operator_id="code.docker")
    consumer = make_node(
        "script",
        operator_id="python.execute",
        config={
            "deterministic_cache": True,
            "code": SOURCE,
            "code_sha256": analysis.code_sha256,
            "ports": analysis.manifest.model_dump(mode="json"),
        },
    )
    document = CanvasDocument(
        nodes=(provider, consumer),
        edges=(
            make_edge(
                "env",
                "docker",
                "script",
                from_port="environment",
                to_port="environment",
            ),
        ),
        origins=(make_origin("file", "script", to_port="data", value=source),),
    )
    factory = ApplicationFactsFactory(
        registry=registry,
        digests=RegistryImplementationDigests.from_registry(
            registry, uv_lock=Path(__file__).resolve().parents[5] / "uv.lock"
        ),
        secrets=UnavailableNodeSecretResolver(),
        code_execution=policy,
        resolve_image=resolve_image_digest,
    )
    facts = await factory.for_project(
        workspace_id=workspace, project_id=project, document=document
    )
    graph = pin_service_revisions(
        expand_canvas(
            document, project_id=str(project), ports=RegistryPortResolver(registry)
        ),
        facts,
    )
    key = InstanceKey(str(project), (), "script")
    fingerprints = compute_fingerprints(graph, facts)
    store = InMemoryResultStore()
    runner = components.runner_factory.for_project(
        workspace_id=workspace, project_id=project, store=store
    )
    scheduler = build_scheduler(store=store, runner=runner, concurrency=1)
    plan = await plan_run(
        graph=graph,
        targets=[key],
        fingerprints=fingerprints,
        store=store,
        service_operators={("code.docker", 1)},
    )

    await scheduler.submit("first", plan)
    run = await scheduler.wait("first")
    result = await store.get_result(fingerprints[key])

    assert run.status == "succeeded", run.failures
    assert result is not None
    outputs = result.outputs
    assert set(outputs) == {"matches", "count", "csv"}
    async with uow:
        rows = {
            name: await uow.artifacts.get(workspace, ref.artifact_id)
            for name, ref in outputs.items()
            if isinstance(ref, ArtifactRef)
        }
    table, count, csv = rows["matches"], rows["count"], rows["csv"]
    assert table and count and csv and csv.bucket and csv.object_key
    matches = await load_table_artifact(table, storage)
    with await storage.load(csv.bucket, csv.object_key) as stream:
        content = stream.read()
    assert matches.rows == [
        {"name": "ABC", "score": 100.0},
        {"name": "XYZ", "score": 0.0},
    ]
    assert count.inline_payload == {"value": 2}
    assert content == b"name,score\nABC,100.0\nXYZ,0.0\n"
    digest = await resolve_image_digest("docker", IMAGE)
    for artifact in (table, count, csv):
        metadata = artifact.metadata
        assert metadata["environment_digest"] == digest
        assert metadata["stderr"] == "processed 2\n"
        assert metadata["stdout"] == ""
        duration, peak = metadata["duration_seconds"], metadata["peak_memory_bytes"]
        assert isinstance(duration, float) and duration > 0
        assert peak is None or isinstance(peak, int) and peak > 0

    refreshed = replace(
        graph,
        instances={
            **graph.instances,
            key: replace(graph.instances[key], refresh_generation=1),
        },
    )
    hit = await plan_run(
        graph=refreshed,
        targets=[key],
        fingerprints=compute_fingerprints(refreshed, facts),
        store=store,
        service_operators={("code.docker", 1)},
    )

    assert not hit.computations

    changed = consumer.model_copy(
        update={
            "config": {
                **consumer.config_dict(),
                "code": SOURCE + "\n",
                "code_sha256": analyze_python_source(SOURCE + "\n").code_sha256,
            }
        }
    )
    edited = replace(
        graph,
        instances={**graph.instances, key: replace(graph.instances[key], node=changed)},
    )
    miss = await plan_run(
        graph=edited,
        targets=[key],
        fingerprints=compute_fingerprints(edited, facts),
        store=store,
        service_operators={("code.docker", 1)},
    )

    assert len(miss.computations) == 1


@pytest.mark.parametrize("deterministic", [False, True])
async def test_refresh_policy_and_image_revision_affect_consumer_fingerprint(
    deterministic: bool,
) -> None:
    from grafy_api.bootstrap.families import build_application_registry
    from grafy_testkit.kernel.builders import FakeFacts
    from grafy_core.plugins import NodeCachePolicy

    workspace, project = uuid4(), uuid4()
    provider = make_node("docker", operator_id="code.docker")
    consumer = make_node(
        "script",
        operator_id="python.execute",
        config={"deterministic_cache": deterministic},
    )
    document = CanvasDocument(
        nodes=(provider, consumer),
        edges=(
            make_edge(
                "env",
                "docker",
                "script",
                from_port="environment",
                to_port="environment",
            ),
        ),
    )
    digest = "sha256:" + "1" * 64

    async def resolve(binary: str, image: str) -> str:
        return digest

    registry = build_application_registry()
    factory = ApplicationFactsFactory(
        registry=registry,
        digests=FakeFacts(),
        secrets=UnavailableNodeSecretResolver(),
        code_execution=code_execution_policy(
            CodeExecutionConfig(code_execution_enabled=True)
        ),
        resolve_image=resolve,
    )
    graph = expand_canvas(
        document, project_id=str(project), ports=RegistryPortResolver(registry)
    )
    key = InstanceKey(str(project), (), "script")
    refreshed = replace(
        graph,
        instances={
            **graph.instances,
            key: replace(graph.instances[key], refresh_generation=1),
        },
    )
    facts = await factory.for_project(
        workspace_id=workspace, project_id=project, document=document
    )
    current = compute_fingerprints(graph, facts)[key]

    after_refresh = compute_fingerprints(refreshed, facts)[key]

    assert facts.cache_policy(consumer) == (
        NodeCachePolicy.EXACT if deterministic else NodeCachePolicy.NEVER
    )
    assert (current == after_refresh) is deterministic

    digest = "sha256:" + "2" * 64
    updated = await factory.for_project(
        workspace_id=workspace, project_id=project, document=document
    )
    after_rebuild = compute_fingerprints(graph, updated)[key]

    assert current != after_rebuild
    pinned = pin_service_revisions(graph, facts)
    assert (
        pinned.instances[InstanceKey(str(project), (), "docker")].service_revision
        == "sha256:" + "1" * 64
    )
