"""Crosscheck two synthetic archival catalogs and a DigitArq index in Docker."""

import asyncio
import csv
import os
import shutil
import subprocess
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from io import StringIO
from pathlib import Path
from uuid import UUID

import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.auth.contracts import IssuedSession
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.domain.identity import WorkspaceRole
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import (
    AppConfig,
    CodeExecutionConfig,
    CodeExecutionEnvironmentConfig,
    StorageConfig,
)
from grafy_testkit.api.app import auth_service, create_db_url, db, sdk_with_overrides
from grafy_testkit.api.mcp import call_mcp_tool
from grafy_testkit.api.runs import Room
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_workbench.code.docker_runner import deployment_label
from pydantic import SecretStr

IMAGE = os.environ.get("GRAFY_TEST_PYTHON_IMAGE", "grafy-python-data-science:local")
ORIGIN = "http://testserver"
COMPARE = "compare_catalogs"
FUZZY = "fuzzy_match_descriptions"
REPORT = "build_crosscheck_reports"
LOG_LIMIT = 64
TEMPLATE = "<h1>{heading}</h1><p>{verified} verified, {exceptions} exceptions</p>"

CATALOGS = {
    "inventory": """ref,series,description
PT/AHU/CU/015/0001/0005,Cartas,Carta de Faro
PT/AHU/CU/15/1/5,Cartas,Cópia de Faro
PT/AHU/CU/15/1/6,Códices,Índice de cartas
PT/AHU/CU/15/2/5206,Ofícios,Primeiro
PT/AHU/CU/15/2/5208,Ofícios,Intermédio
PT/AHU/CU/15/2/5210,Ofícios,Último
PT/AHU/CU/15/2/5211,Ofícios,Fora do intervalo
PT/AHU/CU/15/3/8,Navios,Registo de navios 1720
PT/AHU/CU/15/3/9,Navios,Registo de navioz 1821
PT/AHU/CU/15/4/2,Cartas,Carta de Lagos
""",
    "catalog": """ref,description
PT/AHU/CU/15/1/5,Carta de Faro
PT/AHU/CU/15/1/6,Índice de cartas
PT/AHU/CU/15/2/5206.5210,Ofícios da série
PT/AHU/CU/15/3/7,Registo de navios 1820
PT/AHU/CU/15/3/1,Lista dos passageiros
PT/AHU/CU/15/4/2,Carta de Lagos
""",
    "digitarq": """ref,id
PT/AHU/CU/15/1/5,D10
PT/AHU/CU/15/2/5206.5210,D20
PT/AHU/CU/15/3/7,D30
""",
}

COMPARE_CODE = """from pathlib import Path
from typing import Annotated
import polars as pl

def normalize(ref):
    return "/".join(str(int(p)) if p.isdigit() else p for p in ref.split("/"))

def run(inventory: Annotated[Path, "file.csv"], catalog: Annotated[Path, "file.csv"],
        digitarq: Annotated[Path, "file.csv"]) -> pl.DataFrame:
    ids = dict(pl.read_csv(digitarq).iter_rows())
    records = {}
    by_prefix = {}
    for ref, description in pl.read_csv(catalog).iter_rows():
        prefix, numbers = ref.rsplit("/", 1)
        by_prefix.setdefault(prefix, []).append((ref, description))
        ends = numbers.split(".")
        for number in range(int(ends[0]), int(ends[-1]) + 1):
            records[f"{prefix}/{number}"] = (ref, description)
    rows = []
    seen = set()
    for ref, series, description in pl.read_csv(inventory).iter_rows():
        key = normalize(ref)
        if series == "Códices" or key in seen:
            continue
        seen.add(key)
        prefix, number = key.rsplit("/", 1)
        candidates = [records[key]] if key in records else by_prefix[prefix]
        for candidate, title in candidates:
            method = "range" if "." in candidate else "exact"
            rows.append(dict(ref=key, series=series, number=number, description=description,
                             title=title, digit=ids.get(candidate, "-"),
                             method=method if key in records else "fuzzy"))
    print("compared")
    return pl.DataFrame(rows)
"""

