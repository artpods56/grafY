"""Virtual raster transforms and the polymorphic preprocess node."""

from __future__ import annotations

from io import BytesIO
from typing import cast, override
from uuid import uuid4

import pytest
from grafy_core.artifacts import ArtifactRef, JsonObject
from grafy_core.artifacts.documents import RasterImage, TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.nodes.context import NodeExecutionContext, UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.plugins import Plugin, PluginRegistrationError, PluginRegistry
from grafy_core.ports.storage import FileStoragePort, SaveFileCommand, StoredFile
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.raster.transforms import (
    MAX_VIRTUAL_RASTER_STEPS,
    VIRTUAL_RASTER,
    VIRTUAL_RASTER_ARTIFACT,
    RasterMask,
    RasterTransform,
    RasterTransformStep,
    VirtualRaster,
    apply_raster_steps,
    derived_raster_digest,
    resolve_raster_steps,
    total_halo_px,
)
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_workbench.image.plugin import IMAGES
from grafy_workbench.image.preprocess import (
    PreprocessImageConfig,
    PreprocessImageInput,
    PreprocessImageNode,
)
from grafy_workbench.image.transforms import (
    IMAGE_TRANSFORMS_BY_KEY,
    AutoContrastConfig,
    ContrastStretchConfig,
    GrayscaleConfig,
    GrayscaleTransform,
    MedianDenoiseConfig,
    NormalizeBackgroundConfig,
    NormalizeBackgroundTransform,
    UnsharpMaskConfig,
    UnsharpMaskTransform,
    decode_transform_png,
)
from PIL import Image
from pydantic import BaseModel, ValidationError

_SOURCE = "ab" * 32
_TRANSFORM_IDS = (
    "image.grayscale",
    "image.normalize_background",
    "image.contrast_stretch",
    "image.autocontrast",
    "image.median_denoise",
    "image.unsharp_mask",
)


def _png(image: Image.Image, **options: object) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG", **options)
    return buffer.getvalue()


def _open(data: bytes) -> Image.Image:
    image = Image.open(BytesIO(data))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    return image


def _rgb(image: Image.Image, x: int, y: int) -> tuple[int, int, int]:
    pixel = image.convert("RGB").getpixel((x, y))
    assert isinstance(pixel, tuple)
    red, green, blue = pixel[0], pixel[1], pixel[2]
    return int(red), int(green), int(blue)


def _step(transform_id: str, config: BaseModel) -> RasterTransformStep:
    return RasterTransformStep(
        transform_id=transform_id,
        version=1,
        config=cast_config(config),
    )


def cast_config(config: BaseModel) -> JsonObject:
    dumped = config.model_dump(mode="json")
    assert isinstance(dumped, dict)
    return cast(JsonObject, dumped)


def _apply(
    image: Image.Image,
    transform_id: str,
    config: BaseModel,
    *,
    scale: float = 1.0,
) -> Image.Image:
    rendered = apply_raster_steps(
        _png(image),
        [_step(transform_id, config)],
        IMAGE_TRANSFORMS_BY_KEY,
        width=image.width,
        height=image.height,
        scale=scale,
    )
    return _open(rendered)


def _tiff_ref() -> Ref[TiffFile]:
    return Ref[TiffFile](
        artifact_id=uuid4(),
        artifact_type="file.tiff",
        schema_version=1,
        content_hash="cd" * 32,
    )


def _mask() -> RasterMask:
    return RasterMask(
        features=ArtifactRef(
            artifact_id=uuid4(),
            artifact_type="geo.feature_collection",
            schema_version=1,
            content_hash="ab" * 32,
        )
    )


class _MemoryStorage:
    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}

    async def save(self, command: SaveFileCommand) -> StoredFile:
        content = command.stream.read()
        self.objects[(command.bucket, command.path)] = content
        return StoredFile(
            bucket=command.bucket,
            path=command.path,
            etag=None,
            version_id=None,
            byte_size=len(content),
            sha256="a" * 64,
        )

    async def load(self, bucket: str, path: str) -> BytesIO:
        return BytesIO(self.objects[(bucket, path)])


def test_image_plugin_registers_six_versioned_transforms() -> None:
    registered = {transform.key: transform for transform in IMAGES.raster_transforms}
    assert set(registered) == {(name, 1) for name in _TRANSFORM_IDS}
    assert all(transform.version == 1 for transform in registered.values())

    registry = PluginRegistry()
    registry.install(IMAGES)
    assert set(registry.raster_transforms) == set(registered)


