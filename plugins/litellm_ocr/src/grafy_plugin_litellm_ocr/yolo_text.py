"""YOLO26-Text word detection through the deployment's scoped LiteLLM route."""

from asyncio import AbstractEventLoop, Semaphore, get_running_loop
from base64 import b64encode
from typing import Self, final, override
from weakref import WeakValueDictionary

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.ocr import (
    PixelPolygon,
    ServiceCacheIdentity,
    TextBoxDetector,
    TextRegion,
)
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.node_context import UserFacingNodeError
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    active_node_context,
    emit_node_progress,
)
from grafy_core.plugins import (
    NodeHttpEgressContract,
)
from grafy_core.provider_http import ProviderRequest, post_json
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    ValidationError,
    model_validator,
)

from grafy_plugin_litellm_ocr.auth import API_KEY, LITELLM_ORIGIN
from grafy_plugin_litellm_ocr.declaration import LITELLM_OCR

YOLO_TEXT_URL = f"{LITELLM_ORIGIN}/v1/ocr/yolo-text/detect"
# Weights digest and the library that turns their output into boxes: either one
# changing changes answers, so both are part of the cache revision.
YOLO_TEXT_MODEL = (
    "yolo26x-text@sha256:"
    "0188cafce4a221539a18232970fce8d668155d7458bd3fc3400c36c2f607d6c6"
    ";ultralytics@8.4.216"
)
_MAX_RESPONSE_BYTES = 4 * 1024**2
_MAX_IN_FLIGHT_WINDOWS = 2
_slots: WeakValueDictionary[AbstractEventLoop, Semaphore] = WeakValueDictionary()


def _detector_slot() -> Semaphore:
    """Keep at most two YOLO26 windows in flight per event loop.

    The YOLO26 service runs a 2-worker prepare pool ahead of a 1-worker GPU
    inference pool and returns HTTP 429 once its pending queue fills. Bounding
    in-flight requests here keeps the GPU fed without triggering 429s when many
    sheets scan in parallel.
    """
    loop = get_running_loop()
    slot = _slots.get(loop)
    if slot is None:
        slot = Semaphore(_MAX_IN_FLIGHT_WINDOWS)
        _slots[loop] = slot
    return slot


class YoloTextResponse(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    width: int = Field(gt=0)
    height: int = Field(gt=0)
    model: str
    polygons: list[PixelPolygon]
    scores: list[float] = Field(description="One detection score per polygon.")

    @model_validator(mode="after")
    def _score_every_polygon(self) -> Self:
        if len(self.scores) != len(self.polygons):
            raise ValueError("Expected one score per polygon")
        return self


@final
class YoloTextDetector(TextBoxDetector):
    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity(
            "yolo-text.ai-test-ihpan", YOLO_TEXT_MODEL, dict(self.request_options)
        )

    def __init__(
        self,
        api_key: SecretStr,
        *,
        timeout_ms: int,
        max_retries: int,
        confidence: float,
        scale: float,
    ) -> None:
        self._api_key = api_key
        self._timeout_seconds = timeout_ms / 1_000
        self._attempts = max_retries + 1
        self.request_options = {"confidence": confidence, "scale": scale}

    async def detect(self, png: bytes, *, width: int, height: int) -> list[TextRegion]:
        if (
            len(png) > 4 * 1024**2
            or max(width, height) > 4096
            or width * height > 2048**2
        ):
            raise UserFacingNodeError(
                "The TIFF window exceeds YOLO26-Text's image limits"
            )
        await emit_node_progress(active_node_context(), "Calling YOLO26-Text…")
        body = await post_json(
            ProviderRequest(
                service="YOLO26-Text",
                url=YOLO_TEXT_URL,
                payload={
                    "image_base64": b64encode(png).decode("ascii"),
                    **self.request_options,
                },
                api_key=self._api_key,
                attempts=self._attempts,
                timeout_seconds=self._timeout_seconds,
                max_response_bytes=_MAX_RESPONSE_BYTES,
                slot=_detector_slot,
            )
        )
        try:
            result = YoloTextResponse.model_validate_json(body)
        except ValidationError as exc:
            raise UserFacingNodeError(
                "YOLO26-Text returned invalid text regions"
            ) from exc
        if (result.width, result.height) != (width, height):
            raise UserFacingNodeError("YOLO26-Text returned different image dimensions")
        if result.model != YOLO_TEXT_MODEL:
            raise UserFacingNodeError(
                "YOLO26-Text returned an unexpected model revision"
            )
        return [
            TextRegion(polygon=polygon, score=score)
            for polygon, score in zip(result.polygons, result.scores, strict=True)
        ]


class YoloTextInput(NodeInput):
    pass


class YoloTextConfig(NodeConfig):
    timeout_ms: int = Field(
        title="Time limit (ms)",
        json_schema_extra={"x-grafy-advanced": True},
        default=120_000,
        ge=1_000,
        le=900_000,
        description=(
            "Maximum YOLO26-Text request time in milliseconds. A page scan shares "
            "the provider, so a window waits for the windows ahead of it."
        ),
    )
    max_retries: int = Field(
        title="Max retries",
        json_schema_extra={"x-grafy-advanced": True},
        default=2,
        ge=0,
        le=5,
        description=(
            "Additional attempts after a timeout, connection failure, or retryable "
            "HTTP status. Localizing a window twice returns the same polygons, so a "
            "retry costs provider time and changes nothing else."
        ),
    )
    confidence: float = Field(
        title="Confidence threshold",
        json_schema_extra={"x-grafy-advanced": True},
        default=0.1,
        ge=0.01,
        le=1,
        description=(
            "Drop any detected word scored below this. Raising it removes boxes "
            "drawn around map symbols and also loses faint or spaced-out lettering."
        ),
    )
    scale: float = Field(
        title="Image scale",
        json_schema_extra={"x-grafy-advanced": True},
        default=0.5,
        ge=0.1,
        le=2,
        description=(
            "Size of the window the model looks at, relative to the scan. Large "
            "hand lettering is found better when shrunk; small print needs a value "
            "near 1."
        ),
    )


class YoloTextOutput(NodeOutput):
    detector: YoloTextDetector = Field(title="Text detector")


@LITELLM_OCR.node(
    operator_id="ocr.yolo26_text_provider",
    version=1,
    title="YOLO26 text detector",
    required_capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
    http_egress=NodeHttpEgressContract(fixed_destinations=(LITELLM_ORIGIN,)),
    secret_inputs=(API_KEY,),
)
@final
class YoloTextProviderNode(Node[YoloTextConfig, YoloTextInput, YoloTextOutput]):
    """Provide a YOLO26-Text word detector."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: YoloTextConfig,
        _inputs: YoloTextInput,
        /,
    ) -> YoloTextOutput:
        return YoloTextOutput(
            detector=YoloTextDetector(
                await context.secrets.require(API_KEY.name),
                timeout_ms=config.timeout_ms,
                max_retries=config.max_retries,
                confidence=config.confidence,
                scale=config.scale,
            )
        )
