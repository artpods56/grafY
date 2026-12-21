from grafy_core.artifacts.documents import RASTER_IMAGE_ARTIFACT
from grafy_core.raster.transforms import VIRTUAL_RASTER_ARTIFACT
from grafy_core.raster.windows import TIFF_WINDOW_ARTIFACT

from grafy_workbench.image import select_tiff_window
from grafy_workbench.image.declaration import IMAGES

IMAGES.register(RASTER_IMAGE_ARTIFACT)
IMAGES.register(VIRTUAL_RASTER_ARTIFACT)
IMAGES.register(TIFF_WINDOW_ARTIFACT)


_ = select_tiff_window


__all__ = ["IMAGES"]