def test_a_second_plugin_cannot_register_the_same_transform() -> None:
    other = Plugin(slug="test.raster.duplicate", title="Duplicate raster")
    other.register_raster_transform(GrayscaleTransform())
    registry = PluginRegistry()
    registry.install(IMAGES)

    with pytest.raises(PluginRegistrationError, match="image.grayscale@1"):
        registry.install(other)


def test_unknown_transform_and_invalid_config_are_user_facing() -> None:
    unknown = RasterTransformStep(transform_id="image.missing", version=1, config={})
    with pytest.raises(UserFacingNodeError, match="Unknown raster transform"):
        resolve_raster_steps([unknown], IMAGE_TRANSFORMS_BY_KEY)
    with pytest.raises(UserFacingNodeError, match="Unknown raster transform"):
        derived_raster_digest(_SOURCE, [unknown], IMAGE_TRANSFORMS_BY_KEY)

    inverted = RasterTransformStep(
        transform_id="image.contrast_stretch",
        version=1,
        config={"black_point": 180, "white_point": 40, "gamma": 1.0},
    )
    with pytest.raises(UserFacingNodeError, match="black_point"):
        resolve_raster_steps([inverted], IMAGE_TRANSFORMS_BY_KEY)
    with pytest.raises(ValidationError, match="black_point"):
        ContrastStretchConfig(black_point=90, white_point=90)


def test_empty_steps_return_the_input_bytes() -> None:
    raw = b"\x89PNG not actually decoded"
    assert (
        apply_raster_steps(
            raw,
            [],
            IMAGE_TRANSFORMS_BY_KEY,
            width=1,
            height=1,
        )
        == raw
    )


def test_each_transform_keeps_the_frame_and_changes_the_pixels() -> None:
    color = Image.new("RGB", (6, 4), (200, 30, 80))
    gray = _apply(color, "image.grayscale", GrayscaleConfig())
    assert gray.size == color.size
    assert _rgb(gray, 1, 1)[0] == _rgb(gray, 1, 1)[1] == _rgb(gray, 1, 1)[2]
    assert _rgb(gray, 1, 1) != (200, 30, 80)

    gradient = Image.new("L", (80, 40))
    for y in range(gradient.height):
        for x in range(gradient.width):
            gradient.putpixel((x, y), 40 + int(180 * x / 79))
    for y in range(gradient.height):
        gradient.putpixel((40, y), 10)
    normalized = _apply(
        gradient,
        "image.normalize_background",
        NormalizeBackgroundConfig(radius_px=15, target_background=235),
    )
    assert normalized.size == gradient.size
    background = [_rgb(normalized, x, 20)[0] for x in (5, 20, 60, 75)]
    assert max(background) - min(background) < 40
    assert min(background) > 200
    assert _rgb(normalized, 40, 20)[0] < 80

    stretch_source = Image.new("RGB", (1, 3))
    stretch_source.putpixel((0, 0), (40, 40, 40))
    stretch_source.putpixel((0, 1), (195, 195, 195))
    stretch_source.putpixel((0, 2), (0, 0, 0))
    stretched = _apply(
        stretch_source,
        "image.contrast_stretch",
        ContrastStretchConfig(black_point=40, white_point=195, gamma=1.0),
    )
    assert stretched.size == stretch_source.size
    assert _rgb(stretched, 0, 0) == (0, 0, 0)
    assert _rgb(stretched, 0, 1) == (255, 255, 255)
    assert _rgb(stretched, 0, 2) == (0, 0, 0)

    contrast = Image.new("L", (2, 1))
    contrast.putpixel((0, 0), 40)
    contrast.putpixel((1, 0), 180)
    boosted = _apply(
        contrast, "image.autocontrast", AutoContrastConfig(cutoff_percent=0)
    )
    assert boosted.size == contrast.size
    assert _rgb(boosted, 0, 0) == (0, 0, 0)
    assert _rgb(boosted, 1, 0)[0] >= 250

    noisy = Image.new("L", (5, 5), 100)
    noisy.putpixel((2, 2), 255)
    noisy.putpixel((0, 0), 0)
    denoised = _apply(noisy, "image.median_denoise", MedianDenoiseConfig(size=3))
    assert denoised.size == noisy.size
    assert _rgb(denoised, 2, 2) == (100, 100, 100)
    assert _rgb(denoised, 0, 0) == (100, 100, 100)

    edge = Image.new("L", (16, 8), 40)
    for x in range(8, 16):
        for y in range(8):
            edge.putpixel((x, y), 200)
    sharp = _apply(
        edge,
        "image.unsharp_mask",
        UnsharpMaskConfig(radius=1.5, percent=150, threshold=0),
    )
    assert sharp.size == edge.size
    assert _rgb(sharp, 7, 4)[0] < 40
    assert _rgb(sharp, 8, 4)[0] > 200


