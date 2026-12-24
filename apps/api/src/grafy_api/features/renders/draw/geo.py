"""Geo pane specifications and Mercator-projected Pillow drawing."""

import math
from dataclasses import dataclass
from typing import Literal

from PIL import Image, ImageDraw
from PIL.Image import Image as PILImage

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
    png: bytes
    bounds: tuple[float, float, float, float]
    opacity: float = 1.0


@dataclass(frozen=True, slots=True)
class MapViewportSpec:
    center_lon: float
    center_lat: float
    zoom: float
    bearing: float


@dataclass(frozen=True, slots=True)
class GeoPaneSpec:
    layers: tuple[GeoLayerSpec, ...]
    raster: tuple[RasterSpec, ...]
    viewport: MapViewportSpec | None
    selected_indices: frozenset[int]
    candidates: tuple[CandidateSpec, ...]
    feature_count: int
    truncated: bool
    bounds_text: str


def _mercator(lon: float, lat: float, world_size: float) -> tuple[float, float]:
    x = (lon + 180.0) / 360.0 * world_size
    clamped = max(-85.0, min(85.0, lat))
    s = math.sin(math.radians(clamped))
    y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * world_size
    return x, y


def draw_geo_pane(spec: GeoPaneSpec, width: int, height: int, fonts: Fonts) -> PILImage:
    image = Image.new("RGB", (width, height), MAP_BG)
    draw = ImageDraw.Draw(image)
    footer_h = 22
    body_h = height - footer_h

    all_bounds: list[tuple[float, float, float, float]] = []
    for layer in spec.layers:
        if layer.bounds is not None:
            all_bounds.append(layer.bounds)
    for raster in spec.raster:
        all_bounds.append(raster.bounds)

    world_size: float
    center_world: tuple[float, float]
    scale = 1.0
    bearing = 0.0
    if spec.viewport is not None:
        world_size = 256.0 * (2.0**spec.viewport.zoom)
        center_world = _mercator(
            spec.viewport.center_lon, spec.viewport.center_lat, world_size
        )
        bearing = math.radians(spec.viewport.bearing)
    else:
        # Auto-fit the layer bounds, measured in Mercator space because y is
        # not linear in latitude.
        if all_bounds:
            min_lon = min(b[0] for b in all_bounds)
            min_lat = min(b[1] for b in all_bounds)
            max_lon = max(b[2] for b in all_bounds)
            max_lat = max(b[3] for b in all_bounds)
        else:
            min_lon, min_lat, max_lon, max_lat = -1.0, -1.0, 1.0, 1.0
        world_size = 256.0 * 64.0
        corners = [
            _mercator(lon, lat, world_size)
            for lon, lat in ((min_lon, min_lat), (max_lon, max_lat))
        ]
        span_wx = max(1e-9, corners[1][0] - corners[0][0])
        span_wy = max(1e-9, corners[1][1] - corners[0][1])
        pad = 28.0
        scale = min((width - 2 * pad) / span_wx, (body_h - 2 * pad) / span_wy)
        center_world = _mercator(
            (min_lon + max_lon) / 2, (min_lat + max_lat) / 2, world_size
        )
    cos_b, sin_b = math.cos(bearing), math.sin(bearing)

    def project(lon: float, lat: float) -> tuple[float, float]:
        wx, wy = _mercator(lon, lat, world_size)
        dx, dy = wx - center_world[0], wy - center_world[1]
        rx = dx * cos_b - dy * sin_b
        ry = (dx * sin_b + dy * cos_b) if bearing else dy
        return width / 2 + rx * scale, body_h / 2 + ry * scale

    # Raster layers underneath, stretched over their bounds.
    for raster in spec.raster:
        picture = decode_png(raster.png)
        if picture is None:
            continue
        west, south, east, north = raster.bounds
        corners = [
            project(west, north),
            project(east, north),
            project(east, south),
            project(west, south),
        ]
        min_x = min(c[0] for c in corners)
        max_x = max(c[0] for c in corners)
        min_y = min(c[1] for c in corners)
        max_y = max(c[1] for c in corners)
        # Floor/ceil (not int truncation) so negative fractional edges align
        # without a one-pixel shift.
        left, top = math.floor(min_x), math.floor(min_y)
        w = max(1, math.ceil(max_x) - left)
        h = max(1, math.ceil(max_y) - top)
        # Sample only the visible part. At high zoom a whole sheet can
        # project to billions of pixels even in a small review pane.
        x0, y0 = max(0, left), max(0, top)
        x1, y1 = min(width, left + w), min(body_h, top + h)
        if x1 <= x0 or y1 <= y0:
            continue
        box = (
            (x0 - left) * picture.width / w,
            (y0 - top) * picture.height / h,
            (x1 - left) * picture.width / w,
            (y1 - top) * picture.height / h,
        )
        resized = picture.resize(
            (x1 - x0, y1 - y0), Image.Resampling.BILINEAR, box=box
        ).convert("RGB")
        if raster.opacity >= 1.0:
            image.paste(resized, (x0, y0))
        else:
            alpha = max(0, min(255, round(255 * raster.opacity)))
            image.paste(resized, (x0, y0), Image.new("L", resized.size, alpha))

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
    "MapViewportSpec",
    "RasterSpec",
    "draw_geo_pane",
]
