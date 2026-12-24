"""Deferred pixel-preserving raster transforms, spatial masks, and virtual TIFF rasters.

``libs/core`` defines only the generic contract and descriptor. Concrete image
algorithms and spatial mask compilers live in plugins and register themselves
into ``PluginRegistry`` so neither core, API, nor the storage tiler depends on
specific filters or GIS libraries.
"""

import hashlib
import json
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from typing import Annotated, Any, ClassVar, Self, cast

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StrictStr,
    ValidationError,
    field_validator,
    model_validator,
)

from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactPreviewKind,
    ArtifactRef,
    ArtifactReferenceContract,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.artifacts.declared_values import note_declaration
from grafy_core.artifacts.documents import TiffFile
from grafy_core.contracts.files import TIFF_FILE
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.runtime.artifact_values import inline_model_artifact

MAX_VIRTUAL_RASTER_STEPS = 32
MAX_VIRTUAL_RASTER_MASKS = 8

_GEO_FEATURE_COLLECTION_KEY = ArtifactTypeKey("geo.feature_collection", 1)
_Channel = Annotated[int, Field(ge=0, le=255)]


class RasterTransformStep(BaseModel):
    """One deferred, versioned transform step recorded on a virtual raster."""

    model_config = ConfigDict(extra="forbid")

    transform_id: StrictStr = Field(min_length=1, max_length=128)
    version: StrictInt = Field(default=1, ge=1)
    config: JsonObject = Field(default_factory=dict)

    @property
    def key(self) -> tuple[str, int]:
        return (self.transform_id, self.version)


class RasterMask(BaseModel):
    """Reference-backed spatial polygon mask restricting a virtual raster's active area.

    Masked-out pixels become transparent (``alpha = 0``) with ``fill`` RGB
    underneath so viewers, GIS maps, empty-window checks, and RGB-only OCR
    detectors all respect the boundary without copying the source TIFF.
    """

    model_config = ConfigDict(extra="forbid")

    features: ArtifactRef
    page: StrictInt = Field(default=0, ge=0)
    invert: bool = False
    simplify_tolerance_px: float = Field(default=0.0, ge=0.0, le=1_000.0)
    fill: tuple[_Channel, _Channel, _Channel] = (255, 255, 255)

    @field_validator("features", mode="before")
    @classmethod
    def _normalize_feature_ref(cls, value: object) -> object:
        if isinstance(value, ArtifactRef):
            return value.plain()
        return value

    @model_validator(mode="after")
    def _validate_feature_ref(self) -> Self:
        if self.features.key() != _GEO_FEATURE_COLLECTION_KEY:
            raise ValueError(
                "Raster mask features must reference geo.feature_collection@1, got "
                f"{self.features.artifact_type}@{self.features.schema_version}"
            )
        return self


class VirtualRaster(BaseModel):
    """Lazy raster descriptor referencing a stored TIFF plus deferred steps and spatial masks."""

    model_config = ConfigDict(extra="forbid")

    source: Ref[TiffFile]
    steps: list[RasterTransformStep] = Field(
        default_factory=list, max_length=MAX_VIRTUAL_RASTER_STEPS
    )
    masks: list[RasterMask] = Field(
        default_factory=list, max_length=MAX_VIRTUAL_RASTER_MASKS
    )

    window: TiffPixelWindow | None = Field(default=None)

    @model_validator(mode="after")
    def _check_source(self) -> Self:
        if self.source.key() != TIFF_FILE.key:
            raise ValueError("Virtual raster source must reference a TIFF file")
        return self

    def validate_page(
        self, *, width: int, height: int, source_ref: ArtifactRef | None = None
    ) -> None:
        if source_ref is not None and (
            self.source.artifact_id != source_ref.artifact_id
            or self.source.key() != source_ref.key()
            or self.source.content_hash not in (None, source_ref.content_hash)
        ):
            raise UserFacingNodeError(
                "Virtual raster source does not match the page TIFF"
            )
        area = self.window
        if area and (area.col + area.width > width or area.row + area.height > height):
            raise UserFacingNodeError("The selection extends beyond the TIFF page")


VIRTUAL_RASTER = ArtifactTypeSpec(
    key=ArtifactTypeKey("image.virtual_raster", 1),
    title="Virtual raster",
    payload_schema=cast(JsonObject, VirtualRaster.model_json_schema()),
    references=(
        ArtifactReferenceContract(path=("source",), target=TIFF_FILE.key, shape="one"),
    ),
    preview_kind=ArtifactPreviewKind.TIFF,
)

VIRTUAL_RASTER_ARTIFACT = inline_model_artifact(VIRTUAL_RASTER, VirtualRaster)
note_declaration(VirtualRaster, VIRTUAL_RASTER.key)