def test_low_scale_passes_pixels_through_and_full_scale_sums_halos() -> None:
    red = Image.new("RGB", (8, 8), (255, 0, 0))
    normalize = NormalizeBackgroundConfig(radius_px=25, target_background=235)
    tiny = _apply(red, "image.normalize_background", normalize, scale=0.04)
    assert _rgb(tiny, 3, 3) == (255, 0, 0)
    assert NormalizeBackgroundTransform().halo_px(normalize, scale=0.04) == 0

    salt = Image.new("L", (5, 5), 80)
    salt.putpixel((2, 2), 255)
    passed = _apply(
        salt, "image.median_denoise", MedianDenoiseConfig(size=3), scale=0.49
    )
    assert _rgb(passed, 2, 2) == (255, 255, 255)
    median = IMAGE_TRANSFORMS_BY_KEY[("image.median_denoise", 1)]
    assert median.halo_px(MedianDenoiseConfig(size=3), scale=0.49) == 0

    soft = Image.new("L", (16, 8), 40)
    for x in range(8, 16):
        for y in range(8):
            soft.putpixel((x, y), 200)
    unsharp = UnsharpMaskConfig(radius=1.5, percent=150, threshold=0)
    untouched = _apply(soft, "image.unsharp_mask", unsharp, scale=0.1)
    assert _rgb(untouched, 7, 4) == (40, 40, 40)
    assert _rgb(untouched, 8, 4) == (200, 200, 200)
    assert UnsharpMaskTransform().halo_px(unsharp, scale=0.1) == 0

    steps = [
        _step("image.grayscale", GrayscaleConfig()),
        _step("image.normalize_background", NormalizeBackgroundConfig(radius_px=25)),
        _step("image.contrast_stretch", ContrastStretchConfig()),
        _step("image.autocontrast", AutoContrastConfig()),
        _step("image.median_denoise", MedianDenoiseConfig(size=3)),
        _step("image.unsharp_mask", UnsharpMaskConfig(radius=1.5)),
    ]
    assert total_halo_px(steps, IMAGE_TRANSFORMS_BY_KEY, scale=1.0) == 25 + 1 + 3
    assert total_halo_px(steps, IMAGE_TRANSFORMS_BY_KEY, scale=0.04) == 0


def test_decode_composites_transparency_and_scales_16_bit() -> None:
    rgba = Image.new("RGBA", (2, 2), (0, 0, 255, 128))
    rgba.putpixel((0, 0), (255, 0, 0, 0))
    decoded = decode_transform_png(_png(rgba), width=2, height=2)
    assert decoded.size == (2, 2)
    assert _rgb(decoded, 0, 0) == (255, 255, 255)
    assert _rgb(decoded, 1, 0) == (127, 127, 255)

    palette = Image.new("P", (2, 2))
    palette.putpalette([255, 0, 0, 0, 0, 255] + [0] * (768 - 6))
    palette.putpixel((0, 0), 0)
    palette.putpixel((1, 0), 1)
    palette.putpixel((0, 1), 0)
    palette.putpixel((1, 1), 1)
    decoded_palette = decode_transform_png(
        _png(palette, transparency=0), width=2, height=2
    )
    assert _rgb(decoded_palette, 0, 0) == (255, 255, 255)
    assert _rgb(decoded_palette, 1, 0) == (0, 0, 255)

    la = Image.new("LA", (2, 1))
    la.putpixel((0, 0), (0, 128))
    la.putpixel((1, 0), (255, 255))
    decoded_la = decode_transform_png(_png(la), width=2, height=1)
    assert _rgb(decoded_la, 0, 0) == (127, 127, 127)
    assert _rgb(decoded_la, 1, 0) == (255, 255, 255)

    wide = Image.new("I;16", (4, 2))
    transparent = 1000
    wide.putpixel((0, 0), transparent)
    wide.putpixel((1, 0), 256 * 40)
    wide.putpixel((2, 0), 0)
    wide.putpixel((3, 0), 65535)
    wide.putpixel((0, 1), 256 * 200)
    wide.putpixel((1, 1), transparent)
    decoded_wide = decode_transform_png(
        _png(wide, transparency=transparent), width=4, height=2
    )
    assert _rgb(decoded_wide, 0, 0) == (255, 255, 255)
    assert _rgb(decoded_wide, 1, 1) == (255, 255, 255)
    assert _rgb(decoded_wide, 1, 0) == (40, 40, 40)
    assert _rgb(decoded_wide, 3, 0) == (255, 255, 255)
    assert _rgb(decoded_wide, 0, 1) == (200, 200, 200)


