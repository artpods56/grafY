"""A sequence keeps its metadata through a conversion that writes new artifacts.

A conversion is one artifact per item, so what the metadata says about each
index -- which source item it came from -- still holds for the written sequence.
Both places that write a converted sequence keep it: an edge whose value needs a
stored artifact (``write_transformed_output``) and a ref-sequence port fed through
a converting connection (the materializer's stored edge).
"""

from pathlib import Path
from uuid import UUID

import pytest
from grafy_core.artifacts import ArtifactRefSequence, NodeInput
from grafy_core.artifacts.conversions import INTEGER_TO_TEXT
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.nodes.derivation import derive_input_contract
from grafy_core.nodes.ports import RefSequence
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.edge_transform import EdgeTransform
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationProvenance,
    write_transformed_output,
)
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_storage import LocalFileObjectStore
from grafy_workbench.text.nodes import TEXT
from grafy_workbench.value.nodes import VALUE

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000001101")
INTEGER = INTEGER_TO_TEXT.source.spec.key
TEXT_KEY = INTEGER_TO_TEXT.target.spec.key
AS_TEXT = EdgeTransform(
    projection_path=None,
    conversions=(INTEGER_TO_TEXT,),
    delivered=TEXT_KEY,
    label="Edge 'numbers'.'values' -> 'take'.'texts'",
)


class _TextsInput(NodeInput):
    texts: RefSequence[str]


@pytest.fixture
def values(tmp_path: Path) -> ArtifactValues:
    return ArtifactValues(
        (*VALUE.artifacts, *TEXT.artifacts),
        uow=InMemoryUnitOfWork(),
        storage=LocalFileObjectStore(tmp_path / "objects"),
        bucket="artifacts",
        storage_backend="local",
    )


def _context() -> NodeExecutionContext:
    return NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="take")


async def _numbers(values: ArtifactValues) -> ArtifactRefSequence:
    refs = [
        await values.write(
            INTEGER,
            number,
            ArtifactWriteContext(
                node_context=NodeExecutionContext(
                    workspace_id=WORKSPACE_ID, node_id="numbers"
                ),
                provenance=MaterializationProvenance(refs_by_input={}),
            ),
        )
        for number in (3, 5)
    ]
    sequence = ArtifactRefSequence.from_key(
        key=INTEGER,
        item_refs=refs,
        metadata={
            "invocation_mode": "map",
            "source_item_ids": ["source-a", "source-b"],
        },
    )
    return sequence.model_copy(update={"ordered": False, "index_key": "page"})


async def test_a_written_edge_conversion_keeps_the_metadata(
    values: ArtifactValues,
) -> None:
    numbers = await _numbers(values)

    written = await write_transformed_output(
        values, numbers, AS_TEXT, _context(), port_name="texts"
    )

    assert isinstance(written, ArtifactRefSequence)
    assert written.artifact_type == TEXT_KEY.id
    assert written.metadata == numbers.metadata
    assert (written.ordered, written.index_key) == (False, "page")
    texts = [await values.resolve(ref, WORKSPACE_ID) for ref in written.item_refs]
    assert texts == ["3", "5"]


async def test_a_ref_sequence_port_fed_through_a_conversion_keeps_the_metadata(
    values: ArtifactValues,
) -> None:
    numbers = await _numbers(values)

    inputs, _ = await InputMaterializer(values).materialize(
        derive_input_contract(_TextsInput),
        {"texts": numbers},
        WORKSPACE_ID,
        transforms={"texts": (AS_TEXT,)},
        node_context=_context(),
    )

    texts = inputs.texts
    assert isinstance(texts, ArtifactRefSequence)
    assert texts.artifact_type == TEXT_KEY.id
    assert texts.metadata == numbers.metadata
    assert len(texts.item_refs) == 2
