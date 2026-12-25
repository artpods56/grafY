"""Geo pane drawing specifications shared by the drawer and the label placer."""

from dataclasses import dataclass
from typing import Literal

from grafy_api.features.renders.draw.camera import MapViewportSpec
from grafy_api.features.renders.draw.primitives import CandidateSpec


@dataclass(frozen=True, slots=True)
class GeoFeatureSpec:
    index: int
    kind: Literal["point", "line", "polygon", "other"]
    points: tuple[tuple[float, float], ...]
    rings: tuple[tuple[tuple[float, float], ...], ...]
    feature_id: str | None = None


@dataclass(frozen=True, slots=True)
class GeoLayerSpec:
    title: str
    features: tuple[GeoFeatureSpec, ...]
    bounds: tuple[float, float, float, float] | None


@dataclass(frozen=True, slots=True)
class RasterSpec:
    """One picture stretched over its bounds: a map tile or a whole sheet."""

    png: bytes
    bounds: tuple[float, float, float, float]


@dataclass(frozen=True, slots=True)
class RasterLayerSpec:
    """The pictures of one raster layer, which share the layer's opacity."""

    pictures: tuple[RasterSpec, ...]
    opacity: float = 1.0


@dataclass(frozen=True, slots=True)
class GeoPaneSpec:
    """A map to draw. ``fit_bounds`` frames it when there is no viewport."""

    layers: tuple[GeoLayerSpec, ...]
    raster: tuple[RasterLayerSpec, ...]
    viewport: MapViewportSpec | None
    fit_bounds: tuple[float, float, float, float] | None
    selected_indices: frozenset[int]
    candidates: tuple[CandidateSpec, ...]
    feature_count: int
    truncated: bool
    bounds_text: str
    label_features: Literal["none", "index", "id"] = "none"


__all__ = [
    "GeoFeatureSpec",
    "GeoLayerSpec",
    "GeoPaneSpec",
    "RasterLayerSpec",
    "RasterSpec",
]
