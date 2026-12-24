from grafy_core.contracts.artifacts import IMAGE_REGIONS, RASTER_IMAGE
from grafy_core.plugins import PluginRegistry
from grafy_core.raster.transforms import VIRTUAL_RASTER
from grafy_workbench.image.plugin import IMAGES


def test_image_plugin_preserves_catalog_identity_and_freezes() -> None:
    registry = PluginRegistry()
    registry.install(IMAGES)
    registry.freeze()

    assert IMAGES.slug == "image"
    assert {artifact.key for artifact in IMAGES.artifact_types} == {
        RASTER_IMAGE.key,
        VIRTUAL_RASTER.key,
        IMAGE_REGIONS.key,
    }
    assert RASTER_IMAGE.bundle.format == "binary-file"
    assert RASTER_IMAGE.bundle.version == 1
    assert {node.key for node in IMAGES.nodes} == {
        ("image.select_tiff_window", 1),
        ("image.draw_regions", 1),
        ("image.crop_regions", 1),
        ("image.preprocess", 1),
    }
