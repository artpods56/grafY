from grafy_core.artifact_contracts import RASTER_IMAGE
from grafy_core.raster_transforms import VIRTUAL_RASTER
from grafy_core.file_contracts import (
    BMP_FILE,
    JPEG_FILE,
    PNG_FILE,
    TIFF_FILE,
    WEBP_FILE,
)
from grafy_core.plugins import Plugin


IMAGES = Plugin(
    slug="external.image",
    title="Image",
)
IMAGES.register_artifact_type_dependency(PNG_FILE)
IMAGES.register_artifact_type_dependency(JPEG_FILE)
IMAGES.register_artifact_type_dependency(WEBP_FILE)
IMAGES.register_artifact_type_dependency(TIFF_FILE)
IMAGES.register_artifact_type_dependency(BMP_FILE)

IMAGES.register_artifact_type_dependency(RASTER_IMAGE)
IMAGES.register_artifact_type_dependency(VIRTUAL_RASTER)
