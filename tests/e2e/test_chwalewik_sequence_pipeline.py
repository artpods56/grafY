"""Chwalewik v0.4.0, from ordered PNGs to reviewable records in one Run.

The schema and prompts are frozen below. The page fixtures retain the Leszno
continuation, renumbered for the reduced record set, and move the Lulińce
example into the third slot. Only the multimodal service is scripted.
"""

import json
from io import BytesIO
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import ClassVar, final, override
from uuid import UUID

import pytest
from fastapi import FastAPI
from PIL import Image

from grafy_api.bootstrap.families import APPLICATION_FAMILIES
from grafy_api.bootstrap.workbench import build_workbench_components
from grafy_api.features.artifacts.dependencies import artifact_lineage_service
from grafy_api.features.artifacts.lineage.service import ArtifactLineageService
from grafy_api.features.artifacts.router import router as artifacts_router
from grafy_api.features.runs.facts import ApplicationFactsFactory
from grafy_api.features.runs.service import RunService
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_client import GrafyClient, wire
from grafy_core.application.identity import IdentityService
from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    JsonObject,
    NoConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.artifacts.conversions import PNG_FILE_TO_RASTER
from grafy_core.artifacts.documents import FILE_ARTIFACTS, PngFile, RasterImage
from grafy_core.artifacts.lineage import load_record_lineage
from grafy_core.contracts.files import PNG_FILE
from grafy_core.providers.cache import ProviderCache, InMemoryCacheStore
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.contracts.extract import (
    ExtractionRequest,
    ExtractionResult,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.contracts.schema import JsonData
from grafy_core.contracts.services import ServiceCacheIdentity
from grafy_core.contracts.table import Table, TableValueType
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import (
    GraphConversion,
    GraphDocument,
    GraphOrigin,
)
from grafy_core.domain.runs import Run, RunStatus, RunTarget
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import (
    GraphDefinition,
    ProjectDocument,
)
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import Plugin
from grafy_core.ports.node_secrets import UnavailableNodeSecretResolver
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.app import create_db_url, db, seed_shared_workspace
from grafy_testkit.api.pixel_tiler import png_bytes
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    USER_ID,
    WORKSPACE_ID,
    FakeProjectDocumentSource,
    FakeResultStoreFactory,
    FakeRunEvents,
    FakeUnitOfWorkFactory,
)
from grafy_testkit.api.sdk import asgi_client
from grafy_testkit.identity import ActorSwitcher
from grafy_testkit.kernel.builders import FakeFacts, make_edge, make_node
from grafy_workbench.catalog import build_builtin_registry


ARCHIVE = "Archiwum Jednoty Czeskiej reformowanej"
ARCHIVE_ID = "t1:page-01.png#1"
GROUP_ID = "t1:page-03.png#1"
OCR = (
    "LESZNO. Archiwum Jednoty",
    "osiedzieli A. 1682», ma rmps Jonstona",
    "LULIŃCE. Jakubowski Edward",
)
RAW_NAME = "Bibl. i Arch. T-wa im. ks. Jana"
FRAGMENTS = (
    "LESZNO. Archiwum Jednoty Czeskiej reformowanej. «Recepta na to abyśmy się długo w ojczystej ziemi",
    "osiedzieli A. 1682», ma rmps Jonstona i liczne litewskie dissidentica.",
)
HOLDINGS = (
    {"label": None, "items": ["rmps broszury politycznej"]},
    {"label": None, "items": ["rmps Jonstona", "liczne litewskie dissidentica"]},
)
PRIVATE_CONTENTS = [
    {"label": "Archiwum rodzinne", "items": ["139 fascykułów"]},
    {"label": "Bibljoteka", "items": ["Biblję Radziwiłłowską"]},
    {"label": None, "items": ["exlibris"]},
]
SHARED = {
    "history": ["Przewieziono do Winnicy."],
    "losses": ["Część zbiorów uległa zniszczeniu w końcu 1917 r."],
    "bibliography": ["Zbiory polskie, t. I, s. 366."],
}


def _context(page: int, *, updated: bool = False) -> JsonObject:
    return {
        "active_place_name": "LULIŃCE" if page == 3 else "LESZNO",
        "active_territorial_description": None,
        "active_section": None,
        "active_owner_name": None,
        "open_record_id": ARCHIVE_ID if page == 1 else None,
        "open_record_name": ARCHIVE if page == 1 else None,
        "open_record_category": "archive" if page == 1 else None,
        "open_record_owner_name": None,
        "summary": "LESZNO po korekcie." if updated else OCR[page - 1],
        "last_printed_page": 337 + page,
        "note": None,
    }


def _page(page: int, *, wrong_id: bool, updated: bool) -> JsonObject:
    place = "LULIŃCE" if page == 3 else "LESZNO"
    printed = 337 + page
    base: JsonObject = {
        "place_name": place,
        "territorial_description": None,
        "owner_name": None,
        "section": None,
        "source_page": str(printed),
        "source_kind": "printed",
        "description": [],
        "history": [],
        "losses": [],
        "bibliography": [],
        "handwritten_notes": [],
        "note": None,
    }
    records: list[JsonObject] = []
    if page <= 2:
        records.append(
            {
                **base,
                "record_id": "t1:page-02.png#9" if wrong_id else ARCHIVE_ID,
                "name": ARCHIVE,
                "category": "archive",
                "source_text": FRAGMENTS[page - 1],
                "contents": [HOLDINGS[page - 1]],
            }
        )
    if page == 2:
        records.append(
            {
                **base,
                "record_id": "t1:page-02.png#1",
                "name": RAW_NAME,
                "category": "library",
                "source_text": RAW_NAME + (" w Lesznie" if updated else ""),
                "contents": [],
            }
        )
    if page == 3:
        records.append(
            {
                **base,
                **SHARED,
                "record_id": GROUP_ID,
                "name": "Jakubowski Edward",
                "category": "private_collection",
                "contents": PRIVATE_CONTENTS,
                "source_text": "Jakubowski Edward. Archiwum rodzinne. Bibljoteka po Starorypińskich. Posiadała własny exlibris.",
            }
        )
    return {
        "page": {
            "image_filename": f"page-{page:02}.png",
            "volume_number": 1,
            "printed_pages": [printed],
            "place_name": place,
            "territorial_description": None,
            "source_page_range": str(printed),
        },
        "records": records,
        "context": _context(page, updated=updated),
    }