FUZZY_CODE = """import polars as pl
from rapidfuzz import fuzz

def trigrams(text):
    text = text.casefold()
    return [text[i:i+3] for i in range(len(text) - 2)]

def run(candidates: pl.DataFrame) -> pl.DataFrame:
    best = {}
    for row in candidates.iter_rows(named=True):
        key = row["ref"]
        score = 100
        if row["method"] == "fuzzy":
            score = fuzz.ratio(trigrams(row["description"]), trigrams(row["title"]))
        if key not in best or score > best[key]["score"]:
            best[key] = dict(row, score=score)
    for row in best.values():
        if row["score"] < 85:
            row["method"] = "unmatched"
        elif row["digit"] == "-":
            row["method"] = "no DigitArq"
        row["score"] = round(row["score"])
    print("scored")
    return pl.DataFrame(list(best.values()))
"""

REPORT_CODE = """from pathlib import Path
from typing import Annotated, NamedTuple
import polars as pl

class Reports(NamedTuple):
    weryfikacja: pl.DataFrame
    wyjatki: pl.DataFrame
    serie: pl.DataFrame
    weryfikacja_csv: Annotated[Path, "file.csv"]
    wyjatki_csv: Annotated[Path, "file.csv"]
    serie_csv: Annotated[Path, "file.csv"]
    report_html: str

def run(matches: pl.DataFrame, layout: str) -> Reports:
    rejected = pl.col("method").is_in(["unmatched", "no DigitArq"])
    verified = matches.filter(~rejected).select(
        "series", "number", "description", "digit", "method", "score"
    )
    exceptions = matches.filter(rejected).select("series", "number", "method")
    series = verified.group_by("series").len().sort("series")
    files = []
    for name, table in zip(["verified", "exceptions", "series"], [verified, exceptions, series]):
        path = Path(name + ".csv")
        table.write_csv(path)
        files.append(path)
    html = layout.format(heading="Inventory", verified=verified.height, exceptions=exceptions.height)
    print("report " + "x" * 100)
    return Reports(verified, exceptions, series, *files, html)
"""

EXPECTED = {
    "weryfikacja": """series,number,description,digit,method,score
Cartas,5,Carta de Faro,D10,exact,100
Ofícios,5206,Primeiro,D20,range,100
Ofícios,5208,Intermédio,D20,range,100
Ofícios,5210,Último,D20,range,100
Navios,8,Registo de navios 1720,D30,fuzzy,85
""",
    "wyjatki": """series,number,method
Ofícios,5211,unmatched
Navios,9,unmatched
Cartas,2,no DigitArq
""",
    "serie": """series,len
Cartas,1
Navios,1
Ofícios,3
""",
}


@dataclass
class Project:
    api: TestSDK
    workspace: UUID
    other: UUID
    project_id: UUID
    owner: IssuedSession
    viewer: IssuedSession
    token: str = field(repr=False)

    @property
    def headers(self) -> dict[str, str]:
        return {"Origin": ORIGIN, "X-CSRF-Token": self.owner.csrf_value}

    def edit(self, tool: str, **arguments: object) -> None:
        self.api.raw.cookies.clear()
        try:
            result = call_mcp_tool(
                self.api,
                self.token,
                tool,
                {"project_id": str(self.project_id), **arguments},
            )
            assert not result.get("isError"), result
        finally:
            self.api.authenticate(self.owner)


@pytest.fixture
def project(tmp_path: Path) -> Iterator[Project]:
    url = create_db_url(tmp_path, "catalog.sqlite3")
    settings = Settings(
        app=AppConfig(
            workspace=tmp_path, public_origin=ORIGIN, database_url=SecretStr(url)
        ),
        storage=StorageConfig(storage_backend="local"),
        code_execution=CodeExecutionConfig(
            code_execution_enabled=True,
            code_execution_environments={
                "data-science": CodeExecutionEnvironmentConfig(
                    title="Data Science", image=IMAGE, max_log_bytes=LOG_LIMIT
                )
            },
        ),
    )

    async def seed() -> tuple[UUID, UUID, IssuedSession, IssuedSession]:
        async with db(url) as database:
            identity = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
            owner, viewer = await identity.user(), await identity.user()
            workspace = await identity.workspace(slug="catalog")
            other = await identity.workspace(slug="other")
            await identity.membership(user=owner, workspace=workspace)
            await identity.membership(user=owner, workspace=other)
            await identity.membership(
                user=viewer, workspace=workspace, role=WorkspaceRole.VIEWER
            )
            auth = auth_service(settings, database)
            return (
                workspace.id,
                other.id,
                await auth.issue_session(owner.id),
                await auth.issue_session(viewer.id),
            )

    workspace, other, owner, viewer = asyncio.run(seed())
    with sdk_with_overrides(settings=settings) as api:
        api.authenticate(owner)
        headers = {"Origin": ORIGIN, "X-CSRF-Token": owner.csrf_value}
        created = api.projects.create_project(
            workspace_id=workspace,
            body=wire.CreateProjectRequest(name="Crosscheck"),
            headers=headers,
        ).data
        issued = api.workspaces.create_personal_access_token(
            workspace_id=workspace,
            body=wire.PersonalAccessTokenCreateRequest(
                label="Wire the catalog",
                scopes=["view_project", "edit_project", "view_artifacts"],
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            ),
            headers=headers,
        ).data
        project = Project(
            api, workspace, other, created.id, owner, viewer, issued.token
        )
        project.edit(
            "add_nodes",
            nodes=[
                {"id": "docker", "operator_id": "code.docker", "operator_version": 1},
                *[
                    {
                        "id": step,
                        "operator_id": "python.execute",
                        "operator_version": 1,
                        "config": {"deterministic_cache": True},
                    }
                    for step in (COMPARE, FUZZY, REPORT)
                ],
            ],
        )
        yield project


