"""Composable lazy image preprocessing for TIFF detector windows."""

from io import BytesIO
from typing import Annotated, Any, Literal, Self, cast, final, override

from grafy_core.artifacts import (
    ArtifactPreviewKind,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.config_ui import (
    field_ui,
    validate_config_ui_schema,
    when_all,
    when_field_eq,
    when_field_truthy,
)
from grafy_core.node_context import UserFacingNodeError
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeCachePolicy
from grafy_core.runtime.artifact_values import inline_model_artifact
from PIL import Image, ImageFilter, ImageMath, ImageOps
from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from grafy_plugin_map_toponyms.declaration import MAP_TOPONYMS

_PIPELINE_CACHE_VERSION = 1
_MAX_PIPELINE_STEPS = 16

_COLOR = "Color"
_BACKGROUND = "Background Normalization"
_CONTRAST = "Contrast & Tone"
_FILTERING = "Filtering"

WindowPreprocessPreset = Literal["historical_engraving", "auto_contrast", "custom"]
_IS_CUSTOM = when_field_eq("preset", "custom")


class GrayscaleStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["grayscale"] = "grayscale"


class NormalizeBackgroundStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["normalize_background"] = "normalize_background"
    radius_px: int = Field(default=25, ge=3, le=128)
    target_background: int = Field(default=235, ge=180, le=255)


class ContrastStretchStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["contrast_stretch"] = "contrast_stretch"
    black_point: int = Field(default=40, ge=0, le=254)
    white_point: int = Field(default=195, ge=1, le=255)
    gamma: float = Field(default=1.0, ge=0.2, le=5.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _ordered_points(self) -> Self:
        if self.black_point >= self.white_point:
            raise ValueError("black_point must be smaller than white_point")
        return self


class AutoContrastStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["autocontrast"] = "autocontrast"
    cutoff_percent: float = Field(default=2.0, ge=0.0, le=20.0, allow_inf_nan=False)


class MedianDenoiseStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["median_denoise"] = "median_denoise"
    size: Literal[3, 5] = 3


class UnsharpMaskStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["unsharp_mask"] = "unsharp_mask"
    radius: float = Field(default=1.5, ge=0.1, le=10.0, allow_inf_nan=False)
    percent: int = Field(default=150, ge=1, le=500)
    threshold: int = Field(default=3, ge=0, le=50)


type WindowPreprocessStep = Annotated[
    GrayscaleStep
    | NormalizeBackgroundStep
    | ContrastStretchStep
    | AutoContrastStep
    | MedianDenoiseStep
    | UnsharpMaskStep,
    Field(discriminator="kind"),
]


class WindowPreprocessPipeline(BaseModel):
    """Ordered sequence of pixel-preserving transforms applied lazily per TIFF window."""

    model_config = ConfigDict(extra="forbid")

    steps: list[WindowPreprocessStep] = Field(
        default_factory=list, max_length=_MAX_PIPELINE_STEPS
    )

    def cache_payload(self) -> JsonValue | None:
        if not self.steps:
            return None
        return cast(
            JsonValue,
            {
                "version": _PIPELINE_CACHE_VERSION,
                "steps": [step.model_dump(mode="json") for step in self.steps],
            },
        )


MAP_TOPONYMS.register(
    inline_model_artifact(
        ArtifactTypeSpec(
            key=ArtifactTypeKey("ocr.window_preprocess_pipeline", 1),
            title="TIFF window preprocessing pipeline",
            payload_schema=cast(
                JsonObject, WindowPreprocessPipeline.model_json_schema()
            ),
            preview_kind=ArtifactPreviewKind.TEXT,
        ),
        WindowPreprocessPipeline,
    )
)


def _scale_16bit_to_8bit(value: Any) -> Any:
    return value * (1.0 / 256.0)


def _decode_window_image(png: bytes, *, width: int, height: int) -> Image.Image:
    try:
        with Image.open(BytesIO(png)) as opened:
            if getattr(opened, "is_animated", False):
                raise UserFacingNodeError(
                    "Window preprocessor expects a single-frame PNG"
                )
            if opened.size != (width, height):
                raise UserFacingNodeError(
                    "Window PNG dimensions do not match the requested TIFF window"
                )
            if "A" in opened.getbands() or "transparency" in opened.info:
                rgba = opened.convert("RGBA")
                white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                return Image.alpha_composite(white, rgba).convert("RGB")
            if opened.mode == "I;16":
                gray_8bit = opened.point(_scale_16bit_to_8bit).convert("L")
                return gray_8bit.convert("RGB")
            if opened.mode in ("L", "RGB"):
                return opened.copy()
            return opened.convert("RGB")
    except UserFacingNodeError:
        raise
    except OSError as exc:
        raise UserFacingNodeError(
            "Window preprocessor received a malformed PNG"
        ) from exc


def _normalize_channel(
    channel: Image.Image, *, radius_px: int, target_background: int
) -> Image.Image:
    background = channel.filter(ImageFilter.BoxBlur(radius_px))
    target = float(target_background)

    def _divide(args: dict[str, Any]) -> Any:
        foreground = args["float"](args["a"])
        local_bg = args["max"](args["float"](args["b"]), 1.0)
        scaled = foreground / local_bg * target
        clamped = args["min"](args["max"](scaled, 0.0), 255.0)
        return args["convert"](clamped, "L")

    return cast(
        Image.Image,
        ImageMath.lambda_eval(_divide, a=channel, b=background),
    )


def _apply_normalize_background(
    image: Image.Image, step: NormalizeBackgroundStep
) -> Image.Image:
    if image.mode == "L":
        return _normalize_channel(
            image,
            radius_px=step.radius_px,
            target_background=step.target_background,
        )
    rgb = image.convert("RGB")
    channels = [
        _normalize_channel(
            band,
            radius_px=step.radius_px,
            target_background=step.target_background,
        )
        for band in rgb.split()
    ]
    return Image.merge("RGB", tuple(channels))


def _contrast_lut(
    *, black_point: int, white_point: int, gamma: float
) -> list[int]:
    span = float(white_point - black_point)
    inv_gamma = 1.0 / gamma
    table: list[int] = []
    for raw in range(256):
        normalized = (raw - black_point) / span
        if normalized <= 0.0:
            table.append(0)
        elif normalized >= 1.0:
            table.append(255)
        else:
            adjusted = normalized**inv_gamma
            table.append(max(0, min(255, int(adjusted * 255.0))))
    return table


def _apply_step(image: Image.Image, step: WindowPreprocessStep) -> Image.Image:
    if isinstance(step, GrayscaleStep):
        return ImageOps.grayscale(image)
    if isinstance(step, NormalizeBackgroundStep):
        return _apply_normalize_background(image, step)
    if isinstance(step, ContrastStretchStep):
        lut = _contrast_lut(
            black_point=step.black_point,
            white_point=step.white_point,
            gamma=step.gamma,
        )
        if image.mode == "L":
            return image.point(lut)
        return image.convert("RGB").point(lut * 3)
    if isinstance(step, AutoContrastStep):
        return ImageOps.autocontrast(image, cutoff=step.cutoff_percent)
    if isinstance(step, MedianDenoiseStep):
        return image.filter(ImageFilter.MedianFilter(size=step.size))
    return image.filter(
        ImageFilter.UnsharpMask(
            radius=step.radius,
            percent=step.percent,
            threshold=step.threshold,
        )
    )


def apply_window_preprocess(
    png: bytes,
    pipeline: WindowPreprocessPipeline | None,
    *,
    width: int,
    height: int,
) -> bytes:
    """Apply an ordered preprocessing pipeline to one TIFF window PNG.

    Returns the original bytes unchanged when ``pipeline`` is None or empty.
    Always preserves the exact ``(width, height)`` pixel geometry.
    """

    if pipeline is None or not pipeline.steps:
        return png
    image = _decode_window_image(png, width=width, height=height)
    for step in pipeline.steps:
        image = _apply_step(image, step)
    if image.size != (width, height):
        raise UserFacingNodeError(
            "Window preprocessor changed the window dimensions"
        )
    output = image.convert("RGB") if image.mode != "RGB" else image
    buffer = BytesIO()
    output.save(buffer, format="PNG")
    return buffer.getvalue()


class WindowPreprocessorConfig(NodeConfig):
    preset: WindowPreprocessPreset = Field(
        default="historical_engraving",
        title="Preset",
        description=(
            "Historical engraving flattens uneven paper tone and lifts lettering out "
            "of dense monochrome hachures. Auto-contrast stretches intensity without "
            "flattening the background. Custom exposes individual stages."
        ),
        json_schema_extra=field_ui(
            widget="segmented",
            enum_labels={
                "historical_engraving": "Historical engraving",
                "auto_contrast": "Auto-contrast",
                "custom": "Custom",
            },
        ),
    )

    grayscale: bool = Field(
        default=True,
        title="Convert to grayscale",
        json_schema_extra=field_ui(
            group=_COLOR, widget="switch", visible_when=_IS_CUSTOM
        ),
    )

    normalize_background: bool = Field(
        default=True,
        title="Normalize local background",
        description=(
            "Divides each pixel by its local blurred background so shadowed sheet "
            "halves and uneven scans get uniform brightness."
        ),
        json_schema_extra=field_ui(
            group=_BACKGROUND, widget="switch", visible_when=_IS_CUSTOM
        ),
    )
    background_radius_px: int = Field(
        default=25,
        ge=3,
        le=128,
        title="Background blur radius (px)",
        json_schema_extra=field_ui(
            group=_BACKGROUND,
            visible_when=when_all(
                _IS_CUSTOM, when_field_truthy("normalize_background")
            ),
        ),
    )
    target_background: int = Field(
        default=235,
        ge=180,
        le=255,
        title="Target paper brightness",
        json_schema_extra=field_ui(
            advanced=True,
            visible_when=when_all(
                _IS_CUSTOM, when_field_truthy("normalize_background")
            ),
        ),
    )

    contrast_stretch: bool = Field(
        default=True,
        title="Contrast stretch",
        description=(
            "Maps intensities below black point to black and above white point to "
            "white so light stippling fades while dark ink stays crisp."
        ),
        json_schema_extra=field_ui(
            group=_CONTRAST, widget="switch", visible_when=_IS_CUSTOM
        ),
    )
    black_point: int = Field(
        default=40,
        ge=0,
        le=254,
        title="Black point (0–254)",
        json_schema_extra=field_ui(
            group=_CONTRAST,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("contrast_stretch")),
        ),
    )
    white_point: int = Field(
        default=195,
        ge=1,
        le=255,
        title="White point (1–255)",
        json_schema_extra=field_ui(
            group=_CONTRAST,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("contrast_stretch")),
        ),
    )
    gamma: float = Field(
        default=1.0,
        ge=0.2,
        le=5.0,
        allow_inf_nan=False,
        title="Gamma",
        json_schema_extra=field_ui(
            advanced=True,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("contrast_stretch")),
        ),
    )

    auto_contrast: bool = Field(
        default=False,
        title="Auto-contrast",
        json_schema_extra=field_ui(
            group=_CONTRAST, widget="switch", visible_when=_IS_CUSTOM
        ),
    )
    cutoff_percent: float = Field(
        default=2.0,
        ge=0.0,
        le=20.0,
        allow_inf_nan=False,
        title="Auto-contrast cutoff (%)",
        json_schema_extra=field_ui(
            group=_CONTRAST,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("auto_contrast")),
        ),
    )

    median_denoise: bool = Field(
        default=False,
        title="Median denoise",
        description="Removes isolated 1 px speckles; can soften thin serifs.",
        json_schema_extra=field_ui(
            group=_FILTERING,
            widget="switch",
            advanced=True,
            visible_when=_IS_CUSTOM,
        ),
    )
    median_size: Literal[3, 5] = Field(
        default=3,
        title="Median kernel size",
        json_schema_extra=field_ui(
            group=_FILTERING,
            widget="segmented",
            enum_labels={"3": "3×3", "5": "5×5"},
            advanced=True,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("median_denoise")),
        ),
    )
    unsharp_mask: bool = Field(
        default=False,
        title="Unsharp mask",
        description="Enhances edges; can amplify map stippling on engraved scans.",
        json_schema_extra=field_ui(
            group=_FILTERING,
            widget="switch",
            advanced=True,
            visible_when=_IS_CUSTOM,
        ),
    )
    unsharp_radius: float = Field(
        default=1.5,
        ge=0.1,
        le=10.0,
        allow_inf_nan=False,
        title="Unsharp radius (px)",
        json_schema_extra=field_ui(
            group=_FILTERING,
            advanced=True,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("unsharp_mask")),
        ),
    )
    unsharp_percent: int = Field(
        default=150,
        ge=1,
        le=500,
        title="Unsharp strength (%)",
        json_schema_extra=field_ui(
            group=_FILTERING,
            advanced=True,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("unsharp_mask")),
        ),
    )
    unsharp_threshold: int = Field(
        default=3,
        ge=0,
        le=50,
        title="Unsharp threshold",
        json_schema_extra=field_ui(
            group=_FILTERING,
            advanced=True,
            visible_when=when_all(_IS_CUSTOM, when_field_truthy("unsharp_mask")),
        ),
    )

    @model_validator(mode="after")
    def _validate_stretch(self) -> Self:
        if (
            self.preset == "custom"
            and self.contrast_stretch
            and self.black_point >= self.white_point
        ):
            raise ValueError("Black point must be smaller than white point")
        return self

    def build_steps(self) -> list[WindowPreprocessStep]:
        if self.preset == "historical_engraving":
            return [
                GrayscaleStep(),
                NormalizeBackgroundStep(radius_px=25, target_background=235),
                ContrastStretchStep(black_point=40, white_point=195, gamma=1.0),
            ]
        if self.preset == "auto_contrast":
            return [AutoContrastStep(cutoff_percent=2.0)]

        steps: list[WindowPreprocessStep] = []
        if self.grayscale:
            steps.append(GrayscaleStep())
        if self.normalize_background:
            steps.append(
                NormalizeBackgroundStep(
                    radius_px=self.background_radius_px,
                    target_background=self.target_background,
                )
            )
        if self.contrast_stretch:
            steps.append(
                ContrastStretchStep(
                    black_point=self.black_point,
                    white_point=self.white_point,
                    gamma=self.gamma,
                )
            )
        if self.auto_contrast:
            steps.append(AutoContrastStep(cutoff_percent=self.cutoff_percent))
        if self.median_denoise:
            steps.append(MedianDenoiseStep(size=self.median_size))
        if self.unsharp_mask:
            steps.append(
                UnsharpMaskStep(
                    radius=self.unsharp_radius,
                    percent=self.unsharp_percent,
                    threshold=self.unsharp_threshold,
                )
            )
        return steps