def test_decode_rejects_bad_geometry_bytes_and_decompression_bombs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    raw = _png(Image.new("RGB", (4, 4), (1, 2, 3)))
    with pytest.raises(UserFacingNodeError, match="dimensions"):
        decode_transform_png(raw, width=5, height=4)
    with pytest.raises(UserFacingNodeError, match="malformed or oversized"):
        decode_transform_png(b"not a png", width=1, height=1)

    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 10)
    with pytest.raises(UserFacingNodeError, match="malformed or oversized") as exc_info:
        decode_transform_png(
            _png(Image.new("RGB", (20, 20), (1, 2, 3))), width=20, height=20
        )
    assert isinstance(exc_info.value.__cause__, Image.DecompressionBombError)


def test_derived_digest_tracks_steps_order_config_and_revision() -> None:
    assert derived_raster_digest(_SOURCE, [], IMAGE_TRANSFORMS_BY_KEY) == _SOURCE

    gray = _step("image.grayscale", GrayscaleConfig())
    narrow = _step(
        "image.normalize_background", NormalizeBackgroundConfig(radius_px=10)
    )
    wide = _step("image.normalize_background", NormalizeBackgroundConfig(radius_px=20))
    first = derived_raster_digest(_SOURCE, [gray, narrow], IMAGE_TRANSFORMS_BY_KEY)
    assert first != _SOURCE
    assert len(first) == 64
    assert (
        derived_raster_digest(_SOURCE, [gray, narrow], IMAGE_TRANSFORMS_BY_KEY) == first
    )
    assert (
        derived_raster_digest(_SOURCE, [narrow, gray], IMAGE_TRANSFORMS_BY_KEY) != first
    )
    assert (
        derived_raster_digest(_SOURCE, [gray, wide], IMAGE_TRANSFORMS_BY_KEY) != first
    )

    class _Tagged(RasterTransform[GrayscaleConfig]):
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
            del config, width, height, scale
            return png

    class _Revised(_Tagged):
        implementation_revision = "9"

    class _Next(_Tagged):
        version = 2
        implementation_revision = "2"

    revised = derived_raster_digest(_SOURCE, [gray], {_Revised().key: _Revised()})
    versioned = derived_raster_digest(
        _SOURCE,
        [RasterTransformStep(transform_id="image.grayscale", version=2, config={})],
        {_Next().key: _Next()},
    )
    original = derived_raster_digest(
        _SOURCE, [gray], {GrayscaleTransform().key: GrayscaleTransform()}
    )
    assert len({original, revised, versioned}) == 3


def test_preprocess_ports_share_a_source_group() -> None:
    tiff = PreprocessImageNode.input_contract.ports["tiff"]
    image = PreprocessImageNode.input_contract.ports["image"]
    assert tiff.exclusive_group == image.exclusive_group == "source"
    assert tiff.accepts == TIFF_FILE.key
    assert tiff.also_accepts == (VIRTUAL_RASTER.key,)
    outputs = PreprocessImageNode.output_contract.ports
    assert outputs["tiff"].requires_input == "tiff"
    assert outputs["tiff"].produces == VIRTUAL_RASTER.key
    assert outputs["image"].requires_input == "image"


