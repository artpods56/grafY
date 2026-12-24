"""Region crops report progress for each region."""

from io import BytesIO

from PIL import Image

from grafy_core.contracts.artifacts import ImagePage, ImageRegion, ImageRegionSet
from grafy_core.artifacts.documents import RasterImage
from grafy_workbench.image.crop_regions import (
    CropRegionsConfig,
    CropRegionsInput,
    CropRegionsNode,
)
from grafy_testkit.fakes.progress import Reporter, context_for, messages_of


def png_image() -> RasterImage:
    output = BytesIO()
    Image.new("RGB", (20, 20), "white").save(output, format="PNG")
    return RasterImage.from_content(
        output.getvalue(), content_type="image/png", filename="page.png"
    )


async def test_cropping_counts_each_region() -> None:
    reporter = Reporter()
    regions = ImageRegionSet(
        pages=[ImagePage(index=0, width=20, height=20)],
        regions=[
            ImageRegion(page=0, x0=0, y0=0, x1=8, y1=8, kind="image"),
            ImageRegion(page=0, x0=8, y0=8, x1=16, y1=16, kind="image"),
        ],
    )
    output = await CropRegionsNode().run(
        context_for(reporter),
        CropRegionsConfig(),
        CropRegionsInput(image=png_image(), regions=regions),
    )
    assert len(output.crops) == 2
    assert messages_of(reporter) == [
        "Cropping region 1 of 2",
        "Cropping region 2 of 2",
    ]
    assert reporter.events[0][1:] == (1, 2)
    assert reporter.events[1][1:] == (2, 2)