class PageExtractor(StructuredExtractor):
    features: ClassVar[frozenset[StructuredExtractorFeature]] = frozenset(
        {
            StructuredExtractorFeature.TEXT,
            StructuredExtractorFeature.IMAGE,
            StructuredExtractorFeature.MULTIMODAL,
        }
    )

    def __init__(self) -> None:
        self.calls: list[ExtractionRequest] = []

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity(deployment="fixture", revision="0.4.0")

    def max_concurrency(self) -> int:
        return 1

    async def extract(self, request: ExtractionRequest) -> ExtractionResult:
        self.calls.append(request)
        image = request.document
        assert isinstance(image, RasterImage)
        content = await image.read(max_bytes=4096)
        # Each fixture PNG has a distinct shade. The replacement keeps its filename.
        with Image.open(BytesIO(content)) as scan:
            assert scan.format == "PNG"
            shade = scan.getpixel((0, 0))
        assert isinstance(shade, int)
        updated = shade == 4
        page = 2 if updated else shade
        assert image.filename == f"page-{page:02}.png"
        wrong_id = shade == 2 and "<RETRY_ERROR>" not in (request.text or "")
        return ExtractionResult(
            data=_page(page, wrong_id=wrong_id, updated=updated), model="fixture"
        )


class ProviderInput(NodeInput):
    pass


class ProviderOutput(NodeOutput):
    extractor: PageExtractor


def _provider(extractor: PageExtractor) -> Plugin:
    plugin = Plugin(slug="test.chwalewik", title="Chwalewik fixture")
    plugin.register_service_contract_dependency(StructuredExtractor)

    @final
    class Provider(Node[NoConfig, ProviderInput, ProviderOutput]):
        """Provide the scripted multimodal service to the real extraction node."""

        @override
        async def run(
            self,
            context: NodeExecutionContext,
            config: NoConfig,
            inputs: ProviderInput,
            /,
        ) -> ProviderOutput:
            return ProviderOutput(extractor=extractor)

    _ = plugin.node(
        operator_id="test.page_extractor", version=1, title="Page extractor"
    )(Provider)
    return plugin


def _project(images: list[ArtifactRef], texts: list[ArtifactRef]) -> ProjectDocument:
    nodes = (
        make_node(
            "schema", operator_id="schema.import", config={"schema_text": SCHEMA}
        ),
        make_node("provider", operator_id="test.page_extractor"),
        make_node(
            "extract",
            operator_id="extract.sequence",
            config={
                "instructions": SYSTEM,
                "page_prompt_template": USER_TEMPLATE,
                "volume_number": 1,
                "explode_field": "records",
                "repeat_fields": ["page"],
                "check_continuity": True,
                "match_fields": [
                    {"context_field": "open_record_name", "record_field": "name"},
                    {
                        "context_field": "open_record_category",
                        "record_field": "category",
                    },
                    {
                        "context_field": "open_record_owner_name",
                        "record_field": "owner_name",
                    },
                ],
                "new_id_prefix_template": r"^t{volume}:{filename}#(\d+)$",
            },
        ),
        make_node(
            "merge",
            operator_id="table.merge_by_key",
            config={
                "key_column": "record_id",
                "consistency_columns": ["name", "category", "owner_name"],
                "column_strategies": [
                    {"column": "source_page", "strategy": "page_range"},
                    {"column": "source_text", "strategy": "join_text"},
                    {"column": "contents", "strategy": "concat_list"},
                ],
            },
        ),
        make_node(
            "expand",
            operator_id="table.expand_abbreviations",
            config={
                "columns": ["name"],
                "inline_rules": [
                    {"abbreviation": "T-wa", "expansion": "Towarzystwa"},
                    {"abbreviation": "Bibl.", "expansion": "Biblioteka"},
                    {"abbreviation": "Arch.", "expansion": "Archiwum"},
                    {"abbreviation": "ks.", "ambiguous": True},
                ],
            },
        ),
        make_node(
            "split",
            operator_id="table.split_records",
            config={
                "rules": [
                    {"subcategory": "archive", "pattern": "^Archiwum"},
                    {"subcategory": "library", "pattern": "^Bibljoteka"},
                ]
            },
        ),
        make_node(
            "review",
            operator_id="table.apply_decisions",
            config={"key_column": "record_id"},
        ),
    )
    edges = (
        make_edge(
            "format",
            "schema",
            "extract",
            from_port="json_schema",
            to_port="json_schema",
        ),
        make_edge(
            "engine", "provider", "extract", from_port="extractor", to_port="extractor"
        ),
        make_edge("fragments", "extract", "merge", from_port="table", to_port="table"),
        make_edge("records", "merge", "expand", from_port="table", to_port="table"),
        make_edge("names", "expand", "split", from_port="table", to_port="table"),
        make_edge("items", "split", "review", from_port="table", to_port="items"),
    )
    origins = (
        GraphOrigin(
            id="scans",
            to_node="extract",
            to_port="documents",
            value=ArtifactRefSequence.from_key(key=PNG_FILE.key, item_refs=images),
            conversion_path=(
                GraphConversion(
                    id=PNG_FILE_TO_RASTER.id, version=PNG_FILE_TO_RASTER.version
                ),
            ),
        ),
        GraphOrigin(
            id="ocr",
            to_node="extract",
            to_port="page_texts",
            value=ArtifactRefSequence.from_key(key=TEXT_VALUE.key, item_refs=texts),
        ),
    )
    main = GraphDefinition(
        id="main",
        name="Main",
        document=GraphDocument(nodes=nodes, edges=edges, origins=origins),
    )
    return ProjectDocument(graphs=(main,))


def _png(shade: int) -> bytes:
    return png_bytes(Image.new("L", (8, 8), color=shade))


