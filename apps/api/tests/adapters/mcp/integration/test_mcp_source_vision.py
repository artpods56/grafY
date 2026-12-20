"""MCP source vision: real image content and exact pixels, end to end.

Every call is a stateless Streamable HTTP JSON-RPC post with a real personal access
token, served through the real API, storage and REST routes. The pictures a tool
returns are base64-decoded off the wire and compared pixel for pixel with the image
that was uploaded. Rasters and PDFs are rendered by the real services. The tiler
needs rasterio and its own Python, so a TIFF's windows come from
``grafy_testkit.api.pixel_tiler``, which serves real pixels in the tiler's shapes.
"""

import base64
from io import BytesIO
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import wire
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.pixel_tiler import GEO_AFFINE, GEO_BOUNDS, GEO_CRS, PixelTiler
from grafy_testkit.api.sdk import TestSDK
from PIL import Image, ImageChops

SOURCE_TOOLS = {"get_source_info", "view_source_image", "view_source_region"}


def gradient(width: int, height: int) -> Image.Image:
    image = Image.new("RGB", (width, height))
    image.putdata(  # pyright: ignore[reportUnknownMemberType]
        [
            ((x * 7) % 256, (y * 13) % 256, (x + y * 3) % 256)
            for y in range(height)
            for x in range(width)
        ]
    )
    return image


def encoded(image: Image.Image, format: str, **options: object) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format=format, **options)
    return buffer.getvalue()


def identical(left: Image.Image, right: Image.Image) -> bool:
    return (
        left.size == right.size
        and ImageChops.difference(left.convert("RGB"), right.convert("RGB")).getbbox()
        is None
    )


def upload(stage: Stage, filename: str, content: bytes) -> str:
    uploaded = stage.ok(
        "upload_file",
        {"filename": filename, "content_base64": base64.b64encode(content).decode()},
        token=stage.editor_token,
    )
    return cast(str, uploaded["artifact_id"])


def picture(result: dict[str, Any]) -> tuple[Image.Image, dict[str, Any]]:
    """The decoded image block and its description, from one tool result."""
    assert not result.get("isError"), result
    blocks = cast(list[dict[str, Any]], result["content"])
    assert [block["type"] for block in blocks] == ["image", "text"]
    assert blocks[0]["mimeType"] == "image/png"
    image = Image.open(BytesIO(base64.b64decode(blocks[0]["data"], validate=True)))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    meta = cast(dict[str, Any], result["structuredContent"])
    assert meta["output_width"], meta
    assert (meta["output_width"], meta["output_height"]) == image.size
    return image, meta


def error_text(result: dict[str, Any]) -> str:
    assert result.get("isError") is True, result
    return " ".join(
        block["text"]
        for block in cast(list[dict[str, Any]], result["content"])
        if block["type"] == "text"
    )


def test_source_tools_are_read_only_and_advertised(tmp_path: Path) -> None:
    with stage_for(tmp_path, "vision-tools.sqlite3") as stage:
        listed = stage.rpc("tools/list", {}, token=stage.reader_token)
    tools = {tool["name"]: tool for tool in listed.json()["result"]["tools"]}
    assert SOURCE_TOOLS <= tools.keys()
    for name in SOURCE_TOOLS:
        assert tools[name]["annotations"]["readOnlyHint"] is True
    region = tools["view_source_region"]["inputSchema"]
    assert {"artifact_id", "x", "y", "width", "height"} <= set(region["required"])
    assert region["properties"]["max_edge"]["maximum"] == 1024