def test_presets_build_the_documented_step_lists() -> None:
    historical = PreprocessImageConfig(preset="historical_engraving").build_steps()
    assert [step.transform_id for step in historical] == [
        "image.grayscale",
        "image.normalize_background",
        "image.contrast_stretch",
    ]
    assert historical[1].config["radius_px"] == 25
    assert historical[2].config["black_point"] == 40
    assert historical[2].config["white_point"] == 195

    auto = PreprocessImageConfig(preset="auto_contrast").build_steps()
    assert [step.transform_id for step in auto] == [
        "image.normalize_background",
        "image.contrast_stretch",
    ]
    assert auto[0].config["radius_px"] == 35
    assert auto[1].config["black_point"] == 35
    assert auto[1].config["white_point"] == 235

    custom_all = PreprocessImageConfig(
        preset="custom",
        grayscale=True,
        normalize_background=True,
        contrast_stretch=True,
        auto_contrast=True,
        median_denoise=True,
        unsharp_mask=True,
    ).build_steps()
    assert [step.transform_id for step in custom_all] == list(_TRANSFORM_IDS)

    subset = PreprocessImageConfig(
        preset="custom",
        grayscale=False,
        normalize_background=False,
        contrast_stretch=False,
        auto_contrast=False,
        median_denoise=True,
        unsharp_mask=False,
    ).build_steps()
    assert [step.transform_id for step in subset] == ["image.median_denoise"]

    none = PreprocessImageConfig(
        preset="custom",
        grayscale=False,
        normalize_background=False,
        contrast_stretch=False,
        auto_contrast=False,
        median_denoise=False,
        unsharp_mask=False,
    ).build_steps()
    assert none == []

    with pytest.raises(ValidationError, match="Black point"):
        PreprocessImageConfig(
            preset="custom",
            contrast_stretch=True,
            black_point=200,
            white_point=40,
        )


async def test_lazy_tiff_keeps_the_source_hash_and_chains_without_nesting() -> None:
    source = _tiff_ref()
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="preprocess")
    node = PreprocessImageNode()
    output = await node.run(
        context,
        PreprocessImageConfig(preset="auto_contrast"),
        PreprocessImageInput(tiff=source),
    )

    assert output.image is None
    assert output.tiff is not None
    assert output.tiff.source.artifact_id == source.artifact_id
    assert output.tiff.source.artifact_type == "file.tiff"
    assert output.tiff.source.content_hash == source.content_hash
    assert [step.transform_id for step in output.tiff.steps] == [
        "image.normalize_background",
        "image.contrast_stretch",
    ]

    upstream = VirtualRaster(
        source=source,
        steps=[_step("image.grayscale", GrayscaleConfig())],
    )
    virtual = Ref[VirtualRaster](
        artifact_id=uuid4(),
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_hash="ef" * 32,
    )

    async def resolve(ref: object, workspace_id: object) -> object:
        assert ref == virtual
        assert workspace_id == context.workspace_id
        return upstream

    chained = await PreprocessImageNode(resolve).run(
        context,
        PreprocessImageConfig(preset="auto_contrast"),
        PreprocessImageInput(tiff=virtual),
    )
    assert chained.tiff is not None
    assert chained.tiff.source == source
    assert [step.transform_id for step in chained.tiff.steps] == [
        "image.grayscale",
        "image.normalize_background",
        "image.contrast_stretch",
    ]
    assert context.output_metadata["step_count"] == 3


async def test_preprocess_preserves_upstream_spatial_masks() -> None:
    source = _tiff_ref()
    mask = _mask()
    upstream = VirtualRaster(
        source=source,
        masks=[mask],
        window=TiffPixelWindow(page=1, col=2, row=4, width=100, height=100),
    )
    virtual = Ref[VirtualRaster](
        artifact_id=uuid4(),
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_hash="ef" * 32,
    )
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="preprocess")

    async def resolve(ref: object, workspace_id: object) -> object:
        assert ref == virtual
        assert workspace_id == context.workspace_id
        return upstream

    output = await PreprocessImageNode(resolve).run(
        context,
        PreprocessImageConfig(preset="auto_contrast"),
        PreprocessImageInput(tiff=virtual),
    )

    assert output.tiff is not None
    assert output.tiff.source == source
    assert output.tiff.window == upstream.window
    assert (
        output.tiff.steps == PreprocessImageConfig(preset="auto_contrast").build_steps()
    )
    assert output.tiff.masks == [mask]
    assert context.output_metadata["mask_count"] == 1


async def test_preprocess_resolves_a_typed_virtual_raster_ref_end_to_end() -> None:
    workspace_id = uuid4()
    uow = InMemoryUnitOfWork()
    storage = _MemoryStorage()
    values = ArtifactValues(
        (VIRTUAL_RASTER_ARTIFACT,),
        uow=uow,
        storage=cast(FileStoragePort, storage),
        bucket="artifacts",
        storage_backend="inline",
    )
    upstream = VirtualRaster(
        source=_tiff_ref(),
        steps=[_step("image.grayscale", GrayscaleConfig())],
        masks=[_mask()],
    )
    stored_ref = await values.write(
        VIRTUAL_RASTER.key,
        upstream,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=workspace_id,
                node_id="mask-raster",
            ),
            provenance=MaterializationProvenance(refs_by_input={}),
        ),
    )
    virtual = Ref[VirtualRaster].model_validate(stored_ref.model_dump())
    context = NodeExecutionContext(workspace_id=workspace_id, node_id="preprocess")

    output = await PreprocessImageNode(values.resolve).run(
        context,
        PreprocessImageConfig(preset="auto_contrast"),
        PreprocessImageInput(tiff=virtual),
    )

    assert output.tiff is not None
    assert output.tiff.source == upstream.source
    assert output.tiff.masks == upstream.masks
    assert [step.transform_id for step in output.tiff.steps] == [
        "image.grayscale",
        "image.normalize_background",
        "image.contrast_stretch",
    ]
    assert context.output_metadata["mask_count"] == 1