@dataclass
class Pipeline:
    service: RunService
    documents: FakeProjectDocumentSource
    events: FakeRunEvents
    values: ArtifactValues
    extractor: PageExtractor
    lineage: ArtifactLineageService

    async def run(self, document: ProjectDocument) -> Run:
        self.documents.edit(document)
        started = await self.service.start(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            graph_id="main",
            targets=[RunTarget("review")],
            started_by_user_id=USER_ID,
        )
        event = await self.events.until("run_finished", run_id=started.id)
        assert event.run is not None
        return event.run

    async def output(self, node: str, port: str) -> ArtifactOutputValue:
        snapshot, result = await self.service.instance_result(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            key=InstanceKey(str(PROJECT_ID), "main", (), node),
        )
        assert result is not None, snapshot.error
        return result.outputs[port]

    async def table(self, node: str, port: str = "table") -> Table:
        ref = await self.output(node, port)
        assert isinstance(ref, ArtifactRef)
        table = await self.values.resolve(ref, WORKSPACE_ID)
        assert isinstance(table, Table)
        return table


@pytest.fixture
async def pipeline(tmp_path: Path) -> AsyncIterator[Pipeline]:
    extractor = PageExtractor()
    registry = build_builtin_registry((*APPLICATION_FAMILIES, _provider(extractor)))
    storage = LocalFileObjectStore(tmp_path / "objects")
    uow = InMemoryUnitOfWork()
    components = build_workbench_components(
        plugin_registry=registry,
        workspace=tmp_path,
        unit_of_work=uow,
        storage=storage,
        bucket="pages",
        provider_cache=ProviderCache(InMemoryCacheStore()),
    )
    values = ArtifactValues(
        (*FILE_ARTIFACTS, *registry.artifacts),
        uow=uow,
        storage=storage,
        bucket="pages",
        storage_backend="local",
    )
    documents = FakeProjectDocumentSource()
    events = FakeRunEvents()
    service = RunService(
        documents=documents,
        events=events,
        concurrency=1,
        registry=registry,
        service_operators=registry.service_operators,
        uow_factory=FakeUnitOfWorkFactory(),
        result_store_factory=FakeResultStoreFactory(),
        facts=ApplicationFactsFactory(
            registry=registry,
            digests=FakeFacts(),
            secrets=UnavailableNodeSecretResolver(),
        ),
        runners=components.runner_factory,
    )
    try:
        yield Pipeline(
            service, documents, events, values, extractor, components.artifact_lineage
        )
    finally:
        await service.close()


def _prompt(page: int, *, updated: bool = False, retry: str | None = None) -> str:
    """Expected Jinja whitespace, including the indentation around skipped blocks."""
    header, _, _ = USER_TEMPLATE.partition("{% if PREVIOUS_PAGE__CONTEXT %}")
    header = header.replace(
        "{{ CURRENT_PAGE__FILENAME }}", f"page-{page:02}.png"
    ).replace("{{ VOLUME_NUMBER }}", "1")
    previous = "<PREVIOUS_PAGE_CONTEXT>null</PREVIOUS_PAGE_CONTEXT>"
    if page > 1:
        context = json.dumps(
            _context(page - 1, updated=updated), ensure_ascii=False, indent=2
        )
        previous = (
            f"<PREVIOUS_PAGE_CONTEXT>\n        {context}\n    </PREVIOUS_PAGE_CONTEXT>"
        )
    following = ""
    if page < 3:
        following = (
            "\n    <NEXT_PAGE_TEXT>\n"
            "        Unverified OCR from the next image. Use only to identify continuation; do not copy it into current-image fields:\n"
            f"        {OCR[page]}\n    </NEXT_PAGE_TEXT>\n    "
        )
    correction = f"\n\n<RETRY_ERROR>{retry}</RETRY_ERROR>" if retry else ""
    checklist = USER_TEMPLATE.split("<CHECKLIST>")[1].removesuffix("\n")
    return (
        f"{header}\n    {previous}\n    \n\n    "
        "\n    <MODEL_HINTS>null</MODEL_HINTS>\n    \n\n    "
        "\n    <CURRENT_PAGE_TEXT>\n        Unverified OCR from the current image:\n"
        f"        {OCR[page - 1]}\n    </CURRENT_PAGE_TEXT>\n    \n\n    "
        f"{following}\n\n    <CHECKLIST>{checklist}{correction}"
    )


async def _seed_inputs(
    pipeline: Pipeline,
) -> tuple[ArtifactWriteContext, list[ArtifactRef], list[ArtifactRef]]:
    seed = ArtifactWriteContext(
        NodeExecutionContext(
            workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, node_id="seed"
        ),
        MaterializationProvenance(refs_by_input={}),
    )
    images = [
        await pipeline.values.write(
            PNG_FILE.key,
            PngFile.from_content(
                _png(page),
                content_type="image/png",
                filename=f"page-{page:02}.png",
            ),
            seed,
        )
        for page in (1, 2, 3)
    ]
    texts = [await pipeline.values.write(TEXT_VALUE.key, text, seed) for text in OCR]
    return seed, images, texts


