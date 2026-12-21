from __future__ import annotations

from typing import cast
from uuid import UUID

import pytest
from grafy_api.ports.tiler import ImageInfoResponse, ImageProxyError
from grafy_core.artifacts import ArtifactObject, JsonObject
from grafy_core.artifacts.documents import TiffFile
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.raster.transforms import (
    RasterTransformStep,
    VirtualRaster,
    derived_raster_digest,
)
from PIL import Image

from apps.api.tests.features.artifacts.raster_support import (
    IMAGE_TRANSFORMS_BY_KEY,
    TIFF_SHA,
    WS,
    grayscale,
    make,
)


async def test_info_uses_the_derived_digest_and_honors_if_none_match() -> None:
    harness = await make(
        Image.new("RGB", (64, 48), (20, 140, 200)), [grayscale()], max_level=0
    )
    raw = await harness.images.info(WS, harness.tiff.id, page=0, if_none_match=None)
    derived = await harness.images.info(
        WS, harness.virtual.id, page=0, if_none_match=None
    )
    assert ImageInfoResponse.model_validate_json(derived.body).width == 64
    assert derived.etag != raw.etag
    assert (
        derived_raster_digest(TIFF_SHA, [grayscale()], IMAGE_TRANSFORMS_BY_KEY)
        != TIFF_SHA
    )

    cached = await harness.images.info(
        WS, harness.virtual.id, page=0, if_none_match=derived.etag
    )
    assert cached.not_modified is True
    assert cached.body == b""
    assert cached.etag == derived.etag


async def test_resolution_errors_keep_their_statuses() -> None:
    image = Image.new("RGB", (16, 16), (1, 2, 3))
    harness = await make(image, [grayscale()], max_level=0)

    missing = UUID(int=99)
    with pytest.raises(ImageProxyError) as missing_info:
        await harness.images.info(WS, missing, page=0, if_none_match=None)
    assert missing_info.value.status == 404
    with pytest.raises(UserFacingNodeError, match="Artifact not found"):
        await harness.images.open_run_tiff_page(WS, missing, page=0)

    no_payload = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=None,
    )
    missing_root = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=UUID(int=77),
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[],
            ).model_dump(mode="json"),
        ),
    )
    png = ArtifactObject(
        workspace_id=WS,
        artifact_type="file.image",
        schema_version=1,
        content_type="image/png",
        bucket="bucket",
        object_key="workspace/scan.png",
        sha256="b" * 64,
        byte_size=10,
    )
    not_tiff = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=png.id,
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[],
            ).model_dump(mode="json"),
        ),
    )
    unknown = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=harness.tiff.id,
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[
                    RasterTransformStep(
                        transform_id="image.missing", version=1, config={}
                    )
                ],
            ).model_dump(mode="json"),
        ),
    )
    async with harness.uow:
        await harness.uow.artifacts.add(no_payload)
        await harness.uow.artifacts.add(missing_root)
        await harness.uow.artifacts.add(png)
        await harness.uow.artifacts.add(not_tiff)
        await harness.uow.artifacts.add(unknown)
        await harness.uow.commit()

    expected = (
        (no_payload.id, 422),
        (missing_root.id, 404),
        (not_tiff.id, 415),
        (unknown.id, 422),
    )
    for artifact_id, status in expected:
        with pytest.raises(ImageProxyError) as exc_info:
            await harness.images.info(WS, artifact_id, page=0, if_none_match=None)
        assert exc_info.value.status == status


async def test_cross_workspace_root_tiff_returns_404() -> None:
    other_ws = UUID("00000000-0000-0000-0000-000000000999")
    harness = await make(
        Image.new("RGB", (32, 32), (20, 40, 60)), [grayscale()], max_level=0
    )
    foreign_tiff = ArtifactObject(
        workspace_id=other_ws,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        bucket="bucket",
        object_key="foreign/scan.tif",
        sha256="c" * 64,
        byte_size=1024,
    )
    crafted_virtual = ArtifactObject(
        workspace_id=WS,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload=cast(
            JsonObject,
            VirtualRaster(
                source=Ref[TiffFile](
                    artifact_id=foreign_tiff.id,
                    artifact_type="file.tiff",
                    schema_version=1,
                ),
                steps=[grayscale()],
            ).model_dump(mode="json"),
        ),
    )
    async with harness.uow as uow:
        await uow.artifacts.add(foreign_tiff)
        await uow.artifacts.add(crafted_virtual)
        await uow.commit()

    with pytest.raises(ImageProxyError) as exc_info:
        await harness.images.info(WS, crafted_virtual.id, page=0, if_none_match=None)
    assert exc_info.value.status == 404


async def test_window_is_page_local_and_does_not_change_transform_digest() -> None:
    from apps.api.tests.features.artifacts.raster_support import (
        store_window,
        tiler_config,
    )
    from grafy_api.features.artifacts.images.targeting import TiffTargetResolver

    harness = await make(Image.new("RGB", (512, 512)), [grayscale()], max_level=9)
    artifact = await store_window(harness)
    resolver = TiffTargetResolver(
        harness.uow, tiler_config(), IMAGE_TRANSFORMS_BY_KEY, masking_available=True
    )

    target = await resolver.resolve(WS, artifact, page=0, unsupported_detail="TIFF")
    other = await resolver.resolve(WS, artifact, page=1, unsupported_detail="TIFF")
    source = await resolver.resolve(
        WS, harness.virtual, page=0, unsupported_detail="TIFF"
    )
    digest = resolver.digest(target, mask_revision=None)

    assert target.window is not None and target.window.col == 256
    assert other.window is None
    assert digest == resolver.digest(source, mask_revision=None)
