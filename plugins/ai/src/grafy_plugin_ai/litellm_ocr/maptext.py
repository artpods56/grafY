"""Polygon detection on historical maps via the IHPAN MapText service."""

from asyncio import AbstractEventLoop, Semaphore, get_running_loop
from base64 import b64encode
from typing import Annotated, Literal, final, override
from weakref import WeakValueDictionary

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.ocr import (
    PixelPolygon,
    ServiceCacheIdentity,
    TextBoxDetector,
    TextRegion,
)
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
    active_node_context,
    emit_node_progress,
)
from grafy_core.plugins import NodeHttpEgressContract
from grafy_core.providers.http import ProviderRequest, post_json
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError

from grafy_plugin_ai.litellm_ocr.auth import API_KEY, LITELLM_ORIGIN
from grafy_plugin_ai.litellm_ocr.declaration import LITELLM_OCR

MAPTEXT_URL = f"{LITELLM_ORIGIN}/v1/ocr/maptext/detect"
MAPTEXT_MODEL = (
    "maptext-vitaev2s-rumsey@sha256:"
    "73c6401b7f40f5a10e42f3077ddfd76b2f5a5fc46897153453d05aeba2c9a193"
    ";inference@1"
)
_slots: WeakValueDictionary[AbstractEventLoop, Semaphore] = WeakValueDictionary()


def _detector_slot() -> Semaphore:
    # Let the service decode the next tile while the GPU processes this one.
    return _slots.setdefault(get_running_loop(), Semaphore(2))


class MapTextConfig(NodeConfig):
    confidence: float = Field(
        default=0.4,
        ge=0.01,
        le=1,
        title="Detection threshold",
        description="Raise to reject weaker detections on hachures and symbols.",
    )
    resolution: Literal[736, 1024, 1280, 1536] = Field(
        default=1536,
        title="Inference resolution",
        description="Long edge in pixels. The detector preserves the aspect ratio.",
    )
    autocontrast: bool = Field(
        default=True,
        title="Auto contrast (2%)",
        description="Stretch the tile histogram before detection. Disable for preprocessed maps. OCR still uses the input raster.",
    )
    timeout_ms: int = Field(
        default=120_000,
        ge=1_000,
        le=900_000,
        title="Time limit (ms)",
        json_schema_extra={"x-grafy-advanced": True},
    )
    max_retries: int = Field(
        default=2,
        ge=0,
        le=5,
        title="Max retries",
        json_schema_extra={"x-grafy-advanced": True},
    )


class MapTextResponse(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    width: int = Field(gt=0)
    height: int = Field(gt=0)
    model: str
    polygons: list[PixelPolygon] = Field(max_length=300)
    scores: list[Annotated[float, Field(ge=0, le=1)]] = Field(max_length=300)


@final
class MapTextDetector(TextBoxDetector):
    def __init__(self, api_key: SecretStr, config: MapTextConfig) -> None:
        self._api_key = api_key
        self._timeout_seconds = config.timeout_ms / 1000
        self._attempts = config.max_retries + 1
        self._options = {
            "confidence": config.confidence,
            "resolution": config.resolution,
            "autocontrast": config.autocontrast,
        }

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity(
            "maptext.ai-test-ihpan", MAPTEXT_MODEL, dict(self._options)
        )

    async def detect(self, png: bytes, *, width: int, height: int) -> list[TextRegion]:
        if (
            len(png) > 4 * 1024**2
            or max(width, height) > 4096
            or width * height > 2048**2
        ):
            raise UserFacingNodeError(
                "The TIFF window exceeds MapText's image limits. Use Automatic scanning."
            )
        await emit_node_progress(active_node_context(), "Calling MapText…")
        body = await post_json(
            ProviderRequest(
                service="MapText",
                url=MAPTEXT_URL,
                payload={
                    "image_base64": b64encode(png).decode("ascii"),
                    **self._options,
                },
                api_key=self._api_key,
                attempts=self._attempts,
                timeout_seconds=self._timeout_seconds,
                max_response_bytes=4 * 1024**2,
                slot=_detector_slot,
            )
        )
        try:
            result = MapTextResponse.model_validate_json(body)
        except ValidationError as exc:
            raise UserFacingNodeError("MapText returned invalid text regions") from exc
        if result.model != MAPTEXT_MODEL:
            raise UserFacingNodeError("MapText returned an unexpected model revision")
        if (result.width, result.height) != (width, height):
            raise UserFacingNodeError("MapText returned different image dimensions")
        if len(result.polygons) != len(result.scores):
            raise UserFacingNodeError("MapText returned mismatched scores")
        regions: list[TextRegion] = []
        for polygon, score in zip(result.polygons, result.scores, strict=True):
            if any(x > width or y > height for x, y in polygon):
                raise UserFacingNodeError(
                    "MapText returned coordinates outside the window"
                )
            regions.append(TextRegion(polygon=polygon, score=score))
        return regions


class MapTextInput(NodeInput):
    pass


class MapTextOutput(NodeOutput):
    detector: MapTextDetector = Field(title="Text detector")


@LITELLM_OCR.node(
    operator_id="ocr.maptext_provider",
    version=1,
    title="MapText text detector",
    required_capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
    http_egress=NodeHttpEgressContract(fixed_destinations=(LITELLM_ORIGIN,)),
    secret_inputs=(API_KEY,),
)
@final
class MapTextProviderNode(Node[MapTextConfig, MapTextInput, MapTextOutput]):
    """Locate curved and straight map labels with MapText (ViTAEv2-S, Rumsey)."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: MapTextConfig,
        _inputs: MapTextInput,
        /,
    ) -> MapTextOutput:
        return MapTextOutput(
            detector=MapTextDetector(
                await context.secrets.require(API_KEY.name), config
            )
        )
