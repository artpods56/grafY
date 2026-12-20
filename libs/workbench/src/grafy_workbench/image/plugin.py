from grafy_core.artifacts.documents import RASTER_IMAGE_ARTIFACT
from grafy_core.raster.transforms import VIRTUAL_RASTER_ARTIFACT

from grafy_workbench.image.declaration import IMAGES

IMAGES.register(RASTER_IMAGE_ARTIFACT)
IMAGES.register(VIRTUAL_RASTER_ARTIFACT)


__all__ = ["IMAGES"]
