"""The Corrections step of a list: ``sequence.apply_corrections@1`` (spec §8.3).

Each correction replaces the item read from one source, so it stays on that page when
the producer reads it again and never lands on another page. A list that carries no
source ids falls back to the reading that was corrected, and an entry whose page is no
longer in the list is left out rather than guessed.
"""

from uuid import UUID, uuid4

import pytest

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.nodes import NodeExecutionContext, PortShape
from grafy_core.plugins import NodeCachePolicy, PluginRegistry
from grafy_core.runtime.execution import NodeRunError, NodeRuntime
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationError,
)
from grafy_core.runtime.persistence import OutputPersister, PersistedNodeOutput
from grafy_workbench.sequence.plugin import SEQUENCES
from grafy_workbench.sequence.corrections import ApplyCorrectionsNode

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000901")
TEXT = ArtifactTypeKey("example.text", 1)


def _ref() -> ArtifactRef:
    return ArtifactRef.from_key(artifact_id=uuid4(), key=TEXT)


def _list(
    refs: list[ArtifactRef], *, sources: list[str] | None = None
) -> ArtifactRefSequence:
    metadata: dict[str, object] = {"source_sequence_id": "pages", "map_input": "page"}
    if sources is not None:
        metadata["source_item_ids"] = list(sources)
    return ArtifactRefSequence.from_key(key=TEXT, item_refs=refs, metadata=metadata)


async def _apply(
    items: ArtifactRefSequence,
    corrected: list[ArtifactRef] | None,
    entries: list[dict[str, object]],
) -> ArtifactRefSequence:
    inputs: dict[str, object] = {"items": items}
    if corrected is not None:
        inputs["corrected"] = ArtifactRefSequence.from_key(
            key=TEXT, item_refs=corrected
        )
    result = await NodeRuntime(
        materializer=InputMaterializer(), persister=OutputPersister()
    ).run_node(
        ApplyCorrectionsNode(),
        NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="corrections"),
        inputs,
        {"entries": entries},
        artifact_type_bindings={"T": TEXT},
    )
    assert isinstance(result, PersistedNodeOutput)
    output = result["items"]
    assert isinstance(output, ArtifactRefSequence)
    return output


def test_the_step_is_a_cached_list_step_with_hidden_entries() -> None:
    registry = PluginRegistry()
    registry.install(SEQUENCES)
    registry.freeze()
    registration = registry.node_registration("sequence.apply_corrections", 1)

    assert registration.title == "Corrections"
    assert registration.description == (
        "Your corrections from Review, applied to the list."
    )
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert registration.listed is False
    ports = ApplyCorrectionsNode.input_contract.ports
    assert ports["items"].title == "List"
    assert ports["items"].required is True
    assert ports["items"].shape is PortShape.MANY
    assert ports["corrected"].title == "Corrected items"
    assert ports["corrected"].required is False
    assert ports["corrected"].accepts == ports["items"].accepts
    output = ApplyCorrectionsNode.output_contract.ports["items"]
    assert output.title == "Checked list"
    assert output.produces == ports["items"].accepts
    entries = ApplyCorrectionsNode.config_contract.model.model_json_schema()[
        "properties"
    ]["entries"]
    assert entries["x-grafy-hidden"] is True


async def test_a_correction_replaces_exactly_the_page_it_was_made_for() -> None:
    pages = [_ref() for _ in range(3)]
    fixed = _ref()
    items = _list(pages, sources=["scan-1", "scan-2", "scan-3"])

    output = await _apply(
        items,
        [fixed],
        [{"source_id": "scan-2", "based_on": str(pages[1].artifact_id)}],
    )

    assert output.item_refs == [pages[0], fixed, pages[2]]
    # What a later step reads about the list is what the producer said about it.
    assert output.metadata == items.metadata
    assert output.ordered is items.ordered
    assert output.index_key == items.index_key


async def test_a_correction_stays_after_the_page_is_read_again() -> None:
    first_reading = [_ref() for _ in range(2)]
    fixed = _ref()
    entries: list[dict[str, object]] = [
        {"source_id": "scan-1", "based_on": str(first_reading[0].artifact_id)}
    ]
    second_reading = [_ref() for _ in range(2)]

    output = await _apply(
        _list(second_reading, sources=["scan-1", "scan-2"]), [fixed], entries
    )

    assert output.item_refs == [fixed, second_reading[1]]


