"""Shared configuration and output for map layer operators."""

from typing import Annotated

from grafy_core.artifacts import NodeConfig, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.spatial.contracts import GeoMapLayer
from pydantic import Field, StrictInt, StrictStr, field_validator


class CommonLayerConfig(NodeConfig):
    title: StrictStr = Field(min_length=1, max_length=1_024)
    visible: bool = Field(default=True, json_schema_extra=field_ui(widget="switch"))
    opacity: float = Field(
        default=1.0, ge=0.0, le=1.0, json_schema_extra=field_ui(widget="slider")
    )
    min_zoom: StrictInt = Field(
        default=0, ge=0, le=24, json_schema_extra=field_ui(advanced=True)
    )
    max_zoom: StrictInt = Field(
        default=22, ge=0, le=24, json_schema_extra=field_ui(advanced=True)
    )

    @field_validator("title")
    @classmethod
    def validate_title(cls, value: str) -> str:
        if value != value.strip():
            raise ValueError("title must not have surrounding whitespace")
        return value


class MapLayerOutput(NodeOutput):
    layer: Annotated[
        GeoMapLayer,
        Field(description="Lightweight map layer."),
    ]
