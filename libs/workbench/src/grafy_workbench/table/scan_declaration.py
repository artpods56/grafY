"""Keep scan dependencies local to the join, outside other table operators' digests."""

from grafy_core.artifacts.documents import (
    BmpFile,
    JpegFile,
    PngFile,
    RasterImage,
    TiffFile,
    WebpFile,
)
from grafy_core.contracts.artifacts import RASTER_IMAGE
from grafy_core.contracts.files import (
    BMP_FILE,
    JPEG_FILE,
    PNG_FILE,
    TIFF_FILE,
    WEBP_FILE,
)
from grafy_core.nodes import RefSequence
from grafy_workbench.table.declaration import TABLES as TABLES


ScanSequence = (
    RefSequence[JpegFile]
    | RefSequence[PngFile]
    | RefSequence[TiffFile]
    | RefSequence[WebpFile]
    | RefSequence[BmpFile]
    | RefSequence[RasterImage]
)
for _scan in (JPEG_FILE, PNG_FILE, TIFF_FILE, WEBP_FILE, BMP_FILE, RASTER_IMAGE):
    TABLES.register_artifact_type_dependency(_scan)
