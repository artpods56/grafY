"""Polymorphic image preprocessing node for eager rasters and lazy virtual TIFFs."""

import asyncio
from collections.abc import Awaitable, Callable
from io import BytesIO
from pathlib import PurePosixPath
from typing import Annotated, Literal, Self, cast, final, override
from uuid import UUID

from grafy_core.artifacts import (
    ArtifactRef,
    JsonObject,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.nodes.config_ui import (
    field_ui,
    validate_config_ui_schema,
    when_all,
    when_field_eq,
    when_field_truthy,
)
from grafy_core.artifacts.documents import RasterImage, TiffFile
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.ports import ExclusiveGroup, Ref, RequiresInput
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster.transforms import (
    MAX_VIRTUAL_RASTER_STEPS,
    VIRTUAL_RASTER,
    RasterTransformStep,
    VirtualRaster,
    apply_raster_steps,
)
from PIL import Image
from pydantic import Field, model_validator

from grafy_plugin_image.declaration import IMAGES
from grafy_plugin_image.transforms import (
    IMAGE_TRANSFORMS_BY_KEY,
    AutoContrastConfig,
    ContrastStretchConfig,
    GrayscaleConfig,
    MedianDenoiseConfig,
    NormalizeBackgroundConfig,
    UnsharpMaskConfig,
)

_HANDLE_READ_LIMIT = 256 * 1024 * 1024

_COLOR = "Color"
_BACKGROUND = "Background Normalization"
_CONTRAST = "Contrast & Tone"
_FILTERING = "Filtering"

ImagePreprocessPreset = Literal["historical_engraving", "auto_contrast", "custom"]
_IS_CUSTOM = when_field_eq("preset", "custom")


def _step(transform_id: str, config: object) -> RasterTransformStep:
    dumped = cast(JsonObject, getattr(config, "model_dump")(mode="json"))
    return RasterTransformStep(transform_id=transform_id, version=1, config=dumped)


class PreprocessImageConfig(NodeConfig):
    preset: ImagePreprocessPreset = Field(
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
        description=(
            "Stretch each image's histogram to full range (global on single images, "
            "tile/window-local on large virtual TIFFs)."
        ),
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

    def build_steps(self) -> list[RasterTransformStep]:
        if self.preset == "historical_engraving":
            return [
                _step("image.grayscale", GrayscaleConfig()),
                _step(
                    "image.normalize_background",
                    NormalizeBackgroundConfig(radius_px=25, target_background=235),
                ),
                _step(
                    "image.contrast_stretch",
                    ContrastStretchConfig(black_point=40, white_point=195, gamma=1.0),
                ),
            ]
        if self.preset == "auto_contrast":
            # Shift-invariant local contrast enhancement so multi-tile virtual
            # rasters stay completely seamless across tile and window borders.
            return [
                _step(
                    "image.normalize_background",
                    NormalizeBackgroundConfig(radius_px=35, target_background=240),
                ),
                _step(
                    "image.contrast_stretch",
                    ContrastStretchConfig(black_point=35, white_point=235, gamma=1.0),
                ),
            ]

        steps: list[RasterTransformStep] = []
        if self.grayscale:
            steps.append(_step("image.grayscale", GrayscaleConfig()))
        if self.normalize_background:
            steps.append(
                _step(
                    "image.normalize_background",
                    NormalizeBackgroundConfig(
                        radius_px=self.background_radius_px,
                        target_background=self.target_background,
                    ),
                )
            )
        if self.contrast_stretch:
            steps.append(
                _step(
                    "image.contrast_stretch",
                    ContrastStretchConfig(
                        black_point=self.black_point,
                        white_point=self.white_point,
                        gamma=self.gamma,
                    ),
                )
            )
        if self.auto_contrast:
            steps.append(
                _step(
                    "image.autocontrast",
                    AutoContrastConfig(cutoff_percent=self.cutoff_percent),
                )
            )
        if self.median_denoise:
            steps.append(
                _step(
                    "image.median_denoise", MedianDenoiseConfig(size=self.median_size)
                )
            )
        if self.unsharp_mask:
            steps.append(
                _step(
                    "image.unsharp_mask",
                    UnsharpMaskConfig(
                        radius=self.unsharp_radius,
                        percent=self.unsharp_percent,
                        threshold=self.unsharp_threshold,
                    ),
                )
            )
        return steps


_CONFIG_UI_ERRORS = validate_config_ui_schema(
    PreprocessImageConfig.model_json_schema(),
    input_ports={"tiff", "image"},
)
if _CONFIG_UI_ERRORS:
    _rendered = "; ".join(_CONFIG_UI_ERRORS)
    raise RuntimeError(f"PreprocessImageConfig UI schema is invalid: {_rendered}")


class PreprocessImageInput(NodeInput):
    tiff: Annotated[
        Ref[TiffFile] | Ref[VirtualRaster] | None,
        ExclusiveGroup("source"),
        Field(
            default=None,
            title="TIFF",
            description=(
                "TIFF or virtual raster to transform lazily per tile and window "
                "without rewriting the source file."
            ),
        ),
    ] = None
    image: Annotated[
        RasterImage | None,
        ExclusiveGroup("source"),
        Field(
            default=None,
            title="Image",
            description="Raster image to transform directly into a new PNG.",
        ),
    ] = None


class PreprocessImageOutput(NodeOutput):
    tiff: Annotated[
        VirtualRaster | None,
        RequiresInput("tiff"),
        Field(
            default=None,
            title="Virtual raster",
            description=(
                "Lazy TIFF raster with these transforms appended; previewed in the "
                "TIFF viewer and applied on demand to detector and OCR windows."
            ),
        ),
    ] = None
    image: Annotated[
        RasterImage | None,
        RequiresInput("image"),
        Field(
            default=None,
            title="Image",
            description="Preprocessed PNG raster image.",
        ),
    ] = None


type ArtifactValueResolver = Callable[[ArtifactRef, UUID], Awaitable[object]]


def _preprocess_eager_image(raw: bytes, steps: list[RasterTransformStep]) -> bytes:
    try:
        with Image.open(BytesIO(raw)) as opened:
            if getattr(opened, "is_animated", False):
                raise UserFacingNodeError(
                    "Image preprocessing expects a single-frame image"
                )
            width, height = opened.size
            buffer = BytesIO()
            opened.save(buffer, format="PNG")
            png = buffer.getvalue()
    except UserFacingNodeError:
        raise
    except (OSError, Image.DecompressionBombError) as exc:
        raise UserFacingNodeError("Failed to read input as a raster image") from exc

    if not steps:
        return png
    return apply_raster_steps(
        png,
        steps,
        IMAGE_TRANSFORMS_BY_KEY,
        width=width,
        height=height,
        scale=1.0,
    )


@IMAGES.node(
    operator_id="image.preprocess",
    version=1,
    title="Preprocess image",
    cache_policy=NodeCachePolicy.EXACT,
    factory=lambda context: PreprocessImageNode(
        context.values.resolve if context.values is not None else None
    ),
)
@final
class PreprocessImageNode(
    Node[PreprocessImageConfig, PreprocessImageInput, PreprocessImageOutput]
):
    """Applies pixel transforms directly to an image or lazily as a virtual TIFF raster."""

    def __init__(self, resolve_artifact: ArtifactValueResolver | None = None) -> None:
        self._resolve_artifact = resolve_artifact

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: PreprocessImageConfig,
        inputs: PreprocessImageInput,
        /,
    ) -> PreprocessImageOutput:
        if inputs.tiff is not None and inputs.image is not None:
            raise UserFacingNodeError("Connect either TIFF or Image, not both")

        new_steps = config.build_steps()
        if inputs.tiff is not None:
            if inputs.tiff.key() == VIRTUAL_RASTER.key:
                if self._resolve_artifact is None:
                    raise UserFacingNodeError(
                        "Cannot chain virtual raster without an artifact resolver"
                    )
                resolved = await self._resolve_artifact(
                    inputs.tiff, context.workspace_id
                )
                if not isinstance(resolved, VirtualRaster):
                    raise UserFacingNodeError("Input artifact is not a virtual raster")
                root_source = resolved.source
                upstream_steps = list(resolved.steps)
                upstream_masks = list(resolved.masks)
            else:
                root_source = Ref[TiffFile].model_validate(inputs.tiff.model_dump())
                upstream_steps = []
                upstream_masks = []

            combined = [*upstream_steps, *new_steps]
            if len(combined) > MAX_VIRTUAL_RASTER_STEPS:
                raise UserFacingNodeError(
                    f"Virtual raster has {len(combined)} transform steps "
                    f"(maximum is {MAX_VIRTUAL_RASTER_STEPS})."
                )
            context.output_metadata["step_count"] = len(combined)
            context.output_metadata["step_kinds"] = [
                step.transform_id for step in combined
            ]
            if upstream_masks:
                context.output_metadata["mask_count"] = len(upstream_masks)
            return PreprocessImageOutput(
                tiff=VirtualRaster(
                    source=root_source, steps=combined, masks=upstream_masks
                )
            )

        if inputs.image is not None:
            await context.progress("Preprocessing image…")
            raw = await inputs.image.read(max_bytes=_HANDLE_READ_LIMIT)
            processed_png = await asyncio.to_thread(
                _preprocess_eager_image, raw, new_steps
            )
            filename = "preprocessed.png"
            if inputs.image.filename:
                filename = (
                    f"{PurePosixPath(inputs.image.filename).stem}-preprocessed.png"
                )
            context.output_metadata["step_count"] = len(new_steps)
            context.output_metadata["step_kinds"] = [
                step.transform_id for step in new_steps
            ]
            return PreprocessImageOutput(
                image=RasterImage.from_content(
                    processed_png,
                    content_type="image/png",
                    filename=filename,
                )
            )

        raise UserFacingNodeError("Connect either TIFF or Image to preprocess")


__all__ = [
    "ImagePreprocessPreset",
    "PreprocessImageConfig",
    "PreprocessImageInput",
    "PreprocessImageNode",
    "PreprocessImageOutput",
]
