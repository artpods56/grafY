from collections.abc import Sequence
from typing import final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.lineage import PortExplicitLineage
from grafy_core.nodes import Node, NodeExecutionContext
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import TiffRecognizedRegion, TiffRecognizedText
from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS

_NAME_LETTER_SHARE = 0.6


def filter_readings_with_indices(
    regions: Sequence[TiffRecognizedRegion],
    *,
    min_confidence: float = 0.4,
    min_letters: int = 3,
) -> tuple[list[TiffRecognizedRegion], list[tuple[int, int]]]:
    """Keep the readings that could be the name of a place.

    Also returns ``(output_index, source_index)`` pairs so callers can record
    which input region each kept reading came from.
    """
    kept: list[TiffRecognizedRegion] = []
    pairs: list[tuple[int, int]] = []
    for src_idx, region in enumerate(regions):
        reading = region.reading
        if reading is None:
            continue
        name = reading.text.strip()
        if not name:
            continue
        confidence = reading.confidence
        if confidence is not None and confidence < min_confidence:
            continue
        letters = 0
        nonspace = 0
        for character in name:
            if character.isalpha():
                letters += 1
            if not character.isspace():
                nonspace += 1
        if letters < min_letters:
            continue
        if letters / nonspace < _NAME_LETTER_SHARE:
            continue
        pairs.append((len(kept), src_idx))
        kept.append(region)
    return kept, pairs


def filter_readings(
    regions: Sequence[TiffRecognizedRegion],
    *,
    min_confidence: float = 0.4,
    min_letters: int = 3,
) -> list[TiffRecognizedRegion]:
    """Keep the readings that could be the name of a place."""
    kept, _pairs = filter_readings_with_indices(
        regions, min_confidence=min_confidence, min_letters=min_letters
    )
    return kept


class FilterReadingsConfig(NodeConfig):
    min_confidence: float = Field(
        title="Minimum confidence",
        default=0.4,
        ge=0,
        le=1,
        description=(
            "Drop a reading the recognizer is less sure about than this. A reading "
            "with no confidence keeps its place."
        ),
    )
    min_letters: int = Field(
        title="Minimum letters",
        default=3,
        ge=1,
        le=40,
        description="Drop a reading with fewer letters than this.",
    )


class FilterReadingsInput(NodeInput):
    text: TiffRecognizedText = Field(title="Recognized text")


class FilterReadingsOutput(NodeOutput):
    text: TiffRecognizedText = Field(title="Recognized text")


@MAP_TOPONYMS.node(
    operator_id="ocr.filter_tiff_readings",
    version=1,
    title="Filter recognized labels",
)
@final
class FilterReadingsNode(
    Node[FilterReadingsConfig, FilterReadingsInput, FilterReadingsOutput]
):
    """Drops readings that are not name-like."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: FilterReadingsConfig,
        inputs: FilterReadingsInput,
        /,
    ) -> FilterReadingsOutput:
        recognized = inputs.text
        regions, pairs = filter_readings_with_indices(
            recognized.regions,
            min_confidence=config.min_confidence,
            min_letters=config.min_letters,
        )
        context.record_lineage(
            "text",
            output_kind="region",
            mappings=[
                PortExplicitLineage(
                    input_port="text",
                    item_kind="region",
                    pairs=tuple(pairs),
                )
            ],
        )
        return FilterReadingsOutput(
            text=TiffRecognizedText(
                source=recognized.source,
                raster=recognized.raster,
                window=recognized.window,
                regions=regions,
            )
        )