async def test_chaining_stops_at_the_step_limit() -> None:
    source = _tiff_ref()
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="preprocess")
    filled = [
        RasterTransformStep(transform_id="image.grayscale", version=1, config={})
        for _ in range(MAX_VIRTUAL_RASTER_STEPS)
    ]
    upstream = VirtualRaster(source=source, steps=filled)
    virtual = Ref[VirtualRaster](
        artifact_id=uuid4(),
        artifact_type="image.virtual_raster",
        schema_version=1,
    )

    async def resolve(ref: object, workspace_id: object) -> object:
        del ref, workspace_id
        return upstream

    one_more = PreprocessImageConfig(
        preset="custom",
        grayscale=True,
        normalize_background=False,
        contrast_stretch=False,
        auto_contrast=False,
        median_denoise=False,
        unsharp_mask=False,
    )
    with pytest.raises(UserFacingNodeError, match=str(MAX_VIRTUAL_RASTER_STEPS)):
        await PreprocessImageNode(resolve).run(
            context, one_more, PreprocessImageInput(tiff=virtual)
        )

    almost = VirtualRaster(source=source, steps=filled[:-1])

    async def resolve_almost(ref: object, workspace_id: object) -> object:
        del ref, workspace_id
        return almost

    fitted = await PreprocessImageNode(resolve_almost).run(
        context, one_more, PreprocessImageInput(tiff=virtual)
    )
    assert fitted.tiff is not None
    assert len(fitted.tiff.steps) == MAX_VIRTUAL_RASTER_STEPS
    assert fitted.tiff.source == source


async def test_eager_image_is_a_png_with_the_source_stem() -> None:
    source = Image.new("RGB", (12, 9), (180, 20, 40))
    image = RasterImage.from_content(
        _png(source), content_type="image/png", filename="maps/sheet.png"
    )
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="preprocess")
    output = await PreprocessImageNode().run(
        context,
        PreprocessImageConfig(preset="historical_engraving"),
        PreprocessImageInput(image=image),
    )

    assert output.tiff is None
    assert output.image is not None
    assert output.image.filename == "sheet-preprocessed.png"
    assert output.image.content_type == "image/png"
    rendered = _open(await output.image.read(max_bytes=1_000_000))
    assert rendered.size == (12, 9)
    assert _rgb(rendered, 1, 1)[0] == _rgb(rendered, 1, 1)[1] == _rgb(rendered, 1, 1)[2]

    unnamed = RasterImage.from_content(
        _png(source), content_type="image/png", filename=None
    )
    plain = await PreprocessImageNode().run(
        NodeExecutionContext(workspace_id=uuid4(), node_id="preprocess"),
        PreprocessImageConfig(
            preset="custom",
            grayscale=False,
            normalize_background=False,
            contrast_stretch=False,
            auto_contrast=False,
            median_denoise=False,
            unsharp_mask=False,
        ),
        PreprocessImageInput(image=unnamed),
    )
    assert plain.image is not None
    assert plain.image.filename == "preprocessed.png"
    assert _open(await plain.image.read(max_bytes=1_000_000)).size == (12, 9)


async def test_preprocess_rejects_both_inputs_and_neither_input() -> None:
    node = PreprocessImageNode()
    context = NodeExecutionContext(workspace_id=uuid4(), node_id="preprocess")
    image = RasterImage.from_content(
        _png(Image.new("RGB", (2, 2), (1, 2, 3))),
        content_type="image/png",
        filename="a.png",
    )
    config = PreprocessImageConfig(preset="auto_contrast")
    with pytest.raises(UserFacingNodeError, match="not both"):
        await node.run(
            context,
            config,
            PreprocessImageInput(tiff=_tiff_ref(), image=image),
        )
    with pytest.raises(UserFacingNodeError, match="Connect either TIFF or Image"):
        await node.run(context, config, PreprocessImageInput())
