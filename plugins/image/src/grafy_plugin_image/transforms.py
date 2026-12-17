"""Plugin-owned raster transforms registered with the external.image plugin."""

from io import BytesIO
from math import ceil
from typing import Any, Literal, Self, cast, final, override

from PIL import Image, ImageFilter, ImageMath, ImageOps
from pydantic import BaseModel, ConfigDict, Field, model_validator

from grafy_core.node_context import UserFacingNodeError
from grafy_core.raster_transforms import RasterTransform

from grafy_plugin_image.declaration import IMAGES

_MAX_NORMALIZE_HALO_PX = 128
_MAX_UNSHARP_HALO_PX = 32


def _scale_16bit_to_8bit(value: Any) -> Any:
    return value * (1.0 / 256.0)


def _decode_16bit_gray(opened: Image.Image) -> Image.Image:
    scaled = opened.point(_scale_16bit_to_8bit).convert("L")
    transparent_value = opened.info.get("transparency")
    if isinstance(transparent_value, int) and not isinstance(transparent_value, bool):
        mask = ImageMath.lambda_eval(
            lambda d: (d["a"] == transparent_value) * 255,
            a=opened.convert("I"),
        ).convert("L")
        white = Image.new("L", scaled.size, 255)
        scaled = Image.composite(white, scaled, mask)
    return scaled.convert("RGB")


def decode_transform_png(png: bytes, *, width: int, height: int) -> Image.Image:
    """Decode one PNG buffer for pixel transforms, validating exact geometry."""

    try:
        with Image.open(BytesIO(png)) as opened:
            if getattr(opened, "is_animated", False):
                raise UserFacingNodeError(
                    "Raster transform expects a single-frame image"
                )
            if opened.size != (width, height):
                raise UserFacingNodeError(
                    "Image dimensions do not match the requested window"
                )
            if opened.mode == "I;16":
                return _decode_16bit_gray(opened)
            if "A" in opened.getbands() or "transparency" in opened.info:
                rgba = opened.convert("RGBA")
                white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                return Image.alpha_composite(white, rgba).convert("RGB")
            if opened.mode in ("L", "RGB"):
                return opened.copy()
            return opened.convert("RGB")
    except UserFacingNodeError:
        raise
    except (OSError, Image.DecompressionBombError) as exc:
        raise UserFacingNodeError(
            "Raster transform received a malformed or oversized image"
        ) from exc


def encode_transform_png(image: Image.Image, *, width: int, height: int) -> bytes:
    """Encode a transformed PIL image as RGB PNG while enforcing exact geometry."""

    if image.size != (width, height):
        raise UserFacingNodeError("Raster transform changed the image dimensions")
    output = image.convert("RGB") if image.mode not in ("L", "RGB") else image
    buffer = BytesIO()
    output.save(buffer, format="PNG")
    return buffer.getvalue()


class GrayscaleConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")


@final
class GrayscaleTransform(RasterTransform[GrayscaleConfig]):
    transform_id = "image.grayscale"
    version = 1
    implementation_revision = "1"
    config_model = GrayscaleConfig

    @override
    def apply(
        self,
        png: bytes,
        config: GrayscaleConfig,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
    ) -> bytes:
        del config, scale
        image = decode_transform_png(png, width=width, height=height)
        return encode_transform_png(
            ImageOps.grayscale(image), width=width, height=height
        )


class NormalizeBackgroundConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    radius_px: int = Field(default=25, ge=3, le=128)
    target_background: int = Field(default=235, ge=180, le=255)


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


@final
class NormalizeBackgroundTransform(RasterTransform[NormalizeBackgroundConfig]):
    transform_id = "image.normalize_background"
    version = 1
    implementation_revision = "1"
    config_model = NormalizeBackgroundConfig

    def _effective_radius(
        self, config: NormalizeBackgroundConfig, *, scale: float
    ) -> int:
        if scale <= 0:
            return 0
        scaled = round(config.radius_px * scale)
        if scaled < 2:
            return 0
        return min(_MAX_NORMALIZE_HALO_PX, scaled)

    @override
    def halo_px(self, config: NormalizeBackgroundConfig, *, scale: float = 1.0) -> int:
        return self._effective_radius(config, scale=scale)

    @override
    def apply(
        self,
        png: bytes,
        config: NormalizeBackgroundConfig,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
    ) -> bytes:
        radius = self._effective_radius(config, scale=scale)
        image = decode_transform_png(png, width=width, height=height)
        if radius < 2:
            return encode_transform_png(image, width=width, height=height)
        if image.mode == "L":
            normalized = _normalize_channel(
                image,
                radius_px=radius,
                target_background=config.target_background,
            )
            return encode_transform_png(normalized, width=width, height=height)
        rgb = image.convert("RGB")
        channels = [
            _normalize_channel(
                band,
                radius_px=radius,
                target_background=config.target_background,
            )
            for band in rgb.split()
        ]
        return encode_transform_png(
            Image.merge("RGB", tuple(channels)), width=width, height=height
        )


class ContrastStretchConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    black_point: int = Field(default=40, ge=0, le=254)
    white_point: int = Field(default=195, ge=1, le=255)
    gamma: float = Field(default=1.0, ge=0.2, le=5.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _ordered_points(self) -> Self:
        if self.black_point >= self.white_point:
            raise ValueError("black_point must be smaller than white_point")
        return self


def _contrast_lut(*, black_point: int, white_point: int, gamma: float) -> list[int]:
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


@final
class ContrastStretchTransform(RasterTransform[ContrastStretchConfig]):
    transform_id = "image.contrast_stretch"
    version = 1
    implementation_revision = "1"
    config_model = ContrastStretchConfig

    @override
    def apply(
        self,
        png: bytes,
        config: ContrastStretchConfig,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
    ) -> bytes:
        del scale
        image = decode_transform_png(png, width=width, height=height)
        lut = _contrast_lut(
            black_point=config.black_point,
            white_point=config.white_point,
            gamma=config.gamma,
        )
        if image.mode == "L":
            stretched = image.point(lut)
        else:
            stretched = image.convert("RGB").point(lut * 3)
        return encode_transform_png(stretched, width=width, height=height)


class AutoContrastConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cutoff_percent: float = Field(default=2.0, ge=0.0, le=20.0, allow_inf_nan=False)


@final
class AutoContrastTransform(RasterTransform[AutoContrastConfig]):
    """Histogram stretch — global on eager images, tile/window-local on virtual rasters."""

    transform_id = "image.autocontrast"
    version = 1
    implementation_revision = "1"
    config_model = AutoContrastConfig

    @override
    def apply(
        self,
        png: bytes,
        config: AutoContrastConfig,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
    ) -> bytes:
        del scale
        image = decode_transform_png(png, width=width, height=height)
        return encode_transform_png(
            ImageOps.autocontrast(image, cutoff=config.cutoff_percent),
            width=width,
            height=height,
        )


class MedianDenoiseConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    size: Literal[3, 5] = 3


@final
class MedianDenoiseTransform(RasterTransform[MedianDenoiseConfig]):
    transform_id = "image.median_denoise"
    version = 1
    implementation_revision = "1"
    config_model = MedianDenoiseConfig

    @override
    def halo_px(self, config: MedianDenoiseConfig, *, scale: float = 1.0) -> int:
        if scale < 0.5:
            return 0
        return config.size // 2

    @override
    def apply(
        self,
        png: bytes,
        config: MedianDenoiseConfig,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
    ) -> bytes:
        image = decode_transform_png(png, width=width, height=height)
        if scale < 0.5:
            return encode_transform_png(image, width=width, height=height)
        return encode_transform_png(
            image.filter(ImageFilter.MedianFilter(size=config.size)),
            width=width,
            height=height,
        )


class UnsharpMaskConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    radius: float = Field(default=1.5, ge=0.1, le=10.0, allow_inf_nan=False)
    percent: int = Field(default=150, ge=1, le=500)
    threshold: int = Field(default=3, ge=0, le=50)


@final
class UnsharpMaskTransform(RasterTransform[UnsharpMaskConfig]):
    transform_id = "image.unsharp_mask"
    version = 1
    implementation_revision = "1"
    config_model = UnsharpMaskConfig

    @override
    def halo_px(self, config: UnsharpMaskConfig, *, scale: float = 1.0) -> int:
        effective = config.radius * scale
        if effective < 0.3:
            return 0
        # Cover ~2σ Gaussian support so sharpened borders match full-frame rendering.
        return min(_MAX_UNSHARP_HALO_PX, ceil(effective * 2.0))

    @override
    def apply(
        self,
        png: bytes,
        config: UnsharpMaskConfig,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
    ) -> bytes:
        image = decode_transform_png(png, width=width, height=height)
        effective = config.radius * scale
        if effective < 0.3:
            return encode_transform_png(image, width=width, height=height)
        return encode_transform_png(
            image.filter(
                ImageFilter.UnsharpMask(
                    radius=effective,
                    percent=config.percent,
                    threshold=config.threshold,
                )
            ),
            width=width,
            height=height,
        )


IMAGE_TRANSFORMS: tuple[RasterTransform[Any], ...] = (
    GrayscaleTransform(),
    NormalizeBackgroundTransform(),
    ContrastStretchTransform(),
    AutoContrastTransform(),
    MedianDenoiseTransform(),
    UnsharpMaskTransform(),
)

IMAGE_TRANSFORMS_BY_KEY: dict[tuple[str, int], RasterTransform[Any]] = {
    transform.key: transform for transform in IMAGE_TRANSFORMS
}

for _transform in IMAGE_TRANSFORMS:
    IMAGES.register_raster_transform(_transform)


__all__ = [
    "AutoContrastConfig",
    "AutoContrastTransform",
    "ContrastStretchConfig",
    "ContrastStretchTransform",
    "GrayscaleConfig",
    "GrayscaleTransform",
    "IMAGE_TRANSFORMS",
    "IMAGE_TRANSFORMS_BY_KEY",
    "MedianDenoiseConfig",
    "MedianDenoiseTransform",
    "NormalizeBackgroundConfig",
    "NormalizeBackgroundTransform",
    "UnsharpMaskConfig",
    "UnsharpMaskTransform",
    "decode_transform_png",
    "encode_transform_png",
]