@pytest.fixture
def image_id(tmp_path: Path) -> Iterator[str]:
    if (
        not shutil.which("docker")
        or subprocess.run(["docker", "info"], capture_output=True).returncode
    ):
        pytest.skip("Docker is unavailable")
    image = subprocess.check_output(
        ["docker", "image", "ls", "--quiet", "--no-trunc", IMAGE], text=True
    ).strip()
    if not image:
        pytest.skip(f"Build {IMAGE} from runtimes/python")
    yield image
    remaining = subprocess.check_output(
        [
            "docker",
            "ps",
            "-aq",
            "--filter",
            "label=grafy.managed=python-execution",
            "--filter",
            f"label={deployment_label(tmp_path)}",
        ],
        text=True,
    )
    assert not remaining.strip()


def _place_csv(project: Project, node: str, port: str, source: str) -> None:
    api, workspace = project.api, project.workspace
    content = source.encode()
    target = api.uploads.create_upload(
        workspace_id=workspace,
        body=wire.CreateUploadRequest(
            filename=f"{port}.csv", byte_size=len(content), content_type="text/csv"
        ),
        headers=project.headers,
    ).data
    _ = api.uploads.receive_upload_content(
        workspace_id=workspace,
        upload_id=target.upload_id,
        content=content,
        headers=project.headers,
    )
    uploaded = api.uploads.complete_upload(
        workspace_id=workspace, upload_id=target.upload_id, headers=project.headers
    ).data
    assert uploaded.artifact_type == "file.csv@1" and uploaded.artifact_id
    project.edit(
        "place_artifacts",
        target={"node": node, "port": port},
        artifacts=[
            {
                "artifact_id": str(uploaded.artifact_id),
                "artifact_type": uploaded.artifact_type,
                "content_hash": sha256(content).hexdigest(),
            }
        ],
    )


def _upload_catalogs(project: Project) -> None:
    for port, source in CATALOGS.items():
        _place_csv(project, COMPARE, port, source)


