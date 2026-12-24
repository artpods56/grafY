"""YOLO26-Text word detection through the deployment's scoped LiteLLM route."""

from asyncio import AbstractEventLoop, Semaphore, get_running_loop
from base64 import b64encode
from io import BytesIO
from typing import Literal, Self, final, override
from weakref import WeakValueDictionary

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.contracts.ocr import (
    PixelPolygon,
    ServiceCacheIdentity,
    TextBoxDetector,
    TextRegion,
)
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    active_node_context,
    emit_node_progress,
)
from grafy_core.plugins import (
    NodeHttpEgressContract,
)
from grafy_core.providers.http import ProviderRequest, post_json
from PIL import Image
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    ValidationError,
    model_validator,
)

from grafy_plugin_ai.litellm_ocr.auth import API_KEY, LITELLM_ORIGIN
from grafy_plugin_ai.litellm_ocr.declaration import LITELLM_OCR
from grafy_plugin_ai.litellm_ocr.yolo_text_geometry import (
    clip_polygon_to_window,
    invert_rot45_points,
    invert_rot90_points,
    is_padding_only,
    merge_detections,
    rot45_ccw_image,
    rot45_request_scale,
    rot90_ccw_image,
)

YOLO_TEXT_URL = f"{LITELLM_ORIGIN}/v1/ocr/yolo-text/detect"
# Weights digest and the library that turns their output into boxes: either one
# changing changes answers, so both are part of the cache revision.
YOLO_TEXT_MODEL = (
    "yolo26m-text-aligned-silver@sha256:"
    "8cdfd61a878fa81fb82db9e0954aa2a42c01a96f375cdfbcc21a766508e1aa3f"
    ";ultralytics@8.4.216"
)
_MAX_RESPONSE_BYTES = 4 * 1024**2
_MAX_PNG_BYTES = 4 * 1024**2
_MAX_SIDE = 4096
_MAX_PIXELS = 4 * 1024**2
_MAX_IN_FLIGHT_WINDOWS = 2
_slots: WeakValueDictionary[AbstractEventLoop, Semaphore] = WeakValueDictionary()

InferencePasses = Literal["upright", "upright_90", "upright_90_45"]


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


def _encode_png(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _open_window_png(png: bytes, *, width: int, height: int) -> Image.Image:
    try:
        with Image.open(BytesIO(png)) as source:
            image = source.convert("RGB")
    except OSError as exc:
        raise UserFacingNodeError(
            "YOLO26-Text received a malformed window PNG"
        ) from exc
    if image.size != (width, height):
        raise UserFacingNodeError("YOLO26-Text window PNG does not match its size")
    return image


def _reject_oversized_image(png: bytes, *, width: int, height: int, label: str) -> None:
    if (
        len(png) > _MAX_PNG_BYTES
        or max(width, height) > _MAX_SIDE
        or width * height > _MAX_PIXELS
    ):
        raise UserFacingNodeError(f"The {label} exceeds YOLO26-Text's image limits")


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
        inference_passes: InferencePasses = "upright",
    ) -> None:
        self._api_key = api_key
        self._timeout_seconds = timeout_ms / 1_000
        self._attempts = max_retries + 1
        self._confidence = confidence
        self._scale = scale
        self._inference_passes = inference_passes
        # Cache key includes the pass mode; HTTP payloads stay confidence+scale only.
        self.request_options = {
            "confidence": confidence,
            "scale": scale,
            "inference_passes": inference_passes,
        }

    async def detect(self, png: bytes, *, width: int, height: int) -> list[TextRegion]:
        _reject_oversized_image(png, width=width, height=height, label="TIFF window")
        await emit_node_progress(active_node_context(), "Calling YOLO26-Text…")
        upright = await self._detect_image(
            png, width=width, height=height, scale=self._scale
        )
        if self._inference_passes == "upright":
            return upright

        window = _open_window_png(png, width=width, height=height)
        collected: list[tuple[list[tuple[float, float]], float | None]] = [
            (list(region.polygon), region.score) for region in upright
        ]

        rot90 = rot90_ccw_image(window)
        rot90_png = _encode_png(rot90)
        rot90_w, rot90_h = rot90.size
        _reject_oversized_image(
            rot90_png, width=rot90_w, height=rot90_h, label="rotated TIFF window"
        )
        await emit_node_progress(active_node_context(), "Calling YOLO26-Text (90°)…")
        for region in await self._detect_image(
            rot90_png, width=rot90_w, height=rot90_h, scale=self._scale
        ):
            local = invert_rot90_points(region.polygon, 1, height, width)
            collected.append(
                (clip_polygon_to_window(local, width, height), region.score)
            )

        if self._inference_passes == "upright_90_45":
            try:
                scale_45, canvas, _imgsz45 = rot45_request_scale(
                    width, height, self._scale
                )
            except (RuntimeError, ValueError) as exc:
                raise UserFacingNodeError(
                    "This TIFF window cannot run a 45° YOLO26-Text pass"
                ) from exc
            rotated, offset_x, offset_y = rot45_ccw_image(window, canvas)
            rot45_png = _encode_png(rotated)
            _reject_oversized_image(
                rot45_png, width=canvas, height=canvas, label="45° padded TIFF window"
            )
            await emit_node_progress(
                active_node_context(), "Calling YOLO26-Text (45°)…"
            )
            for region in await self._detect_image(
                rot45_png, width=canvas, height=canvas, scale=scale_45
            ):
                local = invert_rot45_points(region.polygon, canvas, offset_x, offset_y)
                if is_padding_only(local, width, height):
                    continue
                collected.append(
                    (clip_polygon_to_window(local, width, height), region.score)
                )

        return [
            TextRegion(polygon=polygon, score=score)
            for polygon, score in merge_detections(collected)
        ]

    async def _detect_image(
        self, png: bytes, *, width: int, height: int, scale: float
    ) -> list[TextRegion]:
        body = await post_json(
            ProviderRequest(
                service="YOLO26-Text",
                url=YOLO_TEXT_URL,
                payload={
                    "image_base64": b64encode(png).decode("ascii"),
                    "confidence": self._confidence,
                    "scale": scale,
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
    inference_passes: InferencePasses = Field(
        title="Inference passes",
        default="upright",
        description=(
            "Upright only matches the previous detector. Extra passes rotate each "
            "window, map boxes back, and keep the highest-scoring copy of overlaps. "
            "More passes raise recall for steep and diagonal lettering and also add "
            "false positives."
        ),
        json_schema_extra=field_ui(
            widget="segmented",
            enum_labels={
                "upright": "Upright only",
                "upright_90": "Upright + 90°",
                "upright_90_45": "Upright + 90° + 45°",
            },
        ),
    )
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
                inference_passes=config.inference_passes,
            )
        )
