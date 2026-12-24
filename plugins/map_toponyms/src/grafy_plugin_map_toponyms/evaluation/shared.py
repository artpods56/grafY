"""Shared config and helpers for TIFF evaluation operators.

Registers no operator. Both `tiff_regions.py` and `tiff_ocr.py` import from
here so that editing one operator module never invalidates the other's digest.
"""

from grafy_core.artifacts import NodeConfig
from grafy_core.contracts.metrics import evaluation_item_key
from grafy_core.contracts.table import TableColumn, TableValueType
from grafy_core.nodes import UserFacingNodeError
from grafy_core.nodes.config_ui import field_ui
from pydantic import Field, StrictStr

from grafy_plugin_map_toponyms.contracts import TiffRecognizedText, TiffTextRegions


class EvalTiffRegionsConfig(NodeConfig):
    require_matching_window: bool = Field(
        default=True,
        title="Require matching source and window",
        json_schema_extra=field_ui(widget="switch"),
    )
    item_key: StrictStr = ""
    item_label: StrictStr | None = None


def item_identity(
    config: EvalTiffRegionsConfig,
    index: int | None,
    predicted: TiffTextRegions | TiffRecognizedText,
    reference: TiffTextRegions | TiffRecognizedText,
) -> tuple[str, str]:
    w = reference.window
    if config.require_matching_window and (
        predicted.source.artifact_id != reference.source.artifact_id
        or predicted.window != w
    ):
        raise UserFacingNodeError(
            "Predicted and reference regions must have the same source TIFF and pixel window."
        )
    return (
        evaluation_item_key(
            config.item_key,
            index,
            f"{reference.source.artifact_id}:p{w.page}:{w.col},{w.row},{w.width},{w.height}",
        ),
        config.item_label
        if config.item_label is not None
        else f"p{w.page} ({w.col},{w.row} {w.width}x{w.height})",
    )


def result_columns(schema: dict[str, TableValueType]) -> list[TableColumn]:
    return [
        TableColumn(
            id=k,
            title=k.replace("_", " ").capitalize(),
            value_type=v,
            identity_hint="ordinal" if k in {"pred_index", "gold_index"} else None,
        )
        for k, v in schema.items()
    ]