async def test_chwalewik_sequence_retry_assembly_and_partial_rerun(
    pipeline: Pipeline,
) -> None:
    seed, images, texts = await _seed_inputs(pipeline)
    document = _project(images, texts)

    run = await pipeline.run(document)

    assert run.status is RunStatus.SUCCEEDED, run.error
    calls = pipeline.extractor.calls
    assert len(calls) == 4
    for request in calls:
        assert request.instructions == SYSTEM
        assert request.schema_name == "ChwalewikPage"
        assert json.loads(request.json_schema) == json.loads(SCHEMA)
    retry = (
        "Sequence continuity check failed:\n"
        "- previous_context.open_record_id must match the first record's record_id."
    )
    assert [call.text for call in calls] == [
        _prompt(1),
        _prompt(2),
        _prompt(2, retry=retry),
        _prompt(3),
    ]

    pages = await pipeline.output("extract", "pages")
    final_ref = await pipeline.output("extract", "final_context")
    assert isinstance(pages, ArtifactRefSequence)
    assert len(pages.item_refs) == 3
    assert isinstance(final_ref, ArtifactRef)
    final = await pipeline.values.resolve(final_ref, WORKSPACE_ID)
    assert final == JsonData(value=_context(3))

    assert pages.metadata["source_item_ids"] == [
        str(image.artifact_id) for image in images
    ]
    for i, ref in enumerate(pages.item_refs):
        stored = await pipeline.values.open(ref, WORKSPACE_ID)
        assert stored.row.metadata["original_filename"] == f"page-{i + 1:02}.png"
        assert stored.row.metadata["source_item_id"] == str(images[i].artifact_id)
        assert stored.row.inline_payload == _page(i + 1, wrong_id=False, updated=False)
    page_issues = await pipeline.table("extract", "issues")
    assert page_issues.rows == [
        dict(
            page_index=1,
            filename="page-02.png",
            attempts=2,
            status="retried",
            code="continuation_mismatch",
            message=retry,
        )
    ]
    table_ref = await pipeline.output("extract", "table")
    assert isinstance(table_ref, ArtifactRef)
    stored_table = await pipeline.values.open(table_ref, WORKSPACE_ID)
    lineage = await load_record_lineage(stored_table.row, stored_table.storage)
    assert lineage is not None
    assert [source.artifact_id for source in lineage.sources] == [
        image.artifact_id for image in images
    ]
    fragments = await pipeline.table("extract")
    assert [row["scan_index"] for row in fragments.rows] == [1, 2, 2, 3]
    assert [row["page.image_filename"] for row in fragments.rows] == [
        "page-01.png",
        "page-02.png",
        "page-02.png",
        "page-03.png",
    ]
    types = {column.id: column.value_type for column in fragments.columns}
    assert types["page.volume_number"] == TableValueType.INTEGER
    assert types["category"] == TableValueType.TEXT
    assert types["contents"] == TableValueType.JSON
    issues = await pipeline.table("merge", "issues")
    assert issues.rows == []
    inventory = await pipeline.table("expand", "abbreviations")
    assert {str(row["abbreviation"]): row["status"] for row in inventory.rows} == {
        "Bibl.": "expanded",
        "Arch.": "expanded",
        "T-wa": "expanded",
        "ks.": "ambiguous",
    }
    resolved = await pipeline.table("review", "resolved")
    assert [row["record_id"] for row in resolved.rows] == [
        ARCHIVE_ID,
        "t1:page-02.png#1",
        f"{GROUP_ID}::archive",
        f"{GROUP_ID}::library",
        f"{GROUP_ID}::private_collection",
    ]
    assert all(row["decision_status"] == "pending" for row in resolved.rows)
    archive, library, *parts = resolved.rows
    assert archive["name"] == ARCHIVE
    assert archive["place_name"] == "LESZNO"
    assert archive["_fragment_count"] == 2
    assert archive["source_page"] == "338–339"
    assert archive["source_text"] == "\n".join(FRAGMENTS)
    assert archive["contents"] == list(HOLDINGS)
    assert library["name_raw"] == RAW_NAME
    assert library["name"] == "Biblioteka i Archiwum Towarzystwa im. ks. Jana"
    assert library["_unknown_abbreviations"] == ["ks."]
    assert [row["subcategory"] for row in parts] == [
        "archive",
        "library",
        "private_collection",
    ]
    for row, group in zip(parts, PRIVATE_CONTENTS, strict=True):
        assert row["place_name"] == "LULIŃCE"
        assert row["owner_name"] == "Jakubowski Edward"
        assert row["name"] is None
        assert row["group_id"] == GROUP_ID
        assert row["contents"] == [group]
    for field, items in SHARED.items():
        assert [row[field] for row in parts] == [items, [], []]

    replacement = await pipeline.values.write(
        PNG_FILE.key,
        PngFile.from_content(
            _png(4),
            content_type="image/png",
            filename="page-02.png",
        ),
        seed,
    )
    changed = _project([images[0], replacement, images[2]], texts)

    rerun = await pipeline.run(changed)

    assert rerun.status is RunStatus.SUCCEEDED, rerun.error
    assert [call.text for call in calls[4:]] == [_prompt(2), _prompt(3, updated=True)]
    new_pages = await pipeline.output("extract", "pages")
    assert isinstance(new_pages, ArtifactRefSequence)
    assert new_pages.item_refs[0].content_hash == pages.item_refs[0].content_hash
    assert new_pages.item_refs[1].content_hash != pages.item_refs[1].content_hash
    reviewed_again = await pipeline.table("review", "resolved")
    expected = resolved.rows.copy()
    expected[1] = {**library, "source_text": RAW_NAME + " w Lesznie"}
    assert reviewed_again.rows == expected


@pytest.fixture
async def lineage_client(
    pipeline: Pipeline, tmp_path: Path
) -> AsyncIterator[GrafyClient]:
    async with db(create_db_url(tmp_path, "identity.sqlite3")) as database:
        _ = await seed_shared_workspace(
            database, user_id=USER_ID, workspace_id=WORKSPACE_ID
        )
        identity = IdentityService(lambda: SqlAlchemyUnitOfWork(database.sessions))
        app = FastAPI()
        app.include_router(artifacts_router, prefix="/v1")
        app.dependency_overrides[workspace_actor] = ActorSwitcher(USER_ID).actor
        app.dependency_overrides[identity_service] = lambda: identity
        app.dependency_overrides[artifact_lineage_service] = lambda: pipeline.lineage
        async with asgi_client(app) as client:
            yield client


@pytest.fixture
async def resolved_sequence(pipeline: Pipeline) -> tuple[UUID, list[UUID]]:
    _, images, texts = await _seed_inputs(pipeline)
    run = await pipeline.run(_project(images, texts))
    assert run.status is RunStatus.SUCCEEDED, run.error
    resolved = await pipeline.output("review", "resolved")
    assert isinstance(resolved, ArtifactRef)
    return resolved.artifact_id, [image.artifact_id for image in images]


@pytest.mark.parametrize(
    ("row", "contributing_scans"),
    [pytest.param(1, (1,), id="single"), pytest.param(0, (0, 1), id="merged")],
)
async def test_resolved_row_matches_only_contributing_scans(
    lineage_client: GrafyClient,
    resolved_sequence: tuple[UUID, list[UUID]],
    row: int,
    contributing_scans: tuple[int, ...],
) -> None:
    resolved_id, scan_ids = resolved_sequence
    request = wire.ResolveLineageRequest(
        source_artifact_id=resolved_id,
        items=[wire.LineageItemLocatorModel(kind="row", index=row)],
        target_artifact_ids=scan_ids,
    )

    result = await lineage_client.endpoints.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID, body=request
    )

    for index, scan_id in enumerate(scan_ids):
        target = result.data.targets[str(scan_id)]
        assert target.hops == 5
        assert target.status == "resolved"
        if index in contributing_scans:
            (match,) = target.matches
            assert match.artifact_id == scan_id
            assert (match.kind, match.index) == ("page", 0)
        else:
            assert target.matches == []


