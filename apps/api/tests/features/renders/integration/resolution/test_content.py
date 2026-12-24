"""Artifact lookups and metadata batching across render targets."""

from collections.abc import Collection
from io import BytesIO
from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.renders.models import (
    CanvasRenderMeta,
    PaneRenderMeta,
    ViewRenderMeta,
)
from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPoint,
    GraphPresentationDocument,
    GraphPresentationViewer,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceCard,
)
from grafy_core.ports.storage import SaveFileCommand
from PIL import Image

from apps.api.tests.features.renders.integration.render_support import (
    FakeRuns,
    add_artifact,
    make_service,
    pane_of,
    seed_image,
    seed_table,
    table_result,
    view_of,
)
from apps.api.tests.features.renders.render_documents import (
    CARD_LAYOUT,
    GEO_ID,
    GRAPH_ID,
    IMAGE_ID,
    OWNER_ACCESS,
    PROJECT_ID,
    TABLE_ID,
    TABLE_REF,
    WORKSPACE_ID,
    image_view,
    make_document,
)


def _track_content_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[list[tuple[UUID, ...]], list[tuple[UUID, UUID]]]:
    many_calls: list[tuple[UUID, ...]] = []
    get_calls: list[tuple[UUID, UUID]] = []
    original_many = ArtifactContentService.get_many
    original_get = ArtifactContentService.get

    async def tracked_many(
        self: ArtifactContentService,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]:
        ids = tuple(artifact_ids)
        many_calls.append(ids)
        return await original_many(self, workspace_id, ids)

    async def tracked_get(
        self: ArtifactContentService,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        get_calls.append((workspace_id, artifact_id))
        return await original_get(self, workspace_id, artifact_id)

    monkeypatch.setattr(ArtifactContentService, "get_many", tracked_many)
    monkeypatch.setattr(ArtifactContentService, "get", tracked_get)
    return many_calls, get_calls


async def test_canvas_batches_and_deduplicates_card_metadata(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = make_service(tmp_path)
    document = make_document()
    presentation = document.presentation.model_copy(
        update={
            "viewers": (
                *document.presentation.viewers,
                GraphPresentationViewer(
                    id="artifact-viewer-duplicate-table",
                    position=GraphPoint(x=1800.0, y=500.0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=TABLE_REF,
                ),
            )
        }
    )
    document = document.model_copy(update={"presentation": presentation})

    render = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID, GEO_ID, IMAGE_ID)]
    assert get_calls == []
    assert isinstance(render.meta, CanvasRenderMeta)
    assert render.meta.card_count == 5


async def test_view_batches_cards_once_and_preserves_missing_panes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = make_service(tmp_path)
    view = view_of(harness.document, "view-main")

    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID, GEO_ID)]
    assert get_calls == []
    assert isinstance(render.meta, ViewRenderMeta)
    assert len(render.meta.panes) == 3
    assert {pane.pane_id: pane.content_kind for pane in render.meta.panes} == {
        "table-pane": "missing",
        "tool-pane": "live-tool",
        "map-pane": "missing",
    }


async def test_view_does_not_fetch_or_render_orphaned_panes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = make_service(tmp_path)
    view = view_of(harness.document, "view-main")
    orphan = GraphPresentationViewPane(
        id="orphan-pane",
        source=GraphPresentationViewPaneSourceCard(
            kind="card",
            card_id="artifact-viewer-card3",
        ),
    )
    view = view.model_copy(update={"panes": (*view.panes, orphan)})

    render = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID, GEO_ID)]
    assert get_calls == []
    assert isinstance(render.meta, ViewRenderMeta)
    assert "orphan-pane" not in {pane.pane_id for pane in render.meta.panes}


async def test_single_missing_card_uses_batch_and_keeps_title(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = make_service(tmp_path)
    view = view_of(harness.document, "view-main")

    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane_of(view, "table-pane"),
        width=320,
        height=256,
    )

    assert many_calls == [(TABLE_ID,)]
    assert get_calls == []
    assert isinstance(render.meta, PaneRenderMeta)
    assert render.meta.title == "Card"
    assert render.meta.content_kind == "missing"
    assert render.meta.summary == "missing"


