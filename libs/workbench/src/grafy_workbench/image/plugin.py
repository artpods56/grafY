from grafy_workbench.image import (
    draw_regions,
    crop_regions,
    preprocess,
    select_tiff_window,
)
from grafy_workbench.image.declaration import IMAGES as DECLARED
from grafy_workbench.image.transforms import IMAGE_TRANSFORMS


IMAGES = DECLARED.with_operators(
    draw_regions,
    crop_regions,
    preprocess,
    select_tiff_window,
)

# Registered here, not beside the transforms, so that an operator which uses no
# transform does not carry them in its implementation identity.
for _transform in IMAGE_TRANSFORMS:
    IMAGES.register_raster_transform(_transform)


__all__ = ["IMAGES"]