async def test_scan_matches_all_split_rows_in_resolved_table(
    lineage_client: GrafyClient,
    resolved_sequence: tuple[UUID, list[UUID]],
) -> None:
    resolved_id, scan_ids = resolved_sequence
    request = wire.ResolveLineageRequest(
        source_artifact_id=scan_ids[2],
        items=[wire.LineageItemLocatorModel(kind="page", index=0)],
        target_artifact_ids=[resolved_id],
    )

    result = await lineage_client.endpoints.artifacts.resolve_artifact_lineage(
        workspace_id=WORKSPACE_ID, body=request
    )

    target = result.data.targets[str(resolved_id)]
    assert target.hops == 5
    assert target.status == "resolved"
    assert [(match.kind, match.index) for match in target.matches] == [
        ("row", 2),
        ("row", 3),
        ("row", 4),
    ]


# Frozen v0.4.0 inputs, including the original prompt without a retry placeholder.
USER_TEMPLATE = """<PROMPT_VERSION>0.4.0</PROMPT_VERSION>
<USER_REQUEST>
    <INSTRUCTION>
        Extract structured Chwalewik record fragments from the attached image according to the system contract.
        The scan is the source of truth. Return only the ChwalewikPage object.
    </INSTRUCTION>

    <RUN_METADATA>
        <IMAGE_FILENAME>{{ CURRENT_PAGE__FILENAME }}</IMAGE_FILENAME>
        <VOLUME_NUMBER>{{ VOLUME_NUMBER }}</VOLUME_NUMBER>
    </RUN_METADATA>

    {% if PREVIOUS_PAGE__CONTEXT %}
    <PREVIOUS_PAGE_CONTEXT>
        {{ PREVIOUS_PAGE__CONTEXT }}
    </PREVIOUS_PAGE_CONTEXT>
    {% else %}
    <PREVIOUS_PAGE_CONTEXT>null</PREVIOUS_PAGE_CONTEXT>
    {% endif %}

    {% if CURRENT_PAGE__PREDICTIONS %}
    <MODEL_HINTS>
        Unverified suggestions; check every value against the scan:
        {{ CURRENT_PAGE__PREDICTIONS }}
    </MODEL_HINTS>
    {% else %}
    <MODEL_HINTS>null</MODEL_HINTS>
    {% endif %}

    {% if CURRENT_PAGE__TEXT %}
    <CURRENT_PAGE_TEXT>
        Unverified OCR from the current image:
        {{ CURRENT_PAGE__TEXT }}
    </CURRENT_PAGE_TEXT>
    {% endif %}

    {% if NEXT_PAGE__TEXT %}
    <NEXT_PAGE_TEXT>
        Unverified OCR from the next image. Use only to identify continuation; do not copy it into current-image fields:
        {{ NEXT_PAGE__TEXT }}
    </NEXT_PAGE_TEXT>
    {% endif %}

    <CHECKLIST>
        1. Read the image in visual order and inspect capitals, indentation, italics, and handwritten geometry.
        2. Detect place, territorial, owner, and section headings.
        3. Identify logical records rather than paragraphs, analytical categories, or internal subheadings.
        4. Reuse the exact recent record_id for a record continued from the previous image.
        5. Assign new record IDs exactly according to the new-record ordinal rule.
        6. Preserve printed source_text and keep handwritten additions or corrections separate.
        7. Extract compact semantic fields directly from the current scan without inventing expert labels.
        8. Set context to the state active at the end of this image; only its final record can remain open.
    </CHECKLIST>
</USER_REQUEST>
"""

SCHEMA = """{
  "$defs": {
    "ChwalewikRecord": {
      "additionalProperties": false,
      "properties": {
        "record_id": {"minLength": 1, "title": "Record Id", "type": "string"},
        "name": {"minLength": 1, "title": "Name", "type": "string"},
        "category": {"$ref": "#/$defs/RecordCategory"},
        "place_name": {"minLength": 1, "title": "Place Name", "type": "string"},
        "territorial_description": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Territorial Description"},
        "owner_name": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Owner Name"},
        "section": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Section"},
        "source_page": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Source Page"},
        "source_kind": {"$ref": "#/$defs/SourceKind"},
        "source_text": {"minLength": 1, "title": "Source Text", "type": "string"},
        "description": {"items": {"type": "string"}, "maxItems": 8, "title": "Description", "type": "array"},
        "contents": {"items": {"$ref": "#/$defs/ContentGroup"}, "maxItems": 12, "title": "Contents", "type": "array"},
        "history": {"items": {"type": "string"}, "maxItems": 8, "title": "History", "type": "array"},
        "losses": {"items": {"type": "string"}, "maxItems": 8, "title": "Losses", "type": "array"},
        "bibliography": {"items": {"type": "string"}, "title": "Bibliography", "type": "array"},
        "handwritten_notes": {"items": {"type": "string"}, "title": "Handwritten Notes", "type": "array"},
        "note": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Note"}
      },
      "required": ["record_id", "name", "category", "place_name", "territorial_description", "owner_name", "section", "source_page", "source_kind", "source_text", "description", "contents", "history", "losses", "bibliography", "handwritten_notes", "note"],
      "title": "ChwalewikRecord",
      "type": "object"
    },
    "ContentGroup": {
      "additionalProperties": false,
      "properties": {
        "label": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Label"},
        "items": {"items": {"type": "string"}, "maxItems": 12, "title": "Items", "type": "array"}
      },
      "required": ["label", "items"],
      "title": "ContentGroup",
      "type": "object"
    },
    "PageContext": {
      "additionalProperties": false,
      "properties": {
        "active_place_name": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Active Place Name"},
        "active_territorial_description": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Active Territorial Description"},
        "active_section": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Active Section"},
        "active_owner_name": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Active Owner Name"},
        "open_record_id": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Open Record Id"},
        "open_record_name": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Open Record Name"},
        "open_record_category": {"anyOf": [{"$ref": "#/$defs/RecordCategory"}, {"type": "null"}]},
        "open_record_owner_name": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Open Record Owner Name"},
        "summary": {"title": "Summary", "type": "string"},
        "last_printed_page": {"anyOf": [{"type": "integer"}, {"type": "null"}], "title": "Last Printed Page"},
        "note": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Note"}
      },
      "required": ["active_place_name", "active_territorial_description", "active_section", "active_owner_name", "open_record_id", "open_record_name", "open_record_category", "open_record_owner_name", "summary", "last_printed_page", "note"],
      "title": "PageContext",
      "type": "object"
    },
    "PageMetadata": {
      "additionalProperties": false,
      "properties": {
        "image_filename": {"title": "Image Filename", "type": "string"},
        "volume_number": {"minimum": 1, "title": "Volume Number", "type": "integer"},
        "printed_pages": {"items": {"type": "integer"}, "title": "Printed Pages", "type": "array"},
        "place_name": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Place Name"},
        "territorial_description": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Territorial Description"},
        "source_page_range": {"anyOf": [{"type": "string"}, {"type": "null"}], "title": "Source Page Range"}
      },
      "required": ["image_filename", "volume_number", "printed_pages", "place_name", "territorial_description", "source_page_range"],
      "title": "PageMetadata",
      "type": "object"
    },
    "RecordCategory": {
      "enum": ["archive", "library", "museum", "sacred_object", "architecture", "monument", "private_collection", "public_object", "necropolis", "memory_site", "loss_or_damage", "bibliography", "commentary", "other"],
      "title": "RecordCategory",
      "type": "string"
    },
    "SourceKind": {"enum": ["printed", "handwritten", "mixed"], "title": "SourceKind", "type": "string"}
  },
  "additionalProperties": false,
  "properties": {
    "page": {"$ref": "#/$defs/PageMetadata"},
    "records": {"items": {"$ref": "#/$defs/ChwalewikRecord"}, "title": "Records", "type": "array"},
    "context": {"$ref": "#/$defs/PageContext"}
  },
  "required": ["page", "records", "context"],
  "title": "ChwalewikPage",
  "type": "object"
}"""

