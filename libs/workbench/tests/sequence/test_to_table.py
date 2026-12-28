from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from grafy_core.artifacts import ArtifactObject, NoConfig
from grafy_core.artifacts.lineage import (
    ItemLocator,
    build_record_lineage_document,
    step_upstream,
)
from grafy_core.domain.errors import NotFoundError
from grafy_core.nodes import NodeExecutionContext, RefSequence, UserFacingNodeError
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.resolvers import ArtifactContractError
from grafy_storage import LocalFileObjectStore
from grafy_workbench.sequence.to_table import SequenceToTableInput, SequenceToTableNode


@pytest.fixture
def context() -> NodeExecutionContext:
    return NodeExecutionContext(workspace_id=uuid4(), node_id="index")


@pytest.fixture
def uow() -> InMemoryUnitOfWork:
    return InMemoryUnitOfWork()


@pytest.fixture
def values(tmp_path: Path, uow: InMemoryUnitOfWork) -> ArtifactValues:
    return ArtifactValues(
        (),
        uow=uow,
        storage=LocalFileObjectStore(tmp_path),
        bucket="test",
        storage_backend="local",
    )


async def test_positions_follow_occurrences_without_reading_file_contents(
    context: NodeExecutionContext, uow: InMemoryUnitOfWork, values: ArtifactValues
) -> None:
    first = ArtifactObject(
        workspace_id=context.workspace_id,
        artifact_type="file.csv",
        schema_version=1,
        content_type="text/csv",
        metadata={"original_filename": "folder/records.csv"},
    )
    second = ArtifactObject(
        workspace_id=context.workspace_id,
        artifact_type="file.csv",
        schema_version=1,
        content_type="text/csv",
    )
    async with uow:
        await uow.artifacts.add(first)
        await uow.artifacts.add(second)
        await uow.commit()
    refs = [second.ref(), first.ref(), second.ref()]
    items = RefSequence[Any].from_key(key=first.ref().key(), item_refs=refs)

    result = await SequenceToTableNode(values).run(
        context, NoConfig(), SequenceToTableInput(items=items)
    )
    lineage = build_record_lineage_document(
        context.output_lineage["table"], {"items": refs}
    )

    assert result.table.rows == [
        {"position": 1, "filename": None},
        {"position": 2, "filename": "records.csv"},
        {"position": 3, "filename": None},
    ]
    assert lineage is not None
    for i, ref in enumerate(refs):
        hits = step_upstream(lineage, [i])
        matched = [(key, loc) for key, pairs in hits.items() for loc, _ in pairs]
        assert matched == [(ref.artifact_id, ItemLocator(kind="item", index=0))]


async def test_empty_list_retains_joinable_columns(
    context: NodeExecutionContext, values: ArtifactValues
) -> None:
    items = RefSequence[Any](artifact_type="integer", schema_version=1, item_refs=[])

    result = await SequenceToTableNode(values).run(
        context, NoConfig(), SequenceToTableInput(items=items)
    )

    assert [c.id for c in result.table.columns] == ["position", "filename"]
    assert result.table.rows == []


async def test_unordered_list_has_no_positions(
    context: NodeExecutionContext, values: ArtifactValues
) -> None:
    items = RefSequence[Any](
        artifact_type="integer", schema_version=1, item_refs=[], ordered=False
    )

    with pytest.raises(UserFacingNodeError, match="ordered list"):
        await SequenceToTableNode(values).run(
            context, NoConfig(), SequenceToTableInput(items=items)
        )


async def test_batch_checks_every_input_ref(
    context: NodeExecutionContext, uow: InMemoryUnitOfWork, values: ArtifactValues
) -> None:
    item = ArtifactObject(
        workspace_id=context.workspace_id,
        artifact_type="integer",
        schema_version=1,
        content_type="application/json",
    )
    async with uow:
        await uow.artifacts.add(item)
        await uow.commit()
    mismatch = item.ref().model_copy(update={"schema_version": 2})

    with pytest.raises(ArtifactContractError):
        await values.open_many([item.ref(), mismatch], context.workspace_id)


async def test_batch_cannot_read_another_workspaces_filename(
    context: NodeExecutionContext, uow: InMemoryUnitOfWork, values: ArtifactValues
) -> None:
    item = ArtifactObject(
        workspace_id=uuid4(),
        artifact_type="file.csv",
        schema_version=1,
        content_type="text/csv",
        metadata={"original_filename": "records.csv"},
    )
    async with uow:
        await uow.artifacts.add(item)
        await uow.commit()

    with pytest.raises(NotFoundError):
        await values.open_many([item.ref()], context.workspace_id)
