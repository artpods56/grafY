"""Deferred pixel-preserving raster transforms and virtual TIFF rasters.

``libs/core`` defines only the generic contract and descriptor. Concrete image
algorithms live in plugins and register themselves into ``PluginRegistry`` so
neither core, API, nor the storage tiler depends on specific filters.
"""

from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
import hashlib
import json
from typing import Any, ClassVar, cast

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, ValidationError

from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactPreviewKind,
    ArtifactReferenceContract,
    ArtifactTypeKey,
    ArtifactTypeSpec,
    JsonObject,
)
from grafy_core.declared_values import note_declaration
from grafy_core.documents import TiffFile
from grafy_core.file_contracts import TIFF_FILE
from grafy_core.node_context import UserFacingNodeError
from grafy_core.node_ports import Ref
from grafy_core.runtime.artifact_values import inline_model_artifact

MAX_VIRTUAL_RASTER_STEPS = 32


class RasterTransformStep(BaseModel):
    """One deferred, versioned transform step recorded on a virtual raster."""

    model_config = ConfigDict(extra="forbid")

    transform_id: StrictStr = Field(min_length=1, max_length=128)
    version: StrictInt = Field(default=1, ge=1)
    config: JsonObject = Field(default_factory=dict)

    @property
    def key(self) -> tuple[str, int]:
        return (self.transform_id, self.version)


class VirtualRaster(BaseModel):
    """Lazy raster descriptor referencing a stored TIFF plus deferred pixel steps."""

    model_config = ConfigDict(extra="forbid")

    source: Ref[TiffFile]
    steps: list[RasterTransformStep] = Field(
        default_factory=list, max_length=MAX_VIRTUAL_RASTER_STEPS
    )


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


class RasterTransformContext(BaseModel):
    """Where the transformed buffer sits in the source raster's pixel space.

    ``origin_x``/``origin_y`` are the source-pixel corner coordinates of the
    buffer's top-left corner and may be negative when halo padding extends
    past the image edge. A buffer pixel ``(i, j)`` covers source pixels around
    ``(origin_x + i / scale, origin_y + j / scale)``. Transforms that depend on
    where a window lies (as opposed to shift-invariant pixel filters) read this
    context; the host passes ``None`` only when no position is known.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    origin_x: float = Field(allow_inf_nan=False)
    origin_y: float = Field(allow_inf_nan=False)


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
        context: RasterTransformContext | None = None,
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
    context: RasterTransformContext | None = None,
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
            context=context,
        )
    return current


def derived_raster_digest(
    source_sha256: str,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
) -> str:
    """Stable 64-hex digest identifying ``source_sha256`` after ``steps``.

    An empty step list returns ``source_sha256`` verbatim so unmodified sources
    share exact cache entries with the raw TIFF.
    """

    if not steps:
        return source_sha256
    resolved = resolve_raster_steps(steps, transforms)
    payload = {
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
    encoded = json.dumps(
        payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


__all__ = [
    "MAX_VIRTUAL_RASTER_STEPS",
    "RasterTransform",
    "RasterTransformContext",
    "RasterTransformStep",
    "VIRTUAL_RASTER",
    "VIRTUAL_RASTER_ARTIFACT",
    "VirtualRaster",
    "apply_raster_steps",
    "derived_raster_digest",
    "is_virtual_raster_artifact",
    "resolve_raster_steps",
    "total_halo_px",
]
