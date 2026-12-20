"""Core contracts for compiled spatial polygon masks on virtual rasters.

``libs/core`` defines only the protocols so the API host and OCR runners can
classify and apply spatial masks without importing GIS libraries directly.
The concrete implementation lives in ``plugins/gis`` and registers itself on
``PluginRegistry`` via ``Plugin.register_raster_mask_compiler``.
"""

from collections.abc import Sequence
from typing import Literal, Protocol

from PIL import Image

from grafy_core.contracts.ocr import PixelAffine
from grafy_core.raster.transforms import RasterMask
from grafy_core.spatial.bounds import GeoBounds
from grafy_core.spatial.features import GeoFeatureCollection

MaskRelation = Literal["disjoint", "inside", "intersects"]


class CompiledPixelMask(Protocol):
    """Spatial mask compiled into one TIFF page's pixel coordinate space."""

    @property
    def fill(self) -> tuple[int, int, int]: ...

    @property
    def pixel_bounds(self) -> tuple[float, float, float, float] | None:
        """``(min_x, min_y, max_x, max_y)`` of the kept pixel region, or ``None`` if empty."""
        ...

    def classify_rect(
        self,
        left: float,
        top: float,
        right: float,
        bottom: float,
    ) -> MaskRelation:
        """Whether ``[left, right] x [top, bottom]`` is outside, inside, or crosses the kept area."""
        ...

    def rasterize_alpha(
        self,
        *,
        origin_x: float,
        origin_y: float,
        width: int,
        height: int,
        scale_x: float,
        scale_y: float,
    ) -> Image.Image:
        """Mode ``L`` alpha mask (255 = kept, 0 = masked out) for one raster buffer."""
        ...


class CompiledGeoMask(Protocol):
    """Spatial mask compiled in WGS84 / Web Mercator (EPSG:3857) for GIS tiles."""

    @property
    def fill(self) -> tuple[int, int, int]: ...

    def clip_bounds_wgs84(self, source_bounds: GeoBounds) -> GeoBounds | None:
        """Intersection of ``source_bounds`` with the kept area, or ``None`` if disjoint."""
        ...

    def classify_xyz_tile(self, z: int, x: int, y: int) -> MaskRelation:
        """Whether Web Mercator tile ``(z, x, y)`` is outside, inside, or crosses the kept area."""
        ...

    def rasterize_xyz_tile_alpha(
        self, z: int, x: int, y: int, *, size: int = 256
    ) -> Image.Image:
        """Mode ``L`` alpha mask (255 = kept, 0 = masked out) for one XYZ tile."""
        ...


class RasterMaskCompiler(Protocol):
    """Plugin-supplied compiler that builds cached pixel and geographic masks."""

    implementation_revision: str

    def compile_pixel_mask(
        self,
        layers: Sequence[tuple[GeoFeatureCollection, RasterMask]],
        *,
        affine: PixelAffine,
        crs: str,
        page_width: int,
        page_height: int,
    ) -> CompiledPixelMask: ...

    def compile_geo_mask(
        self,
        layers: Sequence[tuple[GeoFeatureCollection, RasterMask]],
    ) -> CompiledGeoMask: ...


__all__ = [
    "CompiledGeoMask",
    "CompiledPixelMask",
    "MaskRelation",
    "RasterMaskCompiler",
]