def _author_steps(project: Project) -> str:
    api, workspace, project_id = project.api, project.workspace, project.project_id
    template = api.artifacts.create_artifact(
        workspace_id=workspace,
        body=wire.CreateArtifactRequest(
            artifact_type="scalar.text", payload={"value": TEMPLATE}
        ),
        headers=project.headers,
    ).data
    added = api.catalog.add_python_input(
        workspace_id=workspace,
        project_id=project_id,
        node_id=REPORT,
        body=wire.PythonAddInputRequest(
            name_hint="layout",
            artifact_type=wire.ArtifactTypeKeyResponse(
                id="scalar.text", schema_version=1
            ),
            origin=wire.PythonAddInputOrigin(
                value=wire.ArtifactRef(
                    artifact_id=template.artifact_id,
                    artifact_type=template.artifact_type,
                    schema_version=template.schema_version,
                    content_hash=template.content_hash,
                )
            ),
        ),
        headers=project.headers,
    ).data
    assert added.origin_id and added.input_name == "layout"

    for step, code in (
        (COMPARE, COMPARE_CODE),
        (FUZZY, FUZZY_CODE),
        (REPORT, REPORT_CODE),
    ):
        preview = api.catalog.preview_python_code(
            workspace_id=workspace,
            project_id=project_id,
            node_id=step,
            body=wire.PythonPreviewRequest(code=code),
            headers=project.headers,
        ).data
        assert preview.valid, preview.diagnostics

        applied = api.catalog.apply_python_code(
            workspace_id=workspace,
            project_id=project_id,
            node_id=step,
            body=wire.PythonApplyRequest(
                code=code,
                observed_sequence=preview.sequence,
                observed_room_epoch=preview.room_epoch,
            ),
            headers=project.headers,
        ).data
        assert applied.ports == preview.ports
        project.edit(
            "connect",
            source={"node": "docker", "port": "environment"},
            target={"node": step, "port": "environment"},
        )

    for source, target, port in (
        (COMPARE, FUZZY, "candidates"),
        (FUZZY, REPORT, "matches"),
    ):
        project.edit(
            "connect",
            source={"node": source, "port": "result"},
            target={"node": target, "port": port},
        )

    renamed = api.catalog.rename_python_port(
        workspace_id=workspace,
        project_id=project_id,
        node_id=REPORT,
        body=wire.PythonRenamePortRequest(
            direction="input", old_name="layout", new_name="template"
        ),
        headers=project.headers,
    ).data
    assert renamed.rewritten_origins == [added.origin_id]
    assert "template.format(" in renamed.code
    return renamed.code


def _run(
    project: Project,
    *,
    steps: tuple[str, ...] = (COMPARE, FUZZY, REPORT),
    targets: tuple[str, ...] = (),
) -> dict[str, wire.InstanceResultResponse]:
    api, workspace, project_id = project.api, project.workspace, project.project_id
    path = f"/v1/workspaces/{workspace}/projects/{project_id}/room"
    with api.browser.websocket_connect(path, headers={"Origin": ORIGIN}) as websocket:
        room = Room(websocket)
        try:
            _ = room.expect("room.ready")
            started = api.runs.start_run(
                workspace_id=workspace,
                project_id=project_id,
                body=wire.StartRunRequest(
                    targets=[wire.RunTargetRequest(node_id=step) for step in targets]
                ),
                headers=project.headers,
            ).data
            finished = room.until("run.finished", limit=100, timeout=60)
        finally:
            room.close()
    run = api.runs.get_run(
        workspace_id=workspace, project_id=project_id, run_id=started.id
    ).data
    assert finished["run_id"] == str(run.id)
    assert finished["status"] == run.status == "succeeded", run
    results = api.runs.get_instance_results(
        workspace_id=workspace,
        project_id=project_id,
        body=wire.InstanceResultsRequest(node_ids=list(steps)),
        headers=project.headers,
    ).data
    by_step = {result.instance.key.node_id: result for result in results}
    assert by_step.keys() == set(steps)
    for result in results:
        assert result.instance.state == "fresh"
        assert result.result_fingerprint == result.instance.fingerprint
        assert result.outputs
    return by_step


