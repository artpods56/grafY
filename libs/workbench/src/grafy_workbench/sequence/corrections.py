from typing import Annotated, Any, cast

from pydantic import BaseModel, ConfigDict, Field

from grafy_core.artifacts import (
    ArtifactRef,
    ArtifactRefSequence,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.nodes import Binds, RefSequence, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy

from grafy_workbench.sequence.declaration import SEQUENCES


class CorrectionEntry(BaseModel):
    """Which item one corrected artifact replaces.

    ``source_id`` names the item a mapped step read (``source_item_ids`` in the list's
    metadata) and stays applied when that step reads the item again. ``based_on`` is
    the reading that was corrected: Review compares it with the current reading, and it
    is the only key for a list that carries no source ids. The names never say
    ``artifact_id``: portable transfer drops config keys with that name.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    source_id: str | None = Field(default=None, min_length=1, max_length=64)
    based_on: str = Field(min_length=1, max_length=64)


class ApplyCorrectionsConfig(NodeConfig):
    entries: list[CorrectionEntry] = Field(
        default_factory=list,
        description="One entry per corrected item, in the order of Corrected items.",
        json_schema_extra=field_ui(hidden=True),
    )


class ApplyCorrectionsInput(NodeInput):
    items: Annotated[
        RefSequence[Any],
        Binds("T"),
        Field(title="List", description="The list your corrections apply to."),
    ]
    corrected: Annotated[
        RefSequence[Any] | None,
        Binds("T"),
        Field(
            title="Corrected items",
            description="The corrected items saved in Review.",
        ),
    ] = None


class ApplyCorrectionsOutput(NodeOutput):
    items: Annotated[
        RefSequence[Any],
        Binds("T"),
        Field(
            title="Checked list",
            description="The list with your corrections in place.",
        ),
    ]


def _source_item_ids(items: ArtifactRefSequence) -> list[str] | None:
    """The source item id of every item, or None when the list does not carry them."""

    raw = items.metadata.get("source_item_ids")
    if not isinstance(raw, list):
        return None
    values = cast(list[object], raw)
    if len(values) != len(items.item_refs):
        return None
    source_ids: list[str] = []
    for value in values:
        if not isinstance(value, str):
            return None
        source_ids.append(value)
    return source_ids


def _corrected_refs(
    entries: list[CorrectionEntry], corrected: ArtifactRefSequence | None
) -> list[ArtifactRef]:
    refs = [] if corrected is None else list(corrected.item_refs)
    if len(entries) != len(refs):
        raise UserFacingNodeError(
            f"This step holds {len(entries)} corrections but {len(refs)} corrected "
            "items. Remove the corrections in Review and save them again."
        )
    return refs


def _unique_keys(entries: list[CorrectionEntry]) -> None:
    seen: set[tuple[str, str]] = set()
    for entry in entries:
        key = (
            ("source", entry.source_id)
            if entry.source_id is not None
            else ("reading", entry.based_on)
        )
        if key in seen:
            raise UserFacingNodeError(
                "Two corrections are for the same item. Remove one of them in Review."
            )
        seen.add(key)


@SEQUENCES.function_node(
    operator_id="sequence.apply_corrections",
    version=1,
    title="Corrections",
    cache_policy=NodeCachePolicy.EXACT,
    # Review places this step after an explicit confirm; the step library does not.
    listed=False,
)
async def apply_corrections(
    config: ApplyCorrectionsConfig, inputs: ApplyCorrectionsInput
) -> ApplyCorrectionsOutput:
    """Your corrections from Review, applied to the list."""
    source = inputs.items
    corrected = _corrected_refs(config.entries, inputs.corrected)
    _unique_keys(config.entries)
    source_ids = _source_item_ids(source)

    by_source: dict[str, ArtifactRef] = {}
    by_reading: dict[str, ArtifactRef] = {}
    for entry, ref in zip(config.entries, corrected, strict=True):
        if entry.source_id is not None and source_ids is not None:
            by_source[entry.source_id] = ref
        else:
            by_reading[entry.based_on] = ref

    item_refs: list[ArtifactRef] = []
    for index, item in enumerate(source.item_refs):
        replacement = None
        if source_ids is not None:
            # Sticky: the item read from this source keeps its correction even after
            # the step read it again and the reading changed.
            replacement = by_source.get(source_ids[index])
        if replacement is None:
            replacement = by_reading.get(str(item.artifact_id))
        # An entry whose item is no longer in the list matches nothing here and is
        # left out: a correction never lands on another item.
        item_refs.append(item if replacement is None else replacement)

    return ApplyCorrectionsOutput(
        items=RefSequence[Any].model_validate(
            ArtifactRefSequence(
                artifact_type=source.artifact_type,
                schema_version=source.schema_version,
                item_refs=item_refs,
                ordered=source.ordered,
                index_key=source.index_key,
                metadata=dict(source.metadata),
            )
        )
    )


ApplyCorrectionsNode = SEQUENCES.nodes[-1].node_class
