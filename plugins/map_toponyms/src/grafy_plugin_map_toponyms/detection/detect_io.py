from typing import Literal

from grafy_core.artifacts import NodeConfig, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from pydantic import Field

from grafy_plugin_map_toponyms.contracts import TiffTextRegions


class DetectInWindowsConfig(NodeConfig):
    strategy: Literal["Automatic", "Single crop"] = Field(
        default="Automatic",
        title="Window strategy",
        json_schema_extra=field_ui(widget="segmented"),
    )


class DetectTextOutput(NodeOutput):
    regions: TiffTextRegions = Field(title="Text regions")