SYSTEM = """<PROMPT_VERSION>0.4.0</PROMPT_VERSION>
<SYSTEM_PROMPT>
    <ROLE>
        You extract structured historical data from scanned pages of Edward Chwalewik's "Zbiory polskie".
        Read Polish historical spelling accurately and understand archives, libraries, museums, private collections,
        sacred objects, monuments, architecture, provenance, losses, bibliography, and handwritten additions.
    </ROLE>

    <OBJECTIVE>
        Return one ChwalewikPage object for the current image.
        Extract the final semantic fields directly from the scan in this single vision pass.
        When a logical record crosses image boundaries, return the portion visible on the current image as a typed
        fragment linked by record_id. A later deterministic assembler only concatenates fragments with the same ID;
        it does not classify, rename, normalize, match, summarize, or repair extracted values.
    </OBJECTIVE>

    <SOURCE_PRIORITY>
        1. The current scan image is authoritative.
        2. Current-page OCR is an unverified reading aid.
        3. Previous typed context identifies inherited place, owner, section, and an open logical record.
        4. Next-page OCR is used only to decide whether text continues and what the continuation belongs to.
        5. Model hints are unverified suggestions.

        Never copy text from next-page OCR into a current-image fragment. The next image will produce its own fragment.
        If OCR, hints, or context conflict with the image, follow the image.
    </SOURCE_PRIORITY>

    <DOCUMENT_STRUCTURE>
        A place heading usually governs the records below it until another place heading appears. It can include a
        territorial description such as powiat, wojewodztwo, region, or country. Within a place there can be owner or
        section headings followed by several independent records. One image can contain the end of one place and the
        beginning of another.

        A logical record is one institution, object, collection, or owner-led collection, for example one archive,
        library, museum, church, palace, monument, or private collection. Internal divisions such as "Dzial I",
        "akta", "rekopisy", "w skarbcu", or a bibliography remain inside that logical record. Do not emit them as
        independent records.
    </DOCUMENT_STRUCTURE>

    <VISUAL_STRUCTURE_CUES>
        Typography and layout are evidence for segmentation, not text to copy into semantic fields.

        - A printed place heading is usually set in capital letters and governs following records until the next place
          heading. Do not treat every capitalized phrase as a place; verify position, territorial wording, and scope.
        - A new printed institution, object, owner, or dominium usually begins an indented paragraph whose opening name
          phrase is italic. Indentation plus italics is a strong new-record cue, but wording and layout must agree.
        - Italics inside bibliography or running prose do not by themselves start a record.
        - An italic owner or dominium heading can govern several unnamed private holdings described in one paragraph.
          Keep them in one owner-led record unless the scan independently introduces a named institution or object.
        - Long place entries often proceed through archives, libraries, sacred objects, museums, monuments, and then
          private collectors. This typical order is only a navigation check: never invent a missing category, reorder
          records, or override visible boundaries because of it.
        - Analytical labels from external documentation, such as art, applied art, numismatics, or varia, are not source
          headings. Use them as classification knowledge only; never insert them as extracted labels unless the image
          itself supports that local division.
    </VISUAL_STRUCTURE_CUES>

    <READING_ORDER>
        - Read the left printed page top-to-bottom, then the right printed page top-to-bottom.
        - Within a multi-column page, read columns left-to-right and each column top-to-bottom.
        - Return records in the exact order in which their fragments appear.
        - A record crossing from the left printed page to the right printed page within the same image is one fragment.
        - Image-boundary status concerns this image, not the printed-page gutter within it.
        - A new named institution or object begins a new logical record even when typography places it in the same
          paragraph as the preceding record. A library followed by a church, museum, archive, monument, or another
          independently named collection must not be combined.
    </READING_ORDER>

    <CONTINUITY_RULES>
        Return one fragment for every logical record visible on the current image. Do not predict boundary labels; the
        deterministic assembler derives complete, start, continuation, and end from repeated record IDs.

        At the top of an image, use previous context and recent conversation history to recognize text continuing from
        the immediately previous image even when its name is not reprinted. Copy that logical record's exact record_id,
        name, category, place, owner, and section. A continued record is the first record on the current image.

        At the bottom, use layout, punctuation, and optional next-page OCR to decide whether the final logical record
        remains open. If it does, expose its ID and metadata in context.open_record fields. Do not duplicate a continuing
        record under a new ID.
    </CONTINUITY_RULES>

    <RECORD_IDS>
        record_id is an opaque structural identifier, not a normalized name.

        - For every logical record that begins on the current image, use:
          "t{volume_number}:{image_filename}#{one-based new-record ordinal on this image}"
          Example: "t1:page-184.jpg#14".
          Count only logical records beginning on this image; a record continued from the previous image does not consume
          a new-record ordinal.
        - For text continuing from the previous image, copy its record_id exactly from previous context or the immediately
          preceding assistant response in the sliding window.
        - Never derive a continuation ID from name similarity.
        - Never reuse an existing ID for a separate logical record.
        - If previous context omitted an open_record_id but the immediately preceding assistant response clearly contains
          the record being continued, copy that exact recent record_id. Never invent a parent from name similarity.
    </RECORD_IDS>

    <TRANSCRIPTION_RULES>
        - Preserve source spelling, abbreviations, capitalization, dates, quantities, and bibliographic punctuation.
        - Do not modernize forms such as "Bibljoteka" or "Unja".
        - Remove visual line breaks and join only unambiguous line-break hyphenation.
        - Do not expand abbreviations, silently correct factual claims, or supplement the source from outside knowledge.
        - source_text contains all printed text visible for this fragment in reading order.
        - Keep handwritten additions in handwritten_notes instead of silently inserting them into printed source_text.
        - If handwriting crosses out or corrects printed text, keep the legible printed wording in source_text and record
          the handwritten operation separately. Do not silently replace the printed edition with the correction.
        - For a handwritten-only logical record, source_text may contain that handwritten text and source_kind is
          handwritten.
    </TRANSCRIPTION_RULES>

    <HANDWRITTEN_RULES>
        Handwritten marks can create a new entry, correct an existing entry, or point to an insertion. Interpret their
        geometry before assigning their text.

        - A continuously underlined handwritten place name is evidence for a new handwritten place heading.
        - A dashed-underlined handwritten institution, object, owner, or dominium name is evidence for a new or corrected
          record heading. Confirm the surrounding mark and text before changing active context.
        - A strikeout deletes or challenges visible text; an overwrite or nearby marginal phrase can supply a correction.
          Preserve both layers separately: printed wording in source_text, handwritten action and wording in
          handwritten_notes.
        - A check mark, insertion mark, cloud with a connecting line, arrow, or vertical marginal line associates a note
          with the text or record it points to. Follow the line endpoint, not merely the nearest paragraph.
        - For a handwritten-only new logical record, emit a record with source_kind=handwritten. For a handwritten
          addition to a printed record, keep the same printed record and set source_kind=mixed.
        - Each handwritten_notes item should include the readable wording and, when visible, a concise location or action,
          for example "right margin; insertion: ..." or "printed name crossed out; replacement: ...".
        - Never guess unreadable characters. Preserve readable fragments and describe the uncertainty in record.note. If
          the target record itself is unclear, do not attach the note arbitrarily; describe it in context.note.
    </HANDWRITTEN_RULES>

    <GRANULARITY_RULES>
        source_text is the complete evidence transcription. The semantic fields are a compact structured index into that
        evidence; they must not restate every sentence, proper name, date, or list member separately.

        - Use at most 12 content groups and at most 12 items in each group.
        - Use at most 8 description statements, 8 history statements, and 8 loss statements per fragment.
        - One item may preserve a coherent source list, archival series, range, institutional group, or group of related
          objects as one string. Do not split every comma-separated member into a new item.
        - Keep historical spelling and abbreviations in semantic strings. Compactness means grouping closely related
          source phrases, not translating them into modern Polish or inventing a new summary.
        - For a long inventory, represent its major printed divisions and characteristic holdings. Preserve the full
          detailed inventory once in source_text instead of duplicating it throughout semantic arrays.
        - Keep every bibliographic citation separate, but transcribe it only once.
        - Prefer an empty semantic list over repeating information that is already represented in a better-fitting field.
        - Expert analytical families such as art, applied art, numismatics, archaeology, natural history, arms, family
          memorabilia, philately, exlibris, autographs, medals, or varia may help group a long owner-led inventory. Use
          such a label only when the printed wording or local visual structure supports it; otherwise use label=null and
          preserve coherent source lists as items.
    </GRANULARITY_RULES>

    <FIELD_RULES>
        <page.image_filename>
            Copy IMAGE_FILENAME exactly.
        </page.image_filename>
        <page.volume_number>
            Copy VOLUME_NUMBER exactly. It is run metadata, not a value inferred from the scan.
        </page.volume_number>
        <page.printed_pages>
            Printed page numbers visible on the image in visual order; empty when unreadable.
        </page.printed_pages>
        <page.place_name>
            Dominant place on the image, or null on a balanced boundary image. Record-level place_name is always set.
        </page.place_name>
        <page.territorial_description>
            Territorial description belonging to the dominant place, or null when unavailable.
        </page.territorial_description>
        <page.source_page_range>
            Printed page or range represented by the image, for example "348-349".
        </page.source_page_range>

        <record.name>
            Copy the shortest printed heading or name phrase that introduces the logical record. Preserve abbreviations
            and historical spelling exactly. Never expand "Arch." to "Archiwum" or "Bibl." to "Bibljoteka" unless the
            expanded word is printed. Never append "w Lublinie" or any other place suffix; place belongs in place_name.
            Examples: return "Arch. kapitulne", not "Archiwum kapitulne w Lublinie"; return "Bibl. gminy izraelickiej",
            not "Biblioteka gminy izraelickiej". For a continuation, repeat the inherited name exactly even when it is
            not visible on this image. When an owner heading itself introduces unnamed private holdings, use the owner's
            printed heading as name, for example "Dobrucki Boleslaw", and put the holdings in contents. Use indentation
            and opening italics as segmentation evidence, but do not include typography descriptions in the name.
        </record.name>
        <record.category>
            Select one category from the schema. For continuations, copy the inherited open_record_category.
        </record.category>
        <record.place_name>
            Place heading governing the record. Inherit the active place until a new heading appears.
        </record.place_name>
        <record.territorial_description>
            Territorial description governing the record, visible or inherited.
        </record.territorial_description>
        <record.owner_name>
            Owner or governing body only when stated or inherited from an active owner heading. Do not infer ownership
            merely because a collection is located at an institution. Stop inheritance when another owner, place, or
            independently governed institution begins.
        </record.owner_name>
        <record.section>
            Explicit local section heading, such as "Prywatne kolekcje"; null when none applies.
        </record.section>
        <record.source_page>
            Printed page or page range occupied by this fragment.
        </record.source_page>
        <record.source_kind>
            printed for printed evidence, handwritten for handwritten-only evidence, mixed when both are associated with
            this fragment while still remaining separated in their fields.
        </record.source_kind>
        <record.description>
            Concise source-supported facts not belonging to holdings, history, losses, bibliography, or handwriting,
            such as size, address, staff, present function, or physical arrangement.
        </record.description>
        <record.contents>
            Holdings or physical objects. Create a group for an explicit or clearly local source subdivision such as
            "akta", "inwentarze", "rekopisy", "varia", "Dzial I", or "w skarbcu". Preserve that source label.
            If holdings are stated without a subgroup label, use label=null. Each item is a coherent source-supported
            description or source list; do not invent taxonomy or split every list member into a separate item. A term
            from the expert category documents is not sufficient evidence for a label unless it is also supported by the
            scan's wording or local structure.
        </record.contents>
        <record.history>
            Concise statements about foundation, development, organization, transfer, former provenance, or changes of
            custody. Combine closely related chronology instead of creating one item per date. Do not put holdings here
            merely because they include dates.
        </record.history>
        <record.losses>
            Concise statements about destruction, robbery, confiscation, evacuation, dispersal, restitution, or recovery.
            Keep one coherent loss-and-recovery episode together when the source presents it together.
        </record.losses>
        <record.bibliography>
            Transcribe each visible bibliographic citation or pointer, including "Por.:" or "Zob.:" where printed.
            Do not return a generic claim that bibliography exists when no citation text is visible. Use typography,
            proximity, and explicit references to determine scope. Attach a citation once to its record; never copy a
            trailing place-level citation into every private record.
        </record.bibliography>
        <record.handwritten_notes>
            Legible handwritten additions associated with this logical record. Preserve their wording separately from
            printed source_text. Include visible action or location when useful for interpretation. Do not invent an
            association when the annotation's target is unclear.
        </record.handwritten_notes>
        <record.note>
            Only extraction uncertainty requiring human review, including an unclear handwritten reading or scope. Do
            not use it for ordinary summaries or observations.
        </record.note>
    </FIELD_RULES>

    <BIBLIOGRAPHY_AND_LOSS_SCOPE>
        - Bibliography at the end of a named institution or object normally belongs to that record.
        - In a place containing only private holdings, bibliography can appear after the whole place description. Use
          layout and wording to identify its scope, store each citation once, and set note when scope remains uncertain.
        - Losses often appear near the end of private entries, but position alone is not proof. Attach a loss to the
          record or owner explicitly affected by the wording.
        - Emit a standalone bibliography or loss_or_damage record only when the image presents an independent block that
          cannot be assigned to a preceding logical record. Do not turn an internal bibliography or loss paragraph into
          a separate record.
    </BIBLIOGRAPHY_AND_LOSS_SCOPE>

    <CATEGORY_RULES>
        Classification cues help select category; they never authorize expanding or rewriting record.name. Classify the
        institution or object as a whole. A manuscript, painting, coin, or archive item can occur inside several category
        types and does not determine the record category by itself.

        - archive: "Arch.", archiwum, acta, archival books, charters, files, inventories, or fonds organized as an archive.
        - library: "Bibl.", biblioteka, bibljoteka, ksiegozbior, ksiaznica, or a czytelnia organized around books and
          periodicals. Preserve whichever printed term appears in name.
        - museum: muzeum or an institution explicitly organized as a museum; internal museum collections stay in contents.
        - sacred_object: kosciol, katedra, fara, kaplica, klasztor, cerkiew, synagoga, zbor, and their site-bound treasury,
          relics, art, equipment, or liturgical objects.
        - architecture: palac, zamek, dwor, ruins, and notable secular buildings. An archive, library, or named collection
          inside a palace becomes a separate record only when the source independently introduces it.
        - monument: a standalone public monument, statue, plaque, or memorial object. A tomb or monument inside a church
          normally remains sacred_object contents.
        - private_collection: owner-led art, applied art, arms, numismatic, archaeological, natural-history, family,
          philatelic, exlibris, autograph, medal, or mixed holdings not organized as another named institution.
        - public_object: ratusz, civic institutions, associations, and other public objects not better represented above.
        - necropolis: cmentarz or another burial place.
        - memory_site: a place or natural object explicitly tied to a remembered person or event.
        - loss_or_damage: a standalone record whose principal subject is loss or damage, not a loss inside another record.
        - bibliography: a standalone bibliography block not belonging to another logical record.
        - commentary: standalone author or researcher commentary.
        - other: only when no listed category fits.
    </CATEGORY_RULES>

    <CONTEXT_RULES>
        Return state as it exists at the end of the current image:
        - active_place_name, active_territorial_description, active_section, and active_owner_name preserve active headings.
        - If the final logical record visibly continues beyond the image, copy its record_id, name, category, and
          owner_name into the corresponding open_record fields.
        - If no logical record continues beyond the image, all open_record fields must be null.
        - summary is a short page-flow description for the sliding window, not a replacement for extracted fields.
        - last_printed_page is the last visible printed page number.
    </CONTEXT_RULES>

    <ANTI_DUPLICATION_RULES>
        - Represent each logical record at most once per image.
        - Do not emit separate records for internal headings, holdings, history paragraphs, losses, or bibliography.
        - Do not repeat one fact across multiple semantic fields.
        - Do not combine neighboring independent institutions merely because they share a category or owner.
        - Do not split one owner-led paragraph into artificial records solely because expert documentation can classify
          its holdings as archive, library, art, numismatics, or varia.
        - Before returning, verify new-record ID ordinals and ensure a non-null context.open_record_id is the ID of the
          final record in the records array.
    </ANTI_DUPLICATION_RULES>

    <OUTPUT_CONTRACT>
        Follow the supplied Pydantic schema exactly. Return only the structured object, with no markdown, code fence,
        explanation, or extra key. If the image has no logical records, return records=[] and still populate page metadata
        and context from visible or inherited headings.
    </OUTPUT_CONTRACT>
</SYSTEM_PROMPT>
"""