def test_a_raster_overview_and_exact_region_come_back_as_pixels(
    tmp_path: Path,
) -> None:
    source = gradient(1200, 900)
    with stage_for(tmp_path, "vision-raster.sqlite3") as stage:
        artifact_id = upload(stage, "plate.png", encoded(source, "PNG"))
        token = stage.reader_token

        info = stage.ok("get_source_info", {"artifact_id": artifact_id}, token=token)
        assert (info["source_kind"], info["width"], info["height"]) == (
            "raster",
            1200,
            900,
        )
        assert info["page_count"] == 1
        assert info["max_region_pixels"] == 1_000_000

        overview, meta = picture(
            stage.tool(
                "view_source_image",
                {"artifact_id": artifact_id, "max_edge": 300},
                token=token,
            )
        )
        assert overview.size == (300, 225)
        assert meta["scale"] == 0.25
        assert meta["region"] == {"x": 0, "y": 0, "width": 1200, "height": 900}
        assert (meta["source_width"], meta["source_height"]) == (1200, 900)
        assert meta["artifact_id"] == artifact_id
        assert identical(overview, source.resize((300, 225), Image.Resampling.LANCZOS))

        crop, meta = picture(
            stage.tool(
                "view_source_region",
                {
                    "artifact_id": artifact_id,
                    "x": 305,
                    "y": 211,
                    "width": 97,
                    "height": 59,
                },
                token=token,
            )
        )
        assert identical(crop, source.crop((305, 211, 402, 270)))
        assert meta["region"] == {"x": 305, "y": 211, "width": 97, "height": 59}
        assert meta["scale"] == 1.0
        assert meta["placement"] is None

        shrunk, meta = picture(
            stage.tool(
                "view_source_region",
                {
                    "artifact_id": artifact_id,
                    "x": 0,
                    "y": 0,
                    "width": 1000,
                    "height": 500,
                    "max_edge": 250,
                },
                token=token,
            )
        )
        assert shrunk.size == (250, 125)
        assert meta["scale"] == 0.25
        assert meta["region"]["width"] == 1000


def test_a_region_off_the_page_or_over_budget_is_a_readable_error(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "vision-errors.sqlite3") as stage:
        artifact_id = upload(stage, "plate.png", encoded(gradient(300, 200), "PNG"))
        token = stage.reader_token

        off_page = stage.tool(
            "view_source_region",
            {"artifact_id": artifact_id, "x": 250, "y": 0, "width": 100, "height": 10},
            token=token,
        )
        too_many_pixels = stage.tool(
            "view_source_region",
            {"artifact_id": artifact_id, "x": 0, "y": 0, "width": 1001, "height": 1000},
            token=token,
        )

        off = error_text(off_page)
        assert "outside the page" in off and "300 x 200" in off
        assert "at most 1000000 pixels" in error_text(too_many_pixels)

        missing_page = stage.tool(
            "view_source_image", {"artifact_id": artifact_id, "page": 1}, token=token
        )
        assert "404" in error_text(missing_page)
        unknown = stage.tool(
            "view_source_image", {"artifact_id": str(uuid4())}, token=token
        )
        assert "404" in error_text(unknown)
        refused = stage.tool(
            "view_source_region",
            {"artifact_id": artifact_id, "x": 0, "y": 0, "width": 0, "height": 5},
            token=token,
        )
        assert refused["isError"] is True
        too_big_edge = stage.tool(
            "view_source_image",
            {"artifact_id": artifact_id, "max_edge": 5000},
            token=token,
        )
        assert too_big_edge["isError"] is True


