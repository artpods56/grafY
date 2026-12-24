"""Geo pane specifications and Mercator-projected Pillow drawing."""

import math
from dataclasses import dataclass
from typing import Literal

from PIL import Image, ImageDraw
from PIL.Image import Image as PILImage

from grafy_api.features.renders.draw.camera import MapCamera, MapViewportSpec
from grafy_api.features.renders.draw.primitives import (
    ACCENT,
    DIVIDER,
    MAP_BG,
    SUBTLE,
    SURFACE,
    TEXT,
    CandidateSpec,
    Fonts,
    blend,
    clip_text,
    decode_png,
)


@dataclass(frozen=True, slots=True)
class GeoFeatureSpec:
    index: int
    kind: Literal["point", "line", "polygon", "other"]
    points: tuple[tuple[float, float], ...]
    rings: tuple[tuple[tuple[float, float], ...], ...]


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


_FOOTER_HEIGHT = 22


def geo_camera(
    viewport: MapViewportSpec | None,
    fit_bounds: tuple[float, float, float, float] | None,
    width: int,
    height: int,
) -> MapCamera:
    """The camera of a geo pane body, whose map sits above the footer."""
    map_height = max(1, height - _FOOTER_HEIGHT)
    if viewport is not None:
        return MapCamera.at(viewport, width, map_height)
    return MapCamera.fitting(fit_bounds, width, map_height)


def _pixel_edge(value: float) -> int:
    """The first pixel at or after an edge.

    Both sides of an edge round the same way, so adjacent tiles neither overlap
    nor leave a gap. The epsilon absorbs floating-point noise.
    """
    return math.ceil(value - 1e-6)


def _paste_picture(canvas: PILImage, raster: RasterSpec, camera: MapCamera) -> None:
    """Stretch one picture over its bounds on a north-up canvas."""
    picture = decode_png(raster.png)
    if picture is None:
        return
    west, south, east, north = raster.bounds
    min_x, min_y = camera.offset(west, north)
    max_x, max_y = camera.offset(east, south)
    left = _pixel_edge(canvas.width / 2 + min_x)
    top = _pixel_edge(canvas.height / 2 + min_y)
    w = max(1, _pixel_edge(canvas.width / 2 + max_x) - left)
    h = max(1, _pixel_edge(canvas.height / 2 + max_y) - top)
    # Sample only the visible part. At high zoom a whole sheet can
    # project to billions of pixels even in a small review pane.
    x0, y0 = max(0, left), max(0, top)
    x1, y1 = min(canvas.width, left + w), min(canvas.height, top + h)
    if x1 <= x0 or y1 <= y0:
        return
    box = (
        (x0 - left) * picture.width / w,
        (y0 - top) * picture.height / h,
        (x1 - left) * picture.width / w,
        (y1 - top) * picture.height / h,
    )
    resized = picture.resize((x1 - x0, y1 - y0), Image.Resampling.BILINEAR, box=box)
    canvas.paste(resized, (x0, y0))


def _composite_raster_layer(
    image: PILImage, layer: RasterLayerSpec, camera: MapCamera
) -> None:
    """Assemble the layer at full opacity, then blend it onto the pane once."""
    margin_x = margin_y = 0
    if camera.bearing:
        half_w, half_h = camera.north_up_half_size()
        margin_x = max(0, math.ceil(half_w - camera.width / 2))
        margin_y = max(0, math.ceil(half_h - camera.height / 2))
    canvas = Image.new(
        "RGBA", (camera.width + 2 * margin_x, camera.height + 2 * margin_y)
    )
    for picture in layer.pictures:
        _paste_picture(canvas, picture, camera)
    if camera.bearing:
        # Pillow turns counterclockwise, the camera clockwise.
        canvas = canvas.rotate(
            -math.degrees(camera.bearing), resample=Image.Resampling.BILINEAR
        ).crop((margin_x, margin_y, margin_x + camera.width, margin_y + camera.height))
    alpha = canvas.getchannel("A").point(
        [round(value * layer.opacity) for value in range(256)]
    )
    image.paste(canvas.convert("RGB"), (0, 0), alpha)


def draw_geo_pane(spec: GeoPaneSpec, width: int, height: int, fonts: Fonts) -> PILImage:
    image = Image.new("RGB", (width, height), MAP_BG)
    draw = ImageDraw.Draw(image)
    body_h = height - _FOOTER_HEIGHT
    camera = geo_camera(spec.viewport, spec.fit_bounds, width, height)
    project = camera.project

    for raster_layer in spec.raster:
        _composite_raster_layer(image, raster_layer, camera)

    # Vector features.
    for layer in spec.layers:
        for feature in layer.features:
            selected = feature.index in spec.selected_indices
            if feature.kind == "point" and feature.points:
                px, py = project(*feature.points[0])
                radius = 6 if selected else 4
                draw.ellipse(
                    (px - radius, py - radius, px + radius, py + radius),
                    fill="#F59E0B" if selected else ACCENT,
                    outline=SURFACE,
                    width=1,
                )
            elif feature.kind == "line" and len(feature.points) >= 2:
                points = [project(lon, lat) for lon, lat in feature.points]
                draw.line(
                    points,
                    fill="#F59E0B" if selected else ACCENT,
                    width=3 if selected else 2,
                )
            elif feature.kind == "polygon" and feature.rings:
                for ring in feature.rings:
                    if len(ring) < 3:
                        continue
                    points = [project(lon, lat) for lon, lat in ring]
                    fill_color = "#F59E0B" if selected else ACCENT
                    draw.polygon(
                        points,
                        fill=blend(fill_color, 90, MAP_BG),
                        outline=fill_color,
                    )

    # Numbered candidate pins.
    for number, candidate in enumerate(spec.candidates, start=1):
        if candidate.lon is None or candidate.lat is None:
            continue
        px, py = project(candidate.lon, candidate.lat)
        radius = 9
        draw.ellipse(
            (px - radius, py - radius, px + radius, py + radius),
            fill=TEXT,
            outline=SURFACE,
            width=2,
        )
        label = str(number)
        lw = draw.textlength(label, font=fonts.body)
        draw.text((px - lw / 2, py - 6), label, font=fonts.body, fill=SURFACE)

    draw.rectangle((0, body_h, width, height), fill=SURFACE)
    draw.line((0, body_h, width, body_h), fill=DIVIDER, width=1)
    footer = f"{spec.feature_count} features"
    if spec.truncated:
        footer += " — truncated"
    footer = f"{footer}   {spec.bounds_text}"
    draw.text(
        (8, body_h + 5),
        clip_text(draw, footer, fonts.small, width - 16),
        font=fonts.small,
        fill=SUBTLE,
    )
    return image


__all__ = [
    "GeoFeatureSpec",
    "GeoLayerSpec",
    "GeoPaneSpec",
    "RasterLayerSpec",
    "RasterSpec",
    "draw_geo_pane",
    "geo_camera",
]
