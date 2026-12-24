from io import BytesIO
from pathlib import PurePosixPath
from typing import Annotated, final, override

from grafy_core.contracts.artifacts import ImageRegionSet
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.documents import RasterImage
from grafy_core.nodes import Node, NodeExecutionContext
from pydantic import Field, StrictStr, field_validator

from grafy_workbench.image.declaration import IMAGES
from grafy_workbench.image.open_image import (
    DrawRegionsError,
    normalize_kinds,
    open_image,
)


class CropRegionsConfig(NodeConfig):
    page: int = Field(
        default=0,
        ge=0,
        description="Page whose boxes to crop. A single image is page 0.",
    )
    kinds: StrictStr | None = Field(
        default="image",
        description=(
            "Comma-separated region kinds to crop, such as image,table. "
            "Unset crops every kind."
        ),
    )
    _validate_kinds = field_validator("kinds")(normalize_kinds)
    padding: int = Field(
        default=0,
        ge=0,
        le=500,
        description="Extra pixels kept around each box, in output pixels.",
    )


class CropRegionsInput(NodeInput):
    image: Annotated[RasterImage, Field(title="Image")]
    regions: Annotated[ImageRegionSet, Field(title="Boxes")]


class CropRegionsOutput(NodeOutput):
    crops: Annotated[
        list[RasterImage],
        Field(description="One PNG per matching box, in region order."),
    ]


@IMAGES.node(
    operator_id="image.crop_regions",
    version=1,
    title="Crop boxes",
)
@final
class CropRegionsNode(Node[CropRegionsConfig, CropRegionsInput, CropRegionsOutput]):
    """Cuts out each box as its own picture."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: CropRegionsConfig,
        inputs: CropRegionsInput,
        /,
    ) -> CropRegionsOutput:
        page = inputs.regions.page(config.page)
        if page is None:
            raise DrawRegionsError(
                f"Region set has no page {config.page}; available pages: "
                + ", ".join(str(page.index) for page in inputs.regions.pages)
            )
        image = await open_image(inputs.image)
        if image.mode not in ("RGB", "RGBA"):
            has_alpha = "A" in image.getbands() or "transparency" in image.info
            image = image.convert("RGBA" if has_alpha else "RGB")
        stem = "region"
        if inputs.image.filename:
            stem = PurePosixPath(inputs.image.filename).stem
        sx = image.width / page.width
        sy = image.height / page.height
        kinds = set(config.kinds.split(",")) if config.kinds is not None else None
        selected = [
            region
            for region in inputs.regions.regions
            if region.page == config.page and (kinds is None or region.kind in kinds)
        ]
        total = len(selected)
        if total == 1:
            await context.progress("Cropping regions…")
        crops: list[RasterImage] = []
        for index, region in enumerate(selected, start=1):
            if total > 1:
                await context.progress(
                    f"Cropping region {index} of {total}",
                    current=index,
                    total=total,
                )
            left = max(0, min(round(region.x0 * sx) - config.padding, image.width))
            top = max(0, min(round(region.y0 * sy) - config.padding, image.height))
            right = max(0, min(round(region.x1 * sx) + config.padding, image.width))
            bottom = max(0, min(round(region.y1 * sy) + config.padding, image.height))
            if right <= left or bottom <= top:
                continue
            output = BytesIO()
            image.crop((left, top, right, bottom)).save(output, format="PNG")
            crops.append(
                RasterImage.from_content(
                    output.getvalue(),
                    content_type="image/png",
                    filename=f"{stem}-{region.kind}-{len(crops)}.png",
                )
            )
        return CropRegionsOutput(crops=crops)