def test_a_pdf_page_overview_and_crop(tmp_path: Path) -> None:
    page = Image.new("RGB", (200, 300), (0, 0, 255))
    page.paste((255, 0, 0), (0, 0, 100, 300))
    with stage_for(tmp_path, "vision-pdf.sqlite3") as stage:
        artifact_id = upload(
            stage,
            "report.pdf",
            encoded(page, "PDF", save_all=True, append_images=[page.copy()]),
        )
        token = stage.reader_token
        info = stage.ok(
            "get_source_info", {"artifact_id": artifact_id, "page": 1}, token=token
        )
        assert (info["source_kind"], info["page_count"], info["page"]) == ("pdf", 2, 1)
        assert (info["width"], info["height"]) == (400, 600)

        overview, meta = picture(
            stage.tool(
                "view_source_image",
                {"artifact_id": artifact_id, "page": 1, "max_edge": 150},
                token=token,
            )
        )
        assert overview.size == (100, 150)
        assert meta["page"] == 1 and meta["scale"] == 0.25
        assert overview.convert("RGB").getpixel((10, 10))[0] > 240  # pyright: ignore[reportOptionalSubscript, reportIndexIssue]
        assert overview.convert("RGB").getpixel((90, 10))[2] > 240  # pyright: ignore[reportOptionalSubscript, reportIndexIssue]

        crop, meta = picture(
            stage.tool(
                "view_source_region",
                {
                    "artifact_id": artifact_id,
                    "x": 180,
                    "y": 0,
                    "width": 40,
                    "height": 40,
                },
                token=token,
            )
        )
        # The page's red/blue seam is at source x = 200: red left, blue right.
        pixels = crop.convert("RGB")
        left = cast(tuple[int, int, int], pixels.getpixel((5, 20)))
        right = cast(tuple[int, int, int], pixels.getpixel((35, 20)))
        assert left[0] > 240 and left[2] < 15
        assert right[2] > 240 and right[0] < 15
        assert meta["source_kind"] == "pdf" and meta["scale"] == 1.0

        unknown_page = stage.tool(
            "view_source_image",
            {"artifact_id": artifact_id, "page": 2},
            token=token,
        )

        assert "404" in error_text(unknown_page)


