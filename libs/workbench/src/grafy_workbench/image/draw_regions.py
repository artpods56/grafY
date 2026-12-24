from io import BytesIO
from pathlib import PurePosixPath
from typing import Annotated, Literal, final, override
import zlib

from PIL import Image, ImageDraw, ImageFont

from grafy_core.contracts.artifacts import ImageRegionSet
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.artifacts.documents import RasterImage
from grafy_core.nodes import Node, NodeExecutionContext
from pydantic import Field, StrictStr, field_validator

from grafy_workbench.image.declaration import IMAGES
from grafy_workbench.image.open_image import (
    DrawRegionsError,
    normalize_kinds,
    open_image,
)


_KIND_COLORS: dict[str, tuple[int, int, int]] = {
    "text": (59, 130, 246),
    "title": (239, 68, 68),
    "header": (168, 85, 247),
    "footer": (168, 85, 247),
    "table": (34, 197, 94),
    "image": (249, 115, 22),
    "caption": (234, 179, 8),
    "list": (20, 184, 166),
    "equation": (236, 72, 153),
    "code": (100, 116, 139),
    "aside_text": (14, 165, 233),
    "references": (132, 204, 22),
    "signature": (217, 70, 239),
}
_FALLBACK = (
    (59, 130, 246),
    (239, 68, 68),
    (34, 197, 94),
    (249, 115, 22),
    (168, 85, 247),
    (20, 184, 166),
)


class DrawRegionsConfig(NodeConfig):
    page: int = Field(
        default=0,
        ge=0,
        description="Page whose boxes to draw. A single image is page 0.",
    )
    kinds: StrictStr | None = Field(
        default=None,
        description=(
            "Comma-separated region kinds to draw, such as table,title. "
            "Unset draws every kind."
        ),
    )

    _validate_kinds = field_validator("kinds")(normalize_kinds)

    line_width: int = Field(
        default=3, ge=1, le=50, description="Box outline width in output pixels."
    )
    fill_opacity: float = Field(
        default=0.15,
        ge=0.0,
        le=1.0,
        description="Opacity of the translucent box fill. 0 draws outlines only.",
        json_schema_extra=field_ui(widget="slider"),
    )
    label_text: Literal["kind", "label", "none"] = Field(
        default="kind",
        description="Text drawn above each box: the region kind, its label, or nothing.",
        json_schema_extra=field_ui(
            enum_labels={"kind": "Region kind", "label": "Region label", "none": "None"}
        ),
    )


class DrawRegionsInput(NodeInput):
    image: Annotated[
        RasterImage,
        Field(title="Image", description="Raster image to draw on."),
    ]
    regions: Annotated[
        ImageRegionSet,
        Field(
            title="Boxes",
            description="Boxes to draw, scaled from their coordinate space to the image size.",
        ),
    ]


class DrawRegionsOutput(NodeOutput):
    image: Annotated[
        RasterImage,
        Field(
            title="Image",
            description="PNG copy of the input image with regions drawn on top.",
        ),
    ]


def render_regions(
    image: Image.Image, regions: ImageRegionSet, config: DrawRegionsConfig
) -> bytes:
    page = regions.page(config.page)
    if page is None:
        raise DrawRegionsError(
            f"Region set has no page {config.page}; available pages: "
            + ", ".join(str(page.index) for page in regions.pages)
        )
    base = image.convert("RGBA")
    overlay = Image.new("RGBA", image.size)
    draw = ImageDraw.Draw(overlay)
    font = ImageFont.load_default(size=max(10, round(min(image.size) / 60)))
    sx = image.width / page.width
    sy = image.height / page.height
    kinds = set(config.kinds.split(",")) if config.kinds is not None else None
    for region in regions.regions:
        if region.page != config.page or (
            kinds is not None and region.kind not in kinds
        ):
            continue
        left = region.x0 * sx
        top = region.y0 * sy
        if left >= image.width or top >= image.height:
            continue
        left = max(0, min(left, image.width - 1))
        top = max(0, min(top, image.height - 1))
        right = max(0, min(region.x1 * sx, image.width - 1))
        bottom = max(0, min(region.y1 * sy, image.height - 1))
        rgb = _KIND_COLORS.get(region.kind)
        if rgb is None:
            rgb = _FALLBACK[zlib.crc32(region.kind.encode()) % len(_FALLBACK)]
        box = (left, top, right, bottom)
        if config.fill_opacity > 0:
            draw.rectangle(box, fill=(*rgb, round(config.fill_opacity * 255)))
        draw.rectangle(box, outline=(*rgb, 255), width=config.line_width)
        text = None
        if config.label_text == "kind":
            text = region.kind
        elif config.label_text == "label":
            text = region.label
        if text:
            if len(text) > 60:
                text = text[:59] + "…"
            text_left, text_top, text_right, text_bottom = draw.textbbox(
                (0, 0), text, font=font
            )
            text_width = text_right - text_left
            text_height = text_bottom - text_top
            y = top - text_height - 2
            if y < 0:
                y = top
            draw.rectangle(
                (left, y, left + text_width + 2, y + text_height + 2),
                fill=(*rgb, 255),
            )
            draw.text(
                (left + 1 - text_left, y + 1 - text_top),
                text,
                font=font,
                fill=(255, 255, 255, 255),
            )
    result = Image.alpha_composite(base, overlay)
    if "A" not in image.getbands():
        result = result.convert("RGB")
    output = BytesIO()
    result.save(output, format="PNG")
    return output.getvalue()


@IMAGES.node(
    operator_id="image.draw_regions",
    version=1,
    title="Draw boxes",
)
@final
class DrawRegionsNode(Node[DrawRegionsConfig, DrawRegionsInput, DrawRegionsOutput]):
    """Draws the boxes from a reading onto the page."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: DrawRegionsConfig,
        inputs: DrawRegionsInput,
        /,
    ) -> DrawRegionsOutput:
        await context.progress("Drawing boxes…")
        image = await open_image(inputs.image)
        filename = "regions.png"
        if inputs.image.filename:
            filename = f"{PurePosixPath(inputs.image.filename).stem}-regions.png"
        return DrawRegionsOutput(
            image=RasterImage.from_content(
                render_regions(image, inputs.regions, config),
                content_type="image/png",
                filename=filename,
            )
        )
