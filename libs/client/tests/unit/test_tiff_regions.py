"""The hand-written TIFF region methods of the artifacts namespace."""

import base64
import json
from urllib.parse import parse_qs
from uuid import UUID

import httpx
import pytest
from grafy_client import GrafyClient, GrafyClientError, wire
from grafy_testkit.http.transport import FakeTransport

WORKSPACE_ID = UUID("11111111-1111-4111-8111-111111111111")
ARTIFACT_ID = UUID("66666666-6666-4666-8666-666666666666")
PATCHED_ARTIFACT_ID = UUID("77777777-7777-4777-8777-777777777777")

PNG = b"\x89PNG-region-picture"
PNG_BASE64 = base64.b64encode(PNG).decode()

INSPECTION = {
    "artifact_id": str(ARTIFACT_ID),
    "artifact_type": "ocr.tiff_recognized_text",
    "content_hash": "a" * 64,
    "total_regions": 2,
    "window": {"page": 0, "col": 0, "row": 0, "width": 600, "height": 400},
    "crop": {
        "x": 100,
        "y": 20,
        "width": 80,
        "height": 40,
        "output_width": 80,
        "output_height": 40,
        "scale": 1.0,
    },
    "drawn_on": "source",
    "detail": "native",
    "visible_regions": [
        {
            "index": 0,
            "bbox": [50.0, 50.0, 150.0, 80.0],
            "polygon": [[50, 50], [150, 50], [150, 80], [50, 80]],
            "text": "N0wa",
            "score": 0.5,
            "reading_text": None,
            "reading_confidence": None,
            "reading_model": None,
            "clipped": False,
        }
    ],
    "visible_truncated": False,
    "suggested_tiles": [
        {"x": 0, "y": 0, "width": 600, "height": 400, "region_count": 2}
    ],
    "tiles_truncated": False,
}

RECEIPT = {
    "artifact_id": str(PATCHED_ARTIFACT_ID),
    "artifact_type": "ocr.tiff_recognized_text",
    "content_hash": "b" * 64,
    "derived_from_artifact_id": str(ARTIFACT_ID),
    "total_regions": 3,
    "index_map": [0, 1],
    "added_indices": [2],
    "modified_indices": [0],
    "deleted_base_indices": [],
    "op_counts": {"set_text": 1, "add": 1},
    "created_at": "2026-11-26T04:00:00Z",
}


@pytest.mark.asyncio
async def test_inspect_tiff_regions_returns_the_picture_and_its_inspection(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(200, json={"png_base64": PNG_BASE64, "inspection": INSPECTION})
    )

    result = await client.artifacts.inspect_tiff_regions(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.InspectTiffRegionsRequest(x=100, y=20, width=80, height=40),
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/regions/inspect"
    )
    assert json.loads(request.content) == {"x": 100, "y": 20, "width": 80, "height": 40}
    assert result.png == PNG
    assert result.inspection.artifact_id == ARTIFACT_ID
    assert result.inspection.crop.width == 80
    assert [region.index for region in result.inspection.visible_regions] == [0]
    assert result.inspection.visible_regions[0].reading_text is None


@pytest.mark.asyncio
async def test_patch_tiff_regions_returns_the_receipt_and_the_decoded_preview(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            201,
            json={
                "receipt": RECEIPT,
                "preview": {"png_base64": PNG_BASE64, "inspection": INSPECTION},
                "preview_error": None,
            },
        )
    )

    result = await client.artifacts.patch_tiff_regions(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchTiffRegionsRequest(
            expected_content_hash="a" * 64,
            ops=[
                wire.SetRegionTextOp(op="set_text", index=0, text="Nowa"),
                wire.AddRegionOp(op="add", box=(320, 50, 400, 80)),
            ],
            note="Checked against the scan",
            preview_crop=wire.InspectTiffRegionsRequest(),
        ),
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/regions/patch"
    )
    assert json.loads(request.content) == {
        "expected_content_hash": "a" * 64,
        "ops": [
            {"op": "set_text", "index": 0, "text": "Nowa"},
            {"op": "add", "box": [320.0, 50.0, 400.0, 80.0]},
        ],
        "note": "Checked against the scan",
        "preview_crop": {},
    }
    assert result.receipt.artifact_id == PATCHED_ARTIFACT_ID
    assert result.receipt.index_map == [0, 1]
    assert result.receipt.added_indices == [2]
    assert result.preview is not None
    assert result.preview.png == PNG
    assert result.preview.inspection.total_regions == 2
    assert result.preview_error is None


@pytest.mark.asyncio
async def test_patch_tiff_regions_without_a_preview_reports_the_preview_error(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            201,
            json={
                "receipt": RECEIPT,
                "preview": None,
                "preview_error": "The tiler is busy; retry later",
            },
        )
    )

    result = await client.artifacts.patch_tiff_regions(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchTiffRegionsRequest(ops=[wire.DeleteRegionOp(op="delete", index=0)]),
    )

    assert result.receipt.artifact_id == PATCHED_ARTIFACT_ID
    assert result.preview is None
    assert result.preview_error == "The tiler is busy; retry later"


@pytest.mark.asyncio
async def test_inspect_tiff_regions_rejects_an_invalid_base64_picture(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            200,
            json={"png_base64": "not valid base64!!!", "inspection": INSPECTION},
        )
    )

    with pytest.raises(GrafyClientError, match="base64"):
        await client.artifacts.inspect_tiff_regions(
            WORKSPACE_ID, ARTIFACT_ID, wire.InspectTiffRegionsRequest()
        )