async def test_output_pane_keeps_instance_then_single_get_behavior(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    many_calls, get_calls = _track_content_calls(monkeypatch)
    harness = make_service(tmp_path)
    await seed_table(harness.uow, harness.storage, rows=5)
    view = view_of(harness.document, "view-out")

    render = await harness.service.render_pane(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=harness.document,
        view=view,
        pane=pane_of(view, "out-pane"),
        width=320,
        height=256,
        instance_results=FakeRuns({"a": table_result()}),
    )

    assert many_calls == []
    assert get_calls == [(WORKSPACE_ID, TABLE_ID)]
    assert isinstance(render.meta, PaneRenderMeta)
    assert render.meta.title == "a · out"
    assert render.meta.content_kind == "table"


@pytest.mark.parametrize("kind", ["image", "pdf"])
async def test_seeded_cards_share_one_metadata_query_per_render(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    from grafy_core.runtime.in_memory.artifacts import InMemoryArtifactRepository

    harness = make_service(tmp_path)
    if kind == "image":
        artifact = await seed_image(harness.uow, harness.storage)
    else:
        stream = BytesIO()
        Image.new("RGB", (72, 96), "blue").save(stream, format="PDF")
        stream.seek(0)
        stored = await harness.storage.save(
            SaveFileCommand(
                bucket="test",
                path="files/scan.pdf",
                stream=stream,
                content_type="application/pdf",
                metadata={},
            )
        )
        artifact = ArtifactObject(
            workspace_id=WORKSPACE_ID,
            artifact_type="file.pdf",
            schema_version=1,
            content_type="application/pdf",
            bucket=stored.bucket,
            object_key=stored.path,
            byte_size=stored.byte_size,
            sha256=stored.sha256,
        )
        await add_artifact(harness.uow, artifact)

    view = image_view()
    document = GraphDocument(
        presentation=GraphPresentationDocument(
            viewers=(
                GraphPresentationViewer(
                    id="artifact-viewer-card3",
                    position=GraphPoint(x=0, y=0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=artifact.ref(),
                ),
                GraphPresentationViewer(
                    id="artifact-viewer-copy",
                    position=GraphPoint(x=500, y=0),
                    layout=CARD_LAYOUT,
                    title="Card",
                    artifact_ref=artifact.ref(),
                ),
            ),
            views=(view,),
        )
    )
    get = InMemoryArtifactRepository.get
    get_many = InMemoryArtifactRepository.get_many
    single: list[UUID] = []
    batches: list[tuple[UUID, tuple[UUID, ...]]] = []

    async def tracked_get(
        self: InMemoryArtifactRepository,
        workspace_id: UUID,
        artifact_id: UUID,
    ) -> ArtifactObject | None:
        single.append(artifact_id)
        return await get(self, workspace_id, artifact_id)

    async def tracked_many(
        self: InMemoryArtifactRepository,
        workspace_id: UUID,
        artifact_ids: Collection[UUID],
    ) -> dict[UUID, ArtifactObject]:
        batches.append((workspace_id, tuple(artifact_ids)))
        return await get_many(self, workspace_id, artifact_ids)

    monkeypatch.setattr(InMemoryArtifactRepository, "get", tracked_get)
    monkeypatch.setattr(InMemoryArtifactRepository, "get_many", tracked_many)
    canvas = await harness.service.render_canvas(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        width=640,
        height=480,
    )
    assert isinstance(canvas.meta, CanvasRenderMeta)
    assert canvas.meta.card_count == 2
    assert batches == [(WORKSPACE_ID, (artifact.id,))]
    assert single == []

    rendered = await harness.service.render_view(
        access=OWNER_ACCESS,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        document=document,
        view=view,
        width=640,
        height=480,
    )
    assert isinstance(rendered.meta, ViewRenderMeta)
    (pane,) = rendered.meta.panes
    assert pane.content_kind == kind
    assert pane.summary == "overview"
    assert batches == [(WORKSPACE_ID, (artifact.id,))] * 2
    assert single == []