def _check_outputs(
    project: Project,
    results: dict[str, wire.InstanceResultResponse],
    image_id: str,
    heading: str,
) -> UUID:
    api, workspace = project.api, project.workspace
    log_by_step = {
        COMPARE: "compared\n",
        FUZZY: "scored\n",
        REPORT: ("report " + "x" * 100)[:LOG_LIMIT],
    }
    logs: dict[UUID, str] = {}
    reports: dict[str, UUID] = {}
    for step, result in results.items():
        outputs = result.outputs
        assert outputs
        expected_types = {"result": "table.data"}
        if step == REPORT:
            expected_types = {
                **{name: "table.data" for name in EXPECTED},
                **{f"{name}_csv": "file.csv" for name in EXPECTED},
                "report_html": "scalar.text",
            }
        assert outputs.keys() == expected_types.keys()
        for name, ref in outputs.items():
            assert isinstance(ref, wire.ArtifactRef)
            assert (ref.artifact_type, ref.schema_version) == (expected_types[name], 1)
            logs[ref.artifact_id] = log_by_step[step]
            if step == REPORT:
                reports[name] = ref.artifact_id

    # Result references carry identity. The artifact records own the execution metadata.
    assert isinstance(api.browser.app, FastAPI) and api.browser.portal
    content = get_resources(api.browser.app).workbench.artifact_content
    records = api.browser.portal.call(content.get_many, workspace, list(logs))
    assert records.keys() == logs.keys()
    for artifact_id, record in records.items():
        expected_backend = (
            "inline" if artifact_id == reports["report_html"] else "local"
        )
        assert record.storage_backend == expected_backend
        metadata = record.metadata
        duration = metadata["duration_seconds"]
        assert isinstance(duration, float) and duration > 0
        assert metadata["environment_digest"] == image_id
        assert metadata["stdout"] == ""
        assert metadata["stderr"] == logs[artifact_id]

    for name, expected in EXPECTED.items():
        reader = csv.DictReader(StringIO(expected))
        rows = list(reader)
        table_id = reports[name]
        schema = api.artifacts.get_table_artifact_schema(
            workspace_id=workspace, artifact_id=table_id
        ).data
        page = api.artifacts.get_table_artifact_page(
            workspace_id=workspace, artifact_id=table_id
        ).data
        exported = api.artifacts.get_artifact_download(
            workspace_id=workspace, artifact_id=table_id, format="csv"
        ).data
        raw = api.artifacts.get_artifact_content(
            workspace_id=workspace, artifact_id=reports[f"{name}_csv"]
        ).data

        assert page.columns == schema.columns
        assert reader.fieldnames
        assert [(col.id, col.title, col.value_type) for col in page.columns] == [
            (key, key, "integer" if key in {"score", "len"} else "text")
            for key in reader.fieldnames
        ]
        assert page.total_rows == schema.total_rows == len(rows)
        assert [
            {key: cell.display for key, cell in row.items()} for row in page.rows
        ] == rows
        assert exported == expected.replace("\n", "\r\n").encode("utf-8-sig")
        assert raw == expected.encode()

    html = api.artifacts.get_artifact_download(
        workspace_id=workspace, artifact_id=reports["report_html"], format="txt"
    ).data
    assert html == f"<h1>{heading}</h1><p>5 verified, 3 exceptions</p>".encode()
    return reports["report_html"]


@pytest.mark.parametrize(
    ("frame", "reverse"),
    [("pl.DataFrame", "rows.reverse()"), ("pd.DataFrame", "rows.iloc[::-1]")],
)
def test_composite_lineage_survives_csv_dataframe_and_map(
    project: Project, image_id: str, frame: str, reverse: str
) -> None:
    project.edit(
        "add_nodes",
        nodes=[
            {"id": "register", "operator_id": "table.import", "operator_version": 1},
            {"id": "index", "operator_id": "table.import", "operator_version": 1},
            {
                "id": "links",
                "operator_id": "table.join",
                "operator_version": 1,
                "config": {
                    "how": "links_only",
                    "keys": [
                        {"left": "nr__2", "right": "number"},
                        {"left": "district", "right": "area"},
                    ],
                    "cardinality": "one_to_one",
                },
            },
            {
                "id": "points",
                "operator_id": "gis.table.to_features",
                "operator_version": 1,
                "config": {"geometry_mode": "lon_lat"},
            },
        ],
    )
    code = f"""
def run(rows: {frame}) -> {frame}:
    lineage.by_key(
        output="result", source="rows",
        on=[lineage.column_id("nr__2"), "district"], cardinality="one_to_one",
    )
    return {reverse}
"""
    project.api.catalog.apply_python_code(
        workspace_id=project.workspace,
        project_id=project.project_id,
        node_id=COMPARE,
        body=wire.PythonApplyRequest(code=code),
        headers=project.headers,
    )
    _place_csv(
        project,
        "register",
        "file",
        "nr,nr,district,longitude,latitude\n"
        "x,001,A,20,51\nx,1,A,21,52\nx,001,B,22,53\n",
    )
    _place_csv(project, "index", "file", "area,number\nA,1\nA,001\nB,001\n")
    for source, output, target, port in (
        ("docker", "environment", COMPARE, "environment"),
        ("register", "table", COMPARE, "rows"),
        (COMPARE, "result", "links", "left"),
        ("index", "table", "links", "right"),
        (COMPARE, "result", "points", "table"),
    ):
        project.edit(
            "connect",
            source={"node": source, "port": output},
            target={"node": target, "port": port},
        )

    results = _run(
        project,
        steps=("register", "index", COMPARE, "links", "points"),
        targets=("links", "points"),
    )

    refs: dict[str, UUID] = {}
    for step, result in results.items():
        assert result.outputs
        (ref,) = result.outputs.values()
        assert isinstance(ref, wire.ArtifactRef)
        refs[step] = ref.artifact_id
    schema = project.api.artifacts.get_table_artifact_schema(
        workspace_id=project.workspace, artifact_id=refs[COMPARE]
    ).data
    assert [(col.id, col.title) for col in schema.columns] == [
        ("nr__1", "nr"),
        ("nr__2", "nr"),
        ("district", "district"),
        ("longitude", "longitude"),
        ("latitude", "latitude"),
    ]

    point = wire.LineageItemLocatorModel(kind="feature", index=2)
    original = wire.LineageItemLocatorModel(kind="row", index=0)
    indexed = wire.LineageItemLocatorModel(kind="row", index=1)
    for source, selected, target, expected in (
        ("points", point, "register", original),
        ("register", original, "points", point),
        ("index", indexed, "points", point),
        ("points", point, "index", indexed),
    ):
        response = project.api.artifacts.resolve_artifact_lineage(
            workspace_id=project.workspace,
            body=wire.ResolveLineageRequest(
                source_artifact_id=refs[source],
                items=[selected],
                target_artifact_ids=[refs[target]],
                graph_artifact_ids=list(refs.values()),
            ),
            headers=project.headers,
        )

        matches = response.data.targets[str(refs[target])].matches
        assert [(match.kind, match.index) for match in matches] == [
            (expected.kind, expected.index)
        ]


