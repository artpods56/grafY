"""Polygon detection on historical maps via the IHPAN MapText service."""

from asyncio import AbstractEventLoop, Semaphore, get_running_loop, to_thread
from base64 import b64encode
from typing import Annotated, Literal, final, override
from weakref import WeakValueDictionary

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.ocr import (
    PixelPolygon,
    PixelPolyline,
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
from grafy_core.nodes.config_ui import field_ui, validate_config_ui_schema
from grafy_core.plugins import NodeHttpEgressContract
from grafy_core.providers.http import ProviderRequest, post_json
from grafy_core.raster.codec import decode_transform_png, encode_transform_png
from grafy_core.raster.polygons import (
    polygon_exterior,
    sanitize_polygon,
    valid_centerline,
)
from PIL import ImageChops
from pydantic import BaseModel, ConfigDict, Field, SecretStr, ValidationError
from shapely import Polygon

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
        json_schema_extra=field_ui(
            widget="segmented",
            enum_labels={
                "736": "736 px",
                "1024": "1024 px",
                "1280": "1280 px",
                "1536": "1536 px",
            },
        ),
    )
    autocontrast: bool = Field(
        default=True,
        title="Auto contrast (2%)",
        description="Stretch the tile histogram before detection. Disable for preprocessed maps. OCR still uses the input raster.",
        json_schema_extra=field_ui(widget="switch"),
    )
    timeout_ms: int = Field(
        default=120_000,
        ge=1_000,
        le=900_000,
        title="Time limit (ms)",
        json_schema_extra=field_ui(advanced=True),
    )
    max_retries: int = Field(
        default=2,
        ge=0,
        le=5,
        title="Max retries",
        json_schema_extra=field_ui(advanced=True),
    )


_MAPTEXT_UI_ERRORS = validate_config_ui_schema(
    MapTextConfig.model_json_schema(), input_ports=set()
)
if _MAPTEXT_UI_ERRORS:
    _rendered = "; ".join(_MAPTEXT_UI_ERRORS)
    raise RuntimeError(f"MapTextConfig UI schema is invalid: {_rendered}")


class MapTextResponse(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)

    width: int = Field(gt=0)
    height: int = Field(gt=0)
    model: str
    polygons: list[PixelPolygon]
    scores: list[Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]]


def _maptext_centerline(polygon: PixelPolygon) -> PixelPolyline | None:
    # The pinned Rumsey boundary head returns 25 top stations followed by
    # the bottom stations in reverse order. Repair can destroy this pairing.
    if len(polygon) != 50:
        return None
    points = [
        ((x + u) / 2, (y + v) / 2)
        for (x, y), (u, v) in zip(polygon[:25], reversed(polygon[25:]), strict=True)
    ]
    return points if valid_centerline(Polygon(polygon), points) else None


def _clean_polygon(polygon: PixelPolygon) -> PixelPolygon | None:
    """Keep valid positive-area polygons verbatim and repair self-intersections."""
    raw = Polygon(polygon)
    if raw.is_valid and raw.area > 0.0:
        return polygon
    repaired = sanitize_polygon(polygon)
    if repaired is None:
        return None
    return polygon_exterior(repaired)


_PNG_LIMIT = 4 * 1024**2


def _compact_tile(png: bytes, width: int, height: int) -> bytes:
    # MapText composites alpha over white. A grayscale virtual raster can
    # still arrive as RGBA, costing four channels for a single intensity.
    image = decode_transform_png(png, width=width, height=height)
    if image.mode == "RGB":
        red, green, blue = image.split()
        if (
            ImageChops.difference(red, green).getbbox() is None
            and ImageChops.difference(red, blue).getbbox() is None
        ):
            image = red
    compact = encode_transform_png(image, width=width, height=height)
    if len(compact) > _PNG_LIMIT:
        raise UserFacingNodeError(
            "MapText accepts PNGs up to 4 MiB. Reduce Window size in Detect text "
            "or convert the detector input to grayscale with Preprocess image."
        )
    return compact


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
            "maptext.ai-test-ihpan", MAPTEXT_MODEL + ";geometry@2", dict(self._options)
        )

    async def detect(self, png: bytes, *, width: int, height: int) -> list[TextRegion]:
        if max(width, height) > 4096 or width * height > 2048**2:
            raise UserFacingNodeError(
                "The TIFF window exceeds MapText's image limits. Use Automatic scanning."
            )
        if len(png) > _PNG_LIMIT:
            png = await to_thread(_compact_tile, png, width, height)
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
        # A dense response must fit both the wire budget and the geometry budget.
        if sum(map(len, result.polygons)) > 51200 or any(
            len(p) > 512 for p in result.polygons
        ):
            raise UserFacingNodeError(
                "MapText returned too many vertices. Use a smaller window."
            )
        regions: list[TextRegion] = []
        for polygon, score in zip(result.polygons, result.scores, strict=True):
            if any(x > width or y > height for x, y in polygon):
                raise UserFacingNodeError(
                    "MapText returned coordinates outside the window"
                )
            cleaned = _clean_polygon(polygon)
            if cleaned is None:
                continue
            axis = _maptext_centerline(polygon) if cleaned is polygon else None
            regions.append(TextRegion(polygon=cleaned, centerline=axis, score=score))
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
