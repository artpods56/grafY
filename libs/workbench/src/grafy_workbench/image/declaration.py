from grafy_core.artifacts.documents import RASTER_IMAGE_ARTIFACT
from grafy_core.contracts.artifacts import IMAGE_REGIONS, ImageRegionSet
from grafy_core.contracts.files import (
    BMP_FILE,
    JPEG_FILE,
    PNG_FILE,
    TIFF_FILE,
    WEBP_FILE,
)
from grafy_core.plugins import Plugin
from grafy_core.raster.transforms import VIRTUAL_RASTER_ARTIFACT
from grafy_core.runtime.artifact_values import inline_model_artifact


IMAGES = Plugin(slug="image", title="Image")
IMAGES.register_artifact_type_dependency(PNG_FILE)
IMAGES.register_artifact_type_dependency(JPEG_FILE)
IMAGES.register_artifact_type_dependency(WEBP_FILE)
IMAGES.register_artifact_type_dependency(TIFF_FILE)
IMAGES.register_artifact_type_dependency(BMP_FILE)

IMAGES.register(RASTER_IMAGE_ARTIFACT)
IMAGES.register(VIRTUAL_RASTER_ARTIFACT)
IMAGES.register(inline_model_artifact(IMAGE_REGIONS, ImageRegionSet))
