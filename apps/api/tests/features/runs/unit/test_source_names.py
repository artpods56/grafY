"""Names follow the exact expanded inputs, including cards and sequences."""

from datetime import UTC, datetime

import pytest
from grafy_api.features.runs.source_names import snapshot_source_names
from grafy_core.artifacts import ArtifactObject, ArtifactRefSequence, LibraryProvenance
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasOrigin,
    CardSourceArtifact,
    GraphPoint,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_testkit.api.run_harness import (
    OTHER_WORKSPACE_ID,
    WORKSPACE_ID,
    FakeUnitOfWorkFactory,
)
from grafy_testkit.kernel.builders import ExpandedGraphBuilder, make_node, make_origin


@pytest.mark.asyncio
async def test_mapped_inputs_keep_order_and_card_titles_across_a_call() -> None:
    uow_factory = FakeUnitOfWorkFactory()
    upload = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        library_provenance=LibraryProvenance.from_upload(
            saved_at=datetime.now(UTC), original_filename="Łódź 1914.tif"
        ),
    )
    sheet = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        library_name="Sheet 1",
    )
    await uow_factory.artifacts.add(upload)
    await uow_factory.artifacts.add(sheet)
    card = CanvasCard(
        id="card-sheet",
        position=GraphPoint(x=0, y=0),
        source=CardSourceArtifact(artifact_ref=sheet.ref()),
        title="WIG 1934",
    )
    document = CanvasDocument(cards=(card,))
    builder = ExpandedGraphBuilder()
    read = builder.add_instance(make_node("read"), call_path=("atlas",))
    target = builder.add_instance(make_node("index"))
    builder.connect(read, target)
    builder.attach_origin(
        read,
        CanvasOrigin(
            id="pages",
            to_node="read",
            to_port="image",
            collection_mode="map",
            value=ArtifactRefSequence.from_key(
                key=upload.ref().key(),
                item_refs=[sheet.ref(), upload.ref(), upload.ref()],
            ),
            source_card_ids=(card.id, None, None),
        ),
    )
    other = builder.add_instance(make_node("read"), call_path=("other",))
    builder.attach_origin(other, make_origin("unused", "read", value=sheet.ref()))

    names = await snapshot_source_names(
        uow_factory, WORKSPACE_ID, document, builder.build(), [target]
    )

    assert names == ("WIG 1934", "Łódź 1914.tif")


@pytest.mark.asyncio
async def test_unknown_foreign_and_unnamed_inputs_have_no_label_or_id() -> None:
    uow_factory = FakeUnitOfWorkFactory()
    foreign = ArtifactObject(
        workspace_id=OTHER_WORKSPACE_ID,
        artifact_type="scalar.text",
        schema_version=1,
        content_type="text/plain",
        library_name="Private",
    )
    unnamed = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="scalar.text",
        schema_version=1,
        content_type="text/plain",
        inline_payload={"value": "Do not show"},
    )
    await uow_factory.artifacts.add(foreign)
    await uow_factory.artifacts.add(unnamed)
    builder = ExpandedGraphBuilder()
    read = builder.add_instance(make_node("read"))
    builder.attach_origin(read, make_origin("unknown", "read"))
    builder.attach_origin(
        read, make_origin("foreign", "read", to_port="second", value=foreign.ref())
    )
    builder.attach_origin(
        read, make_origin("unnamed", "read", to_port="third", value=unnamed.ref())
    )

    names = await snapshot_source_names(
        uow_factory, WORKSPACE_ID, CanvasDocument(), builder.build(), [read]
    )

    assert names == ()
