from typing import Literal, Self, final, override

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.ocr import TextBoxDetector, TiffPageOpener, TiffTextRegions
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.nodes.config_ui import field_ui, when_field_eq
from grafy_core.nodes.ports import Ref
from grafy_core.providers.cache import ProviderCache
from grafy_core.raster.transforms import VirtualRaster
from grafy_core.raster.window_inputs import ArtifactValueResolver
from pydantic import Field, model_validator

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS
from grafy_plugin_map_toponyms.detection.tiff_scan import detect_area
from grafy_plugin_map_toponyms.detection.window_input import resolve_window_input
from grafy_plugin_map_toponyms.detection.window_types import (
    READ_CONTEXT,
    READ_EDGE,
    DetectorGrid,
)

_AUTOMATIC = when_field_eq("strategy", "Automatic")


class DetectInWindowsConfig(NodeConfig):
    strategy: Literal["Automatic", "Single crop"] = Field(
        default="Automatic",
        title="Window strategy",
        json_schema_extra=field_ui(widget="segmented"),
    )
    window_size: int = Field(
        default=READ_EDGE,
        ge=256,
        le=2048,
        title="Window size (px)",
        description="Side of each source window, including both margins. Larger windows cover more of the map at the same inference resolution.",
        json_schema_extra=field_ui(advanced=True, visible_when=_AUTOMATIC),
    )
    context_margin: int = Field(
        default=READ_CONTEXT,
        ge=0,
        le=1023,
        title="Context margin (px)",
        description="Extra context on each side. Adjacent windows overlap by twice this margin. The step is the window size minus that overlap.",
        json_schema_extra=field_ui(advanced=True, visible_when=_AUTOMATIC),
    )

    @model_validator(mode="after")
    def _check_overlap(self) -> Self:
        if self.strategy == "Automatic" and 2 * self.context_margin >= self.window_size:
            raise ValueError("Context margin must be less than half the window size.")
        return self


class DetectTextOutput(NodeOutput):
    regions: TiffTextRegions = Field(title="Text regions")


class DetectWindowInput(NodeInput):
    window: Ref[TiffFile] | Ref[VirtualRaster] = Field(title="TIFF")
    detector: TextBoxDetector = Field(title="Detector")


@MAP_TOPONYMS.node(
    operator_id="ocr.detect_tiff_text",
    version=2,
    title="Detect text",
    factory=lambda context: DetectWindowNode(
        context.open_tiff_page,
        context.values.resolve if context.values is not None else None,
        cache=context.provider_cache,
        cache_ttl_seconds=context.provider_cache_ttl_seconds,
    ),
)
@final
class DetectWindowNode(
    Node[DetectInWindowsConfig, DetectWindowInput, DetectTextOutput]
):
    """Scan a selected window or the first page of a TIFF or virtual raster."""

    def __init__(
        self,
        open_page: TiffPageOpener | None,
        resolve_artifact: ArtifactValueResolver | None = None,
        *,
        cache: ProviderCache | None = None,
        cache_ttl_seconds: int = 30 * 24 * 60 * 60,
    ) -> None:
        self._open_page = open_page
        self._resolve_artifact = resolve_artifact
        self._cache = cache
        self._cache_ttl_seconds = cache_ttl_seconds

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: DetectInWindowsConfig,
        inputs: DetectWindowInput,
        /,
    ) -> DetectTextOutput:
        page, area, value, window = await resolve_window_input(
            self._open_page, self._resolve_artifact, context, inputs.window
        )
        regions = await detect_area(
            context,
            page,
            inputs.detector,
            area,
            single=config.strategy == "Single crop",
            grid=DetectorGrid(config.window_size, config.context_margin),
            cache=self._cache,
            cache_ttl_seconds=self._cache_ttl_seconds,
        )
        return DetectTextOutput(
            regions=TiffTextRegions(
                source=value.source,
                raster=Ref[VirtualRaster].model_validate(inputs.window.model_dump())
                if value.steps or value.masks
                else None,
                window=window,
                regions=regions,
            )
        )