@pytest.mark.asyncio
async def test_patch_tiff_regions_rejects_an_invalid_base64_preview(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            201,
            json={
                "receipt": RECEIPT,
                "preview": {
                    "png_base64": "not valid base64!!!",
                    "inspection": INSPECTION,
                },
                "preview_error": None,
            },
        )
    )

    with pytest.raises(GrafyClientError, match="base64"):
        await client.artifacts.patch_tiff_regions(
            WORKSPACE_ID,
            ARTIFACT_ID,
            wire.PatchTiffRegionsRequest(
                ops=[wire.DeleteRegionOp(op="delete", index=0)]
            ),
        )


@pytest.mark.asyncio
async def test_a_set_text_op_keeps_an_explicit_null_text_in_the_payload(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(
        httpx.Response(
            201,
            json={"receipt": RECEIPT, "preview": None, "preview_error": None},
        )
    )

    await client.artifacts.patch_tiff_regions(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchTiffRegionsRequest(
            ops=[wire.SetRegionTextOp(op="set_text", index=0, text=None)]
        ),
    )

    (request,) = transport.calls
    assert json.loads(request.content) == {
        "ops": [{"op": "set_text", "index": 0, "text": None}]
    }


GEO_PATCH_RECEIPT = {
    "artifact_id": str(PATCHED_ARTIFACT_ID),
    "artifact_type": "geo.feature_collection",
    "content_hash": "b" * 64,
    "derived_from_artifact_id": str(ARTIFACT_ID),
    "total_features": 3,
    "bounds": [2.0, 2.0, 10.0, 20.0],
    "added_indices": [2],
    "modified_indices": [0, 1],
    "deleted_base_indices": [2],
    "op_counts": {"set_geometry": 1, "set_properties": 1, "add": 1},
    "created_at": "2026-11-26T04:00:00Z",
}

REGION_DIFF = {
    "base_artifact_id": str(ARTIFACT_ID),
    "target_artifact_id": str(PATCHED_ARTIFACT_ID),
    "base_artifact_type": "ocr.tiff_recognized_text",
    "target_artifact_type": "ocr.tiff_recognized_text",
    "method": "patch_metadata",
    "summary": {
        "added": 1,
        "deleted": 0,
        "modified": 1,
        "unchanged": 1,
        "base_total": 2,
        "target_total": 3,
    },
    "added": [
        {
            "index": 2,
            "polygon": [[320, 50], [400, 50], [400, 80], [320, 80]],
            "text": None,
            "reading_text": None,
        }
    ],
    "deleted": [],
    "modified": [
        {
            "base_index": 0,
            "target_index": 0,
            "geometry_changed": False,
            "text_changed": True,
            "base_polygon": [[50, 50], [150, 50], [150, 80], [50, 80]],
            "target_polygon": [[50, 50], [150, 50], [150, 80], [50, 80]],
            "base_text": "N0wa",
            "target_text": "Nowa",
            "base_reading_text": "Nowa",
            "target_reading_text": "Nowa",
        }
    ],
}


@pytest.mark.asyncio
async def test_patch_geo_features_keeps_explicit_nulls_in_the_payload(
    client: GrafyClient, transport: FakeTransport
) -> None:
    """``exclude_unset`` preserves ``geometry: null`` and JSON null properties."""
    transport.replies.append(httpx.Response(201, json=GEO_PATCH_RECEIPT))

    result = await client.artifacts.patch_geo_features(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchGeoFeaturesRequest(
            ops=[
                wire.SetGeometryOp(op="set_geometry", index=0, geometry=None),
                wire.SetPropertiesOp(
                    op="set_properties",
                    index=1,
                    properties={"name": "edited", "note": None},
                    remove=["obsolete"],
                ),
            ],
        ),
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/geo/patch"
    )
    body = json.loads(request.content)
    assert body == {
        "ops": [
            {"op": "set_geometry", "index": 0, "geometry": None},
            {
                "op": "set_properties",
                "index": 1,
                "properties": {"name": "edited", "note": None},
                "remove": ["obsolete"],
            },
        ],
    }
    assert result.artifact_id == PATCHED_ARTIFACT_ID
    assert result.derived_from_artifact_id == ARTIFACT_ID


@pytest.mark.asyncio
async def test_patch_geo_features_omits_unset_optional_fields(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(201, json=GEO_PATCH_RECEIPT))

    await client.artifacts.patch_geo_features(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchGeoFeaturesRequest(
            ops=[wire.DeleteFeatureOp(op="delete", index=0)],
        ),
    )

    (request,) = transport.calls
    assert json.loads(request.content) == {
        "ops": [{"op": "delete", "index": 0}],
    }


@pytest.mark.asyncio
async def test_diff_tiff_regions_omits_against_when_none(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(200, json=REGION_DIFF))

    result = await client.artifacts.diff_tiff_regions(WORKSPACE_ID, ARTIFACT_ID)

    (request,) = transport.calls
    assert request.method == "GET"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/regions/diff"
    )
    query = parse_qs(request.url.query.decode())
    assert query == {"baseline": ["parent"]}
    assert result.method == "patch_metadata"
    assert result.summary.added == 1


@pytest.mark.asyncio
async def test_diff_tiff_regions_sends_against_and_baseline_when_given(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(200, json=REGION_DIFF))

    await client.artifacts.diff_tiff_regions(
        WORKSPACE_ID,
        ARTIFACT_ID,
        against=PATCHED_ARTIFACT_ID,
        baseline="origin",
    )

    (request,) = transport.calls
    query = parse_qs(request.url.query.decode())
    assert query == {
        "against": [str(PATCHED_ARTIFACT_ID)],
        "baseline": ["origin"],
    }