def test_catalog_crosscheck_and_report_refresh(
    image_id: str, project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    from grafy_core.contracts.code_execution import (
        PythonExecutionRequest,
        PythonExecutionResult,
    )
    from grafy_core.nodes import NodeExecutionContext
    from grafy_workbench.code.docker_environment import DockerPythonExecution

    executed: list[str | None] = []
    real_execute = DockerPythonExecution.execute

    async def spy_execute(
        self: DockerPythonExecution,
        request: PythonExecutionRequest,
        *,
        context: NodeExecutionContext,
    ) -> PythonExecutionResult:
        executed.append(context.node_id)
        return await real_execute(self, request, context=context)

    monkeypatch.setattr(DockerPythonExecution, "execute", spy_execute)

    code = _author_steps(project)
    _upload_catalogs(project)

    first = _run(project)

    assert executed == [COMPARE, FUZZY, REPORT]
    original = _check_outputs(project, first, image_id, "Inventory")

    edited = project.api.catalog.apply_python_code(
        workspace_id=project.workspace,
        project_id=project.project_id,
        node_id=REPORT,
        body=wire.PythonApplyRequest(
            code=code.replace('heading="Inventory"', 'heading="Revised inventory"')
        ),
        headers=project.headers,
    ).data
    assert edited.diff == wire.PythonPortDiff()
    executed.clear()

    second = _run(project)

    assert executed == [REPORT]
    for step in (COMPARE, FUZZY):
        assert second[step].result_fingerprint == first[step].result_fingerprint
        assert second[step].outputs == first[step].outputs
        assert second[step].created_at == first[step].created_at
    assert second[REPORT].result_fingerprint != first[REPORT].result_fingerprint
    revised = _check_outputs(project, second, image_id, "Revised inventory")
    assert revised != original


@pytest.mark.parametrize(
    ("actor", "status"), [("viewer", 403), ("owner-in-other-workspace", 404)]
)
def test_python_edit_requires_access_to_the_owning_workspace(
    project: Project, actor: str, status: int
) -> None:
    api = project.api
    before = api.projects.get_project_head(
        workspace_id=project.workspace, project_id=project.project_id
    ).data
    session = project.viewer if actor == "viewer" else project.owner
    workspace = project.workspace if actor == "viewer" else project.other
    api.raw.cookies.clear()
    api.authenticate(session)
    path = f"/v1/workspaces/{workspace}/projects/{project.project_id}/nodes/{COMPARE}/python/apply"

    rejected = api.raw.post(
        path,
        json={"code": COMPARE_CODE},
        headers={"Origin": ORIGIN, "X-CSRF-Token": session.csrf_value},
    )
    after = api.projects.get_project_head(
        workspace_id=project.workspace, project_id=project.project_id
    ).data

    assert rejected.status_code == status
    if status == 403:
        assert error_body(rejected).code == "identity.capability_denied"
    assert after == before