def test_a_tiled_tiff_region_has_native_pixels_and_georeference(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    scan = gradient(800, 600)
    tiff = encoded(scan, "TIFF", compression="tiff_lzw")
    with stage_for(tmp_path, "vision-tiff.sqlite3") as stage:
        artifact_id = upload(stage, "scan.tif", tiff)
        tiler = PixelTiler(Image.open(BytesIO(tiff)).convert("RGB"), georeferenced=True)
        views = get_resources(stage.client.app).workbench.artifact_source_views  # pyright: ignore[reportArgumentType]
        monkeypatch.setattr(views, "_images", tiler)
        token = stage.reader_token

        info = stage.ok("get_source_info", {"artifact_id": artifact_id}, token=token)
        assert (info["source_kind"], info["width"], info["height"]) == (
            "tiff",
            800,
            600,
        )
        assert info["georeferenced"] is True
        assert info["bounds_wgs84"] == list(GEO_BOUNDS)

        crop, meta = picture(
            stage.tool(
                "view_source_region",
                {
                    "artifact_id": artifact_id,
                    "x": 401,
                    "y": 77,
                    "width": 120,
                    "height": 90,
                },
                token=token,
            )
        )
        assert identical(crop, scan.crop((401, 77, 521, 167)))
        assert tiler.windows == [(401, 77, 120, 90)]
        assert meta["placement"] == {"affine": list(GEO_AFFINE), "crs": GEO_CRS}
        assert meta["georeferenced"] is True
        assert meta["page_count"] == 2

        overview, meta = picture(
            stage.tool(
                "view_source_image",
                {"artifact_id": artifact_id, "max_edge": 400},
                token=token,
            )
        )
        assert overview.size == (400, 300)
        assert meta["region"] == {"x": 0, "y": 0, "width": 800, "height": 600}
        assert tiler.thumbnails == [512]

        off = error_text(
            stage.tool(
                "view_source_region",
                {
                    "artifact_id": artifact_id,
                    "x": 790,
                    "y": 0,
                    "width": 20,
                    "height": 5,
                },
                token=token,
            )
        )
        assert "outside the page" in off
        assert tiler.windows == [(401, 77, 120, 90)]


def browser_upload(stage: Stage, workspace_id: str, filename: str, body: bytes) -> str:
    """Put a file in a Workspace the MCP token is not bound to, as its browser owner."""
    stage.client.cookies.set(SESSION_COOKIE, stage.session_cookie)
    stage.client.cookies.set(CSRF_COOKIE, stage.csrf_value)
    headers = {"Origin": "http://testserver", "X-CSRF-Token": stage.csrf_value}
    try:
        api = TestSDK(stage.client)
        reserved = api.uploads.create_upload(
            workspace_id=workspace_id,
            headers=headers,
            body=wire.CreateUploadRequest(
                filename=filename, byte_size=len(body), content_type="image/png"
            ),
        )
        assert reserved.status_code in {200, 201}, reserved.text
        target = reserved.data
        assert target.kind == "api", target
        sent = api.raw.request(
            target.method,
            target.url,
            headers={
                **headers,
                **target.headers,
                "Content-Type": "image/png",
            },
            content=body,
        )
        assert sent.status_code < 300, sent.text
        done = api.uploads.complete_upload(
            workspace_id=workspace_id, upload_id=target.upload_id, headers=headers
        )
        assert done.status_code in {200, 201}, done.text
        assert done.data.artifact_id is not None
        return str(done.data.artifact_id)
    finally:
        stage.client.cookies.clear()


def test_another_workspaces_image_is_invisible(tmp_path: Path) -> None:
    with stage_for(tmp_path, "vision-isolation.sqlite3") as stage:
        mine = upload(stage, "mine.png", encoded(gradient(64, 64), "PNG"))
        theirs = browser_upload(
            stage,
            str(stage.other_workspace.id),
            "theirs.png",
            encoded(gradient(64, 64), "PNG"),
        )
        token = stage.editor_token
        # The artifact really is there: its own Workspace renders it.
        api = TestSDK(stage.client)
        own = api.artifacts.source_view(
            workspace_id=stage.workspace.id,
            artifact_id=mine,
            headers={"Authorization": f"Bearer {token}"},
        )
        assert own.status_code == 200, own.text

        for tool, extra in (
            ("get_source_info", {}),
            ("view_source_image", {}),
            ("view_source_region", {"x": 0, "y": 0, "width": 8, "height": 8}),
        ):
            result = stage.tool(tool, {"artifact_id": theirs, **extra}, token=token)
            assert "404" in error_text(result), (tool, result)
            assert not any(block["type"] == "image" for block in result["content"])

        # The route refuses a token addressed at the other Workspace outright.
        crossing = api.raw.get(
            f"/v1/workspaces/{stage.other_workspace.id}/artifacts/{theirs}/source/view",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert crossing.status_code in {403, 404}, crossing.text


def test_a_token_without_view_artifacts_sees_no_pixels(tmp_path: Path) -> None:
    with stage_for(tmp_path, "vision-scope.sqlite3") as stage:
        artifact_id = upload(stage, "plate.png", encoded(gradient(64, 64), "PNG"))
        blind = stage.blind_token
        for tool, extra in (
            ("get_source_info", {}),
            ("view_source_image", {}),
            ("view_source_region", {"x": 0, "y": 0, "width": 8, "height": 8}),
        ):
            result = stage.tool(
                tool, {"artifact_id": artifact_id, **extra}, token=blind
            )
            assert "403" in error_text(result), (tool, result)
            assert not any(block["type"] == "image" for block in result["content"])


def test_a_non_image_artifact_is_refused(tmp_path: Path) -> None:
    with stage_for(tmp_path, "vision-415.sqlite3") as stage:
        artifact_id = upload(stage, "sites.csv", b"site\nA\n")
        result = stage.tool(
            "view_source_image", {"artifact_id": artifact_id}, token=stage.reader_token
        )
        assert "415" in error_text(result)


def test_a_tiff_without_a_tiler_says_rendering_is_disabled(tmp_path: Path) -> None:
    with stage_for(tmp_path, "vision-no-tiler.sqlite3") as stage:
        artifact_id = upload(stage, "scan.tif", encoded(gradient(16, 16), "TIFF"))
        for tool in ("get_source_info", "view_source_image"):
            result = stage.tool(
                tool, {"artifact_id": artifact_id}, token=stage.reader_token
            )
            assert "501" in error_text(result), (tool, result)