_CONFIG_UI_ERRORS = validate_config_ui_schema(
    WindowPreprocessorConfig.model_json_schema(),
    input_ports={"previous"},
)
if _CONFIG_UI_ERRORS:
    _rendered = "; ".join(_CONFIG_UI_ERRORS)
    raise RuntimeError(f"WindowPreprocessorConfig UI schema is invalid: {_rendered}")


class WindowPreprocessorInput(NodeInput):
    previous: WindowPreprocessPipeline | None = Field(
        default=None,
        title="Previous pipeline",
        description=(
            "Optional upstream preprocessing pipeline whose steps run before "
            "this node's steps."
        ),
    )


class WindowPreprocessorOutput(NodeOutput):
    pipeline: WindowPreprocessPipeline = Field(
        title="Preprocessing pipeline",
        description=(
            "Ordered window transforms to preview on a sample crop or pass "
            "lazily into TIFF text detection."
        ),
    )


@MAP_TOPONYMS.node(
    operator_id="ocr.window_preprocessor",
    version=1,
    title="Preprocess map window",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class WindowPreprocessorNode(
    Node[WindowPreprocessorConfig, WindowPreprocessorInput, WindowPreprocessorOutput]
):
    """Builds a reusable, chainable image preprocessing recipe for TIFF detector windows."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: WindowPreprocessorConfig,
        inputs: WindowPreprocessorInput,
        /,
    ) -> WindowPreprocessorOutput:
        upstream = list(inputs.previous.steps) if inputs.previous is not None else []
        combined = [*upstream, *config.build_steps()]
        if len(combined) > _MAX_PIPELINE_STEPS:
            raise UserFacingNodeError(
                f"Preprocessing pipeline has {len(combined)} steps "
                f"(maximum is {_MAX_PIPELINE_STEPS})."
            )
        context.output_metadata["step_count"] = len(combined)
        context.output_metadata["step_kinds"] = [step.kind for step in combined]
        return WindowPreprocessorOutput(
            pipeline=WindowPreprocessPipeline(steps=combined)
        )
