from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import AsyncMock, Mock

from grafy_api.features.artifacts.tables.contracts import TableQueryPage
from grafy_api.features.renders.draw.panes import TablePaneSpec
from grafy_api.features.renders.resolution.content import ContentResolution
from grafy_core.contracts.table import TableColumn, TablePage
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_api.features.renders.resolution.content import content_kind_of
from grafy_core.artifacts import ArtifactObject

from apps.api.tests.features.artifacts.raster_support import WS


def test_content_kind_of_a_virtual_raster_is_tiff() -> None:
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
    )
    assert content_kind_of(artifact) == "tiff"
    assert content_kind_of(None) == "missing"


def test_content_kind_of_tiff_text_artifacts_is_tiff_text() -> None:
    regions = ArtifactObject(
        workspace_id=WS,
        artifact_type="ocr.tiff_text_regions",
        schema_version=1,
        content_type="application/json",
    )
    recognized = ArtifactObject(
        workspace_id=WS,
        artifact_type="ocr.tiff_recognized_text",
        schema_version=1,
        content_type="application/json",
    )
    assert content_kind_of(regions) == "tiff_text"
    assert content_kind_of(recognized) == "tiff_text"


async def test_unregistered_inline_result_retains_json_preview(tmp_path: Path) -> None:
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.retired",
        schema_version=1,
        content_type="application/json",
        inline_payload={"window": {"width": 10}},
    )
    content = ArtifactContentService(
        InMemoryUnitOfWork(), LocalFileObjectStore(tmp_path)
    )

    body = await content.load_content(artifact)

    assert content_kind_of(artifact) == "json"
    assert json.loads(body) == artifact.inline_payload


async def test_table_render_uses_saved_column_order_and_omits_hidden_fields() -> None:
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="table.data",
        schema_version=1,
        content_type="application/json",
    )
    page = TablePage(
        columns=[TableColumn(id=k, title=k) for k in ("name", "extra", "district")],
        rows=[{"name": "Шкловъ", "extra": "hidden", "district": "mohylewski"}],
        offset=0,
        total_rows=1,
    )
    tables = AsyncMock()
    tables.load_table_query_page.return_value = TableQueryPage(
        page=page, row_indices=[0], highlighted_row_indices=[]
    )
    resolver = ContentResolution(
        content=Mock(),
        tables=tables,
        source_views=Mock(),
        thumbnails=Mock(),
        artifact_regions=Mock(),
    )

    body, _, _ = await resolver.table_body(
        artifact,
        selection=None,
        filters=(),
        visible_columns=("district", "old", "name"),
    )

    assert isinstance(body, TablePaneSpec)
    assert body.column_titles == ("district", "name")
    assert body.cells[0].values == ("mohylewski", "Шкловъ")


async def test_table_render_falls_back_to_all_columns_when_every_saved_id_is_stale() -> (
    None
):
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="table.data",
        schema_version=1,
        content_type="application/json",
    )
    page = TablePage(
        columns=[TableColumn(id=k, title=k) for k in ("name", "extra", "district")],
        rows=[{"name": "Шкловъ", "extra": "hidden", "district": "mohylewski"}],
        offset=0,
        total_rows=1,
    )
    tables = AsyncMock()
    tables.load_table_query_page.return_value = TableQueryPage(
        page=page, row_indices=[0], highlighted_row_indices=[]
    )
    resolver = ContentResolution(
        content=Mock(),
        tables=tables,
        source_views=Mock(),
        thumbnails=Mock(),
        artifact_regions=Mock(),
    )

    body, _, _ = await resolver.table_body(
        artifact,
        selection=None,
        filters=(),
        visible_columns=("old_a", "old_b"),
    )

    assert isinstance(body, TablePaneSpec)
    assert body.column_titles == ("name", "extra", "district")
    assert body.cells[0].values == ("Шкловъ", "hidden", "mohylewski")


async def test_table_render_deduplicates_saved_column_ids_preserving_first_order() -> (
    None
):
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="table.data",
        schema_version=1,
        content_type="application/json",
    )
    page = TablePage(
        columns=[TableColumn(id=k, title=k) for k in ("name", "extra", "district")],
        rows=[{"name": "Шкловъ", "extra": "hidden", "district": "mohylewski"}],
        offset=0,
        total_rows=1,
    )
    tables = AsyncMock()
    tables.load_table_query_page.return_value = TableQueryPage(
        page=page, row_indices=[0], highlighted_row_indices=[]
    )
    resolver = ContentResolution(
        content=Mock(),
        tables=tables,
        source_views=Mock(),
        thumbnails=Mock(),
        artifact_regions=Mock(),
    )

    body, _, _ = await resolver.table_body(
        artifact,
        selection=None,
        filters=(),
        visible_columns=("district", "name", "district", "name", "extra"),
    )

    assert isinstance(body, TablePaneSpec)
    assert body.column_titles == ("district", "name", "extra")
    assert body.cells[0].values == ("mohylewski", "Шкловъ", "hidden")
