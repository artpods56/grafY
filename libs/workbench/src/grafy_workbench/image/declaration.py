from grafy_core.contracts.files import TIFF_FILE
from grafy_core.plugins import Plugin


IMAGES = Plugin(slug="image", title="Image")
IMAGES.register_artifact_type_dependency(TIFF_FILE)