def is_virtual_raster_artifact(artifact: ArtifactObject) -> bool:
    """Whether ``artifact`` is an ``image.virtual_raster@1`` descriptor."""

    return (
        artifact.artifact_type == VIRTUAL_RASTER.key.id
        and artifact.schema_version == VIRTUAL_RASTER.key.schema_version
    )


class RasterTransform[ConfigT: BaseModel](ABC):
    """One plugin-registered, geometry-preserving pixel transform."""

    transform_id: ClassVar[str]
    version: ClassVar[int] = 1
    implementation_revision: ClassVar[str] = "1"
    config_model: ClassVar[type[Any]]

    @property
    def key(self) -> tuple[str, int]:
        return (self.transform_id, self.version)

    def parse_config(self, raw: JsonObject) -> ConfigT:
        try:
            return cast(ConfigT, self.config_model.model_validate(raw))
        except ValidationError as exc:
            raise UserFacingNodeError(
                f"Invalid configuration for raster transform "
                f"{self.transform_id}@{self.version}: {exc}"
            ) from exc

    def halo_px(self, config: ConfigT, *, scale: float = 1.0) -> int:
        """Margin in scaled pixels needed around a tile to avoid border seams."""

        del config, scale
        return 0

    @abstractmethod
    def apply(
        self,
        png: bytes,
        config: ConfigT,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
    ) -> bytes:
        """Transform one PNG buffer while preserving exact ``(width, height)``."""


def resolve_raster_steps(
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
) -> list[tuple[RasterTransform[Any], BaseModel]]:
    """Resolve and validate every step against the registered transforms."""

    resolved: list[tuple[RasterTransform[Any], BaseModel]] = []
    for step in steps:
        transform = transforms.get(step.key)
        if transform is None:
            raise UserFacingNodeError(
                f"Unknown raster transform {step.transform_id}@{step.version}"
            )
        resolved.append((transform, transform.parse_config(step.config)))
    return resolved


def total_halo_px(
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    *,
    scale: float = 1.0,
) -> int:
    """Cumulative context margin needed across a sequence of raster steps."""

    total = 0
    for transform, parsed in resolve_raster_steps(steps, transforms):
        total += max(0, transform.halo_px(parsed, scale=scale))
    return total


def apply_raster_steps(
    png: bytes,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    *,
    width: int,
    height: int,
    scale: float = 1.0,
) -> bytes:
    """Apply an ordered chain of registered raster transforms to a PNG window."""

    if not steps:
        return png
    current = png
    for transform, parsed in resolve_raster_steps(steps, transforms):
        current = transform.apply(
            current,
            parsed,
            width=width,
            height=height,
            scale=scale,
        )
    return current


def masks_digest(
    masks: Sequence[RasterMask],
    *,
    mask_revision: str | None = None,
) -> str:
    """Stable 64-hex digest identifying one ordered stack of spatial masks."""

    payload = {
        "revision": mask_revision or "1",
        "masks": [
            {
                "artifact_id": str(mask.features.artifact_id),
                "content_hash": mask.features.content_hash,
                "page": mask.page,
                "invert": mask.invert,
                "simplify_tolerance_px": mask.simplify_tolerance_px,
                "fill": list(mask.fill),
            }
            for mask in masks
        ],
    }
    encoded = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def derived_raster_digest(
    source_sha256: str,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    *,
    masks: Sequence[RasterMask] = (),
    mask_revision: str | None = None,
) -> str:
    """Stable 64-hex digest identifying ``source_sha256`` after ``steps`` and ``masks``.

    An empty step and mask list returns ``source_sha256`` verbatim so unmodified
    sources share exact cache entries with the raw TIFF.
    """

    if not steps and not masks:
        return source_sha256
    resolved = resolve_raster_steps(steps, transforms)
    payload: dict[str, Any] = {
        "source_sha256": source_sha256,
        "steps": [
            {
                "id": transform.transform_id,
                "version": transform.version,
                "revision": transform.implementation_revision,
                "config": parsed.model_dump(mode="json"),
            }
            for transform, parsed in resolved
        ],
    }
    if masks:
        payload["masks_digest"] = masks_digest(masks, mask_revision=mask_revision)
    encoded = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


__all__ = [
    "MAX_VIRTUAL_RASTER_MASKS",
    "MAX_VIRTUAL_RASTER_STEPS",
    "RasterMask",
    "RasterTransform",
    "RasterTransformStep",
    "VIRTUAL_RASTER",
    "VIRTUAL_RASTER_ARTIFACT",
    "VirtualRaster",
    "apply_raster_steps",
    "derived_raster_digest",
    "is_virtual_raster_artifact",
    "masks_digest",
    "resolve_raster_steps",
    "total_halo_px",
]
