"""Shared source-page metadata, validation, and PNG view construction."""

from dataclasses import dataclass
from io import BytesIO
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from PIL import Image, UnidentifiedImageError

from grafy_api.features.artifacts.source.contracts import (
    SourceKind,
    SourcePlacementResponse,
    SourceRegionResponse,
    SourceView,
    SourceViewResponse,
)
from grafy_api.features.artifacts.thumbnails.service import WIDE_INTEGER_MODES
from grafy_api.ports.tiler import ImageProxyError, WindowPlacement

_PNG_MODES = frozenset({"L", "LA", "RGB", "RGBA"})


@dataclass(frozen=True, slots=True)
class SourcePage:
    """What is known about one page before any pixels are read."""

    kind: SourceKind
    media_type: str
    page: int
    page_count: int
    width: int
    height: int
    georeferenced: bool = False
    bounds_wgs84: tuple[float, float, float, float] | None = None


@dataclass(frozen=True, slots=True)
class SourcePicture:
    """A finished PNG at its output size, from a source rectangle."""

    png: bytes
    width: int
    height: int
    scale: float


@dataclass(frozen=True, slots=True)
class DecodedSourceView:
    """Decoded page, shown rectangle, and picture before response metadata is built."""

    page: SourcePage
    region: SourceRegionResponse
    picture: SourcePicture


def source_media_type(artifact: ArtifactObject) -> str:
    return artifact.content_type.partition(";")[0].strip().lower()


def whole_page(page: SourcePage) -> SourceRegionResponse:
    return SourceRegionResponse(x=0, y=0, width=page.width, height=page.height)


def region_box(region: SourceRegionResponse) -> tuple[int, int, int, int]:
    return region.x, region.y, region.x + region.width, region.y + region.height


def check_region_bounds(region: SourceRegionResponse, page: SourcePage) -> None:
    if region.x + region.width > page.width or region.y + region.height > page.height:
        raise ImageProxyError(
            422,
            f"Region x={region.x} y={region.y} width={region.width} "
            f"height={region.height} is outside the page, which is "
            f"{page.width} x {page.height} pixels",
        )


def build_source_view(
    artifact_id: UUID,
    page: SourcePage,
    region: SourceRegionResponse,
    picture: SourcePicture,
    placement: SourcePlacementResponse | None,
) -> SourceView:
    return SourceView(
        picture.png,
        SourceViewResponse(
            artifact_id=artifact_id,
            source_kind=page.kind,
            media_type=page.media_type,
            page=page.page,
            page_count=page.page_count,
            source_width=page.width,
            source_height=page.height,
            region=region,
            output_width=picture.width,
            output_height=picture.height,
            scale=picture.scale,
            georeferenced=page.georeferenced,
            bounds_wgs84=page.bounds_wgs84,
            placement=placement,
        ),
    )


def source_placement(placement: WindowPlacement) -> SourcePlacementResponse | None:
    if placement.affine is None or placement.crs is None:
        return None
    return SourcePlacementResponse(affine=placement.affine, crs=placement.crs)


def _scale(width: int, height: int, max_edge: int) -> float:
    """Output pixels per source pixel: shrink to ``max_edge``, never enlarge."""
    return min(1.0, max_edge / max(width, height))


def _png_ready(image: Image.Image) -> Image.Image:
    """Grayscale or RGB(A) that PNG carries without a palette or a clipped range."""
    if image.mode in WIDE_INTEGER_MODES:
        # Pillow clips 16-bit samples to 255 on conversion; bring them into
        # range first or a 16-bit scan comes out white.
        return image.point(lambda value: value * (1 / 256)).convert("L")  # pyright: ignore[reportUnknownLambdaType, reportUnknownMemberType, reportUnknownVariableType]
    if image.mode in _PNG_MODES:
        return image
    return image.convert("RGBA" if image.has_transparency_data else "RGB")


def finish_image(
    image: Image.Image, region: SourceRegionResponse, max_edge: int
) -> SourcePicture:
    """Shrink a source-resolution crop to the output budget and encode it."""
    scale = _scale(region.width, region.height, max_edge)
    target = (max(1, round(region.width * scale)), max(1, round(region.height * scale)))
    ready = _png_ready(image)
    if ready.size != target:
        ready = ready.resize(target, Image.Resampling.LANCZOS)
    buffer = BytesIO()
    ready.save(buffer, format="PNG")
    return SourcePicture(buffer.getvalue(), target[0], target[1], scale)


def finish_tiler_image(
    body: bytes, region: SourceRegionResponse, max_edge: int
) -> SourcePicture:
    try:
        with Image.open(BytesIO(body)) as image:
            image.load()  # pyright: ignore[reportUnknownMemberType]
            return finish_image(image, region, max_edge)
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError) as exc:
        raise ImageProxyError(502, "Tiler returned an unreadable image") from exc