async def test_a_correction_follows_its_page_when_the_list_is_reordered() -> None:
    pages = [_ref() for _ in range(3)]
    fixed = _ref()
    entries: list[dict[str, object]] = [
        {"source_id": "scan-1", "based_on": str(pages[0].artifact_id)}
    ]

    output = await _apply(
        _list([pages[2], pages[0], pages[1]], sources=["scan-3", "scan-1", "scan-2"]),
        [fixed],
        entries,
    )

    assert output.item_refs == [pages[2], fixed, pages[1]]


async def test_a_page_removed_from_the_list_takes_no_other_page() -> None:
    pages = [_ref() for _ in range(3)]
    fixed = _ref()
    entries: list[dict[str, object]] = [
        {"source_id": "scan-2", "based_on": str(pages[1].artifact_id)}
    ]

    output = await _apply(
        _list([pages[0], pages[2]], sources=["scan-1", "scan-3"]), [fixed], entries
    )

    assert output.item_refs == [pages[0], pages[2]]


async def test_a_list_without_source_ids_matches_the_reading_only() -> None:
    pages = [_ref() for _ in range(3)]
    fixed = _ref()
    entries: list[dict[str, object]] = [
        {"source_id": "scan-2", "based_on": str(pages[1].artifact_id)}
    ]

    corrected = await _apply(_list(pages), [fixed], entries)
    read_again = await _apply(_list([_ref() for _ in range(3)]), [fixed], entries)

    assert corrected.item_refs == [pages[0], fixed, pages[2]]
    # Without a source id, a new reading is not provably the same page: fail closed.
    assert fixed not in read_again.item_refs


async def test_an_entry_without_a_source_id_matches_its_reading() -> None:
    pages = [_ref() for _ in range(2)]
    fixed = _ref()

    output = await _apply(
        _list(pages, sources=["scan-1", "scan-2"]),
        [fixed],
        [{"source_id": None, "based_on": str(pages[1].artifact_id)}],
    )

    assert output.item_refs == [pages[0], fixed]


async def test_no_corrections_pass_the_list_through() -> None:
    pages = [_ref() for _ in range(2)]

    output = await _apply(_list(pages, sources=["a", "b"]), None, [])

    assert output.item_refs == pages


@pytest.mark.parametrize(
    ("corrected_count", "entry_count"),
    [(1, 0), (0, 1), (2, 1)],
)
async def test_entries_and_corrected_items_must_line_up(
    corrected_count: int, entry_count: int
) -> None:
    pages = [_ref() for _ in range(2)]
    corrected = [_ref() for _ in range(corrected_count)] if corrected_count else None
    entries: list[dict[str, object]] = [
        {"source_id": f"scan-{index}", "based_on": str(uuid4())}
        for index in range(entry_count)
    ]

    with pytest.raises(NodeRunError, match="Remove the corrections in Review"):
        await _apply(_list(pages, sources=["scan-0", "scan-1"]), corrected, entries)


async def test_two_corrections_for_one_page_are_refused() -> None:
    pages = [_ref() for _ in range(2)]
    entries: list[dict[str, object]] = [
        {"source_id": "scan-1", "based_on": str(pages[0].artifact_id)},
        {"source_id": "scan-1", "based_on": str(uuid4())},
    ]

    with pytest.raises(NodeRunError, match="same item"):
        await _apply(
            _list(pages, sources=["scan-1", "scan-2"]), [_ref(), _ref()], entries
        )


async def test_a_corrected_item_of_another_type_is_refused() -> None:
    pages = [_ref()]
    other = ArtifactRef.from_key(
        artifact_id=uuid4(), key=ArtifactTypeKey("example.image", 1)
    )

    with pytest.raises(MaterializationError, match="expected example.text@1"):
        await NodeRuntime(
            materializer=InputMaterializer(), persister=OutputPersister()
        ).run_node(
            ApplyCorrectionsNode(),
            NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="corrections"),
            {
                "items": _list(pages, sources=["scan-1"]),
                "corrected": ArtifactRefSequence.from_key(
                    key=ArtifactTypeKey("example.image", 1), item_refs=[other]
                ),
            },
            {"entries": [{"source_id": "scan-1", "based_on": str(uuid4())}]},
            artifact_type_bindings={"T": TEXT},
        )
