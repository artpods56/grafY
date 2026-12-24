from grafy_workbench.image import nodes, preprocess, select_tiff_window
from grafy_workbench.image.declaration import IMAGES
from grafy_workbench.image.transforms import IMAGE_TRANSFORMS

# Registered here, not beside the transforms, so that an operator which uses no
# transform does not carry them in its implementation identity.
for _transform in IMAGE_TRANSFORMS:
    IMAGES.register_raster_transform(_transform)


_ = (select_tiff_window, nodes, preprocess)


__all__ = ["IMAGES"]
