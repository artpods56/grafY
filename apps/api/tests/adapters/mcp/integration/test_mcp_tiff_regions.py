"""MCP TIFF text regions: inspect and patch, end to end through the real routes.

Every call is a stateless Streamable HTTP JSON-RPC post with a real personal access
token, served through the real API, storage and REST routes. The tiler is
``PixelTiler``, which serves real pixels in the tiler's shapes. Pictures a tool
returns are base64-decoded off the wire; base64 must never appear in text or
structured content.
"""

import base64
import json
from collections.abc import Iterator
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_client import wire
from grafy_core.artifacts import ArtifactObject
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.pixel_tiler import PixelTiler
from grafy_testkit.api.sdk import TestSDK
from PIL import Image, ImageChops

PAPER = (230, 220, 200)
REGION_TOOLS = {"inspect_tiff_regions", "patch_tiff_regions", "diff_tiff_regions"}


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


def has_nonblank_pixels(image: Image.Image) -> bool:
    """The overlay drew something: not every pixel is the flat paper colour."""
    rgb = image.convert("RGB")
    background = Image.new("RGB", rgb.size, PAPER)
    return ImageChops.difference(rgb, background).getbbox() is not None


def content_types(result: dict[str, Any]) -> list[str]:
    assert not result.get("isError"), result
    blocks = cast(list[dict[str, Any]], result["content"])
    return [block["type"] for block in blocks]


def decode_png(result: dict[str, Any]) -> Image.Image:
    blocks = cast(list[dict[str, Any]], result["content"])
    image_block = next(block for block in blocks if block["type"] == "image")
    assert image_block["mimeType"] == "image/png"
    image = Image.open(BytesIO(base64.b64decode(image_block["data"], validate=True)))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    return image


def assert_no_base64(result: dict[str, Any]) -> None:
    """Base64 must never leak into text blocks or structured content."""
    for block in cast(list[dict[str, Any]], result["content"]):
        if block["type"] == "text":
            assert "png_base64" not in block["text"], block["text"][:200]
    structured = json.dumps(result.get("structuredContent") or {})
    assert "png_base64" not in structured, structured[:200]


def error_text(result: dict[str, Any]) -> str:
    assert result.get("isError") is True, result
    return " ".join(
        block["text"]
        for block in cast(list[dict[str, Any]], result["content"])
        if block["type"] == "text"
    )


@dataclass(frozen=True)
class RegionStage:
    stage: Stage
    api: TestSDK
    source_id: UUID
    base_id: UUID
    base_hash: str

    def stored(self, artifact_id: UUID) -> ArtifactObject:
        """The artifact row, whose metadata no route returns."""
        portal = self.stage.client.portal
        assert portal is not None
        content = get_resources(self.stage.client.app).workbench.artifact_content  # pyright: ignore[reportArgumentType]
        artifact = portal.call(content.get, self.stage.workspace.id, artifact_id)
        assert artifact is not None
        return artifact


@pytest.fixture
def regions(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[RegionStage]:
    page = Image.new("RGB", (1200, 1100), PAPER)
    # Draw dark bars where the regions are, so the overlay has something to sit on.
    for x0, y0, x1, y1 in ((50, 50, 150, 80), (200, 50, 300, 80)):
        page.paste((40, 40, 40), (x0, y0, x1, y1))
    with stage_for(tmp_path, "mcp-regions.sqlite3") as stage:
        tiff = encoded(page, "TIFF", compression="tiff_lzw")
        uploaded = stage.ok(
            "upload_file",
            {
                "filename": "scan.tif",
                "content_base64": base64.b64encode(tiff).decode(),
            },
            token=stage.editor_token,
        )
        api = TestSDK(stage.client)
        base = api.artifacts.create_artifact(
            workspace_id=stage.workspace.id,
            headers={"Authorization": f"Bearer {stage.editor_token}"},
            body=wire.CreateArtifactRequest(
                artifact_type="ocr.tiff_recognized_text",
                payload={
                    "source": {
                        "artifact_id": uploaded["artifact_id"],
                        "artifact_type": "file.tiff",
                        "schema_version": 1,
                        "content_hash": uploaded["content_hash"],
                    },
                    "window": {
                        "page": 0,
                        "col": 0,
                        "row": 0,
                        "width": 600,
                        "height": 400,
                    },
                    "regions": [
                        {
                            "polygon": [[50, 50], [150, 50], [150, 80], [50, 80]],
                            "text": "N0wa",
                            "score": 0.5,
                            "reading": {
                                "text": "Nowa",
                                "confidence": 0.9,
                                "model": "detector-v1",
                            },
                        },
                        {
                            "polygon": [[200, 50], [300, 50], [300, 80], [200, 80]],
                            "text": "Rzeka",
                            "score": 0.7,
                            "reading": None,
                        },
                    ],
                },
            ),
        ).data
        views = get_resources(stage.client.app).workbench.artifact_source_views  # pyright: ignore[reportArgumentType]
        monkeypatch.setattr(views, "_images", PixelTiler(page))
        assert base.content_hash is not None
        yield RegionStage(
            stage=stage,
            api=api,
            source_id=UUID(uploaded["artifact_id"]),
            base_id=base.artifact_id,
            base_hash=base.content_hash,
        )


def test_region_tools_are_registered_with_expected_hints(
    regions: RegionStage,
) -> None:
    listed = regions.stage.rpc("tools/list", {}, token=regions.stage.reader_token)
    tools = {tool["name"]: tool for tool in listed.json()["result"]["tools"]}
    assert REGION_TOOLS <= tools.keys()
    assert tools["inspect_tiff_regions"]["annotations"]["readOnlyHint"] is True
    assert tools["patch_tiff_regions"]["annotations"]["readOnlyHint"] is False
    assert tools["patch_tiff_regions"]["annotations"]["destructiveHint"] is False
    assert tools["diff_tiff_regions"]["annotations"]["readOnlyHint"] is True


def test_inspect_returns_picture_and_metadata_without_base64(
    regions: RegionStage,
) -> None:
    result = regions.stage.tool(
        "inspect_tiff_regions",
        {"artifact_id": str(regions.base_id)},
        token=regions.stage.reader_token,
    )

    assert content_types(result) == ["image", "text"]
    picture = decode_png(result)
    assert has_nonblank_pixels(picture)

    meta = cast(dict[str, Any], result["structuredContent"])
    assert meta["artifact_id"] == str(regions.base_id)
    assert meta["total_regions"] == 2
    assert [r["index"] for r in meta["visible_regions"]] == [0, 1]
    assert meta["visible_regions"][0]["text"] == "N0wa"
    assert meta["visible_regions"][0]["reading_text"] == "Nowa"
    assert len(meta["suggested_tiles"]) >= 1
    assert "crop" in meta and "scale" in meta["crop"]
    assert_no_base64(result)


def test_inspect_with_explicit_crop_and_focus(regions: RegionStage) -> None:
    cropped = regions.stage.tool(
        "inspect_tiff_regions",
        {
            "artifact_id": str(regions.base_id),
            "x": 40,
            "y": 40,
            "width": 120,
            "height": 50,
        },
        token=regions.stage.reader_token,
    )
    assert content_types(cropped) == ["image", "text"]
    meta = cast(dict[str, Any], cropped["structuredContent"])
    assert meta["crop"]["x"] == 40
    assert meta["crop"]["width"] == 120
    assert [r["index"] for r in meta["visible_regions"]] == [0]
    assert_no_base64(cropped)

    focused = regions.stage.tool(
        "inspect_tiff_regions",
        {
            "artifact_id": str(regions.base_id),
            "focus_region_indices": [1],
            "focus_padding_px": 16,
            "highlight_indices": [1],
        },
        token=regions.stage.reader_token,
    )
    assert content_types(focused) == ["image", "text"]
    focus_meta = cast(dict[str, Any], focused["structuredContent"])
    assert [r["index"] for r in focus_meta["visible_regions"]] == [1]
    assert_no_base64(focused)


def test_patch_without_preview_returns_text_only_and_a_new_artifact(
    regions: RegionStage,
) -> None:
    result = regions.stage.tool(
        "patch_tiff_regions",
        {
            "artifact_id": str(regions.base_id),
            "ops": [
                {"op": "set_text", "index": 0, "text": "Nowa"},
                {"op": "add", "box": [320, 50, 400, 80]},
            ],
            "expected_content_hash": regions.base_hash,
            "note": "Checked against the scan",
        },
        token=regions.stage.editor_token,
    )

    assert content_types(result) == ["text"]
    meta = cast(dict[str, Any], result["structuredContent"])
    receipt = meta["receipt"]
    assert receipt["derived_from_artifact_id"] == str(regions.base_id)
    assert receipt["artifact_id"] != str(regions.base_id)
    assert receipt["index_map"] == [0, 1]
    assert receipt["added_indices"] == [2]
    assert receipt["modified_indices"] == [0]
    assert receipt["op_counts"] == {"set_text": 1, "add": 1}
    assert receipt["total_regions"] == 3
    assert meta["preview"] is None
    assert meta["preview_error"] is None
    assert_no_base64(result)

    created = regions.stored(UUID(receipt["artifact_id"]))
    assert created.metadata["authored_by"] == "agent"
    assert created.metadata["derived_from_artifact_id"] == str(regions.base_id)


def test_patch_with_preview_returns_picture_and_metadata(regions: RegionStage) -> None:
    result = regions.stage.tool(
        "patch_tiff_regions",
        {
            "artifact_id": str(regions.base_id),
            "ops": [{"op": "set_text", "index": 0, "text": "Nowa"}],
            "preview_crop": {"focus_region_indices": [0]},
        },
        token=regions.stage.editor_token,
    )

    assert content_types(result) == ["image", "text"]
    picture = decode_png(result)
    assert has_nonblank_pixels(picture)

    meta = cast(dict[str, Any], result["structuredContent"])
    assert meta["preview"] is not None
    assert meta["preview"]["total_regions"] == 2
    assert meta["preview"]["visible_regions"][0]["reading_text"] == "Nowa"
    assert meta["preview_error"] is None
    assert meta["receipt"]["op_counts"] == {"set_text": 1}
    assert_no_base64(result)


def test_set_text_null_clears_reading_but_keeps_detector_text(
    regions: RegionStage,
) -> None:
    """``text: null`` survives MCP -> client -> REST -> stored artifact."""
    result = regions.stage.tool(
        "patch_tiff_regions",
        {
            "artifact_id": str(regions.base_id),
            "ops": [{"op": "set_text", "index": 0, "text": None}],
        },
        token=regions.stage.editor_token,
    )

    assert content_types(result) == ["text"]
    meta = cast(dict[str, Any], result["structuredContent"])
    receipt = meta["receipt"]
    assert receipt["modified_indices"] == [0]

    created = regions.stored(UUID(receipt["artifact_id"]))
    assert created.inline_payload is not None
    saved = created.inline_payload["regions"]
    assert isinstance(saved, list)
    # The detector's text and score survive; the reading is cleared.
    assert saved[0]["text"] == "N0wa"
    assert saved[0]["score"] == 0.5
    assert saved[0]["reading"] is None
    # The untouched region is unchanged.
    assert saved[1]["text"] == "Rzeka"
    assert saved[1]["reading"] is None


def test_read_only_token_can_inspect_but_cannot_patch(regions: RegionStage) -> None:
    inspected = regions.stage.tool(
        "inspect_tiff_regions",
        {"artifact_id": str(regions.base_id)},
        token=regions.stage.reader_token,
    )
    assert not inspected.get("isError"), inspected
    assert content_types(inspected) == ["image", "text"]

    patched = regions.stage.tool(
        "patch_tiff_regions",
        {
            "artifact_id": str(regions.base_id),
            "ops": [{"op": "delete", "index": 0}],
        },
        token=regions.stage.reader_token,
    )
    assert "403" in error_text(patched)


def test_blind_token_cannot_inspect(regions: RegionStage) -> None:
    result = regions.stage.tool(
        "inspect_tiff_regions",
        {"artifact_id": str(regions.base_id)},
        token=regions.stage.blind_token,
    )
    assert "403" in error_text(result)
    assert not any(
        block["type"] == "image"
        for block in cast(list[dict[str, Any]], result["content"])
    )


def test_a_stale_content_hash_is_a_conflict(regions: RegionStage) -> None:
    result = regions.stage.tool(
        "patch_tiff_regions",
        {
            "artifact_id": str(regions.base_id),
            "ops": [{"op": "delete", "index": 0}],
            "expected_content_hash": "0" * 64,
        },
        token=regions.stage.editor_token,
    )
    assert "409" in error_text(result)


def test_the_patch_schema_lists_every_operation(regions: RegionStage) -> None:
    listed = regions.stage.rpc("tools/list", {}, token=regions.stage.reader_token)

    tools = {tool["name"]: tool for tool in listed.json()["result"]["tools"]}
    schema = tools["patch_tiff_regions"]["inputSchema"]
    definitions = schema.get("$defs", {})

    def resolved(node: dict[str, Any]) -> dict[str, Any]:
        while "$ref" in node:
            node = definitions[node["$ref"].rpartition("/")[2]]
        return node

    union = resolved(schema["properties"]["ops"]["items"])
    shapes = [resolved(shape) for shape in union["oneOf"]]
    assert [shape["properties"]["op"]["const"] for shape in shapes] == [
        "delete",
        "set_text",
        "adjust",
        "set_polygon",
        "merge",
        "split",
        "add",
    ]
    assert all(shape["additionalProperties"] is False for shape in shapes)
    preview = schema["properties"]["preview_crop"]["anyOf"][0]
    assert "focus_region_indices" in resolved(preview)["properties"]


@pytest.mark.parametrize(
    ("arguments", "fragments"),
    [
        pytest.param(
            {"ops": [{"op": "rotate", "index": 0}]},
            ["ops.0", "rotate", "set_polygon"],
            id="unknown-op",
        ),
        pytest.param(
            {"ops": [{"op": "set_text", "index": 0}]},
            ["ops.0.set_text.text", "Field required"],
            id="missing-text",
        ),
        pytest.param(
            {"ops": [{"op": "adjust", "index": 0, "dx": 900}]},
            ["ops.0.adjust.dx", "less than or equal to 500"],
            id="dx-out-of-range",
        ),
        pytest.param(
            {
                "ops": [{"op": "delete", "index": 0}],
                "preview_crop": {"zoom": 2},
            },
            ["preview_crop", "zoom", "Extra inputs are not permitted"],
            id="unknown-preview-key",
        ),
        pytest.param(
            {"ops": [{"op": "add"}]},
            ["polygon or box"],
            id="add-without-a-shape",
        ),
    ],
)
def test_a_malformed_patch_says_what_is_wrong(
    regions: RegionStage, arguments: dict[str, Any], fragments: list[str]
) -> None:
    result = regions.stage.tool(
        "patch_tiff_regions",
        {"artifact_id": str(regions.base_id), **arguments},
        token=regions.stage.editor_token,
    )

    message = error_text(result)
    for fragment in fragments:
        assert fragment in message


def _patch_chain(regions: RegionStage, ops: list[dict[str, Any]]) -> UUID:
    """Patch the base artifact through MCP and return the new artifact's id."""
    result = regions.stage.tool(
        "patch_tiff_regions",
        {"artifact_id": str(regions.base_id), "ops": ops},
        token=regions.stage.editor_token,
    )
    assert not result.get("isError"), result
    receipt = cast(dict[str, Any], result["structuredContent"])["receipt"]
    return UUID(receipt["artifact_id"])


def test_diff_parent_baseline_uses_patch_metadata(regions: RegionStage) -> None:
    """baseline=parent on a patched artifact diffs against its base."""
    v1_id = _patch_chain(regions, [{"op": "set_text", "index": 0, "text": "Nowa!"}])

    result = regions.stage.tool(
        "diff_tiff_regions",
        {"artifact_id": str(v1_id)},
        token=regions.stage.reader_token,
    )

    assert not result.get("isError"), result
    diff = cast(dict[str, Any], result["structuredContent"])
    assert diff["method"] == "patch_metadata"
    assert diff["base_artifact_id"] == str(regions.base_id)
    assert diff["target_artifact_id"] == str(v1_id)
    assert diff["summary"]["base_total"] == 2
    assert diff["summary"]["target_total"] == 2
    assert diff["summary"]["modified"] == 1
    assert diff["summary"]["unchanged"] == 1
    assert diff["truncated"] is False
    assert len(diff["modified"]) == 1
    assert diff["modified"][0]["base_index"] == 0
    assert diff["modified"][0]["text_changed"] is True


def test_diff_origin_baseline_walks_to_root(regions: RegionStage) -> None:
    """baseline=origin on a twice-patched artifact walks past the parent."""
    v1_id = _patch_chain(regions, [{"op": "set_text", "index": 0, "text": "Nowa!"}])
    # Patch v1 (not the base) to create v2 derived from v1.
    result = regions.stage.tool(
        "patch_tiff_regions",
        {
            "artifact_id": str(v1_id),
            "ops": [{"op": "add", "box": [320, 50, 400, 80]}],
        },
        token=regions.stage.editor_token,
    )
    assert not result.get("isError"), result
    v2_id = UUID(
        cast(dict[str, Any], result["structuredContent"])["receipt"]["artifact_id"]
    )

    diff = regions.stage.tool(
        "diff_tiff_regions",
        {"artifact_id": str(v2_id), "baseline": "origin"},
        token=regions.stage.reader_token,
    )

    assert not diff.get("isError"), diff
    body = cast(dict[str, Any], diff["structuredContent"])
    assert body["base_artifact_id"] == str(regions.base_id)
    assert body["target_artifact_id"] == str(v2_id)


def test_diff_explicit_against_overrides_baseline(regions: RegionStage) -> None:
    """?against=<id> diffs against that artifact regardless of lineage."""
    v1_id = _patch_chain(regions, [{"op": "set_text", "index": 0, "text": "Nowa!"}])

    result = regions.stage.tool(
        "diff_tiff_regions",
        {"artifact_id": str(v1_id), "against": str(regions.base_id)},
        token=regions.stage.reader_token,
    )

    assert not result.get("isError"), result
    diff = cast(dict[str, Any], result["structuredContent"])
    assert diff["base_artifact_id"] == str(regions.base_id)
    assert diff["target_artifact_id"] == str(v1_id)


def test_diff_limit_truncates_lists_but_keeps_summary(regions: RegionStage) -> None:
    """limit cuts each change list; summary counts stay complete."""
    v1_id = _patch_chain(
        regions,
        [
            {"op": "set_text", "index": 0, "text": "Nowa!"},
            {"op": "add", "box": [320, 50, 400, 80]},
            {"op": "add", "box": [420, 50, 500, 80]},
        ],
    )

    result = regions.stage.tool(
        "diff_tiff_regions",
        {"artifact_id": str(v1_id), "limit": 1},
        token=regions.stage.reader_token,
    )

    assert not result.get("isError"), result
    diff = cast(dict[str, Any], result["structuredContent"])
    # Summary counts are complete: 2 added, 1 modified, 1 unchanged.
    assert diff["summary"]["added"] == 2
    assert diff["summary"]["modified"] == 1
    assert diff["summary"]["unchanged"] == 1
    # Lists are truncated to limit=1.
    assert len(diff["added"]) == 1
    assert len(diff["modified"]) == 1
    assert diff["truncated"] is True


def test_diff_without_a_baseline_is_a_422(regions: RegionStage) -> None:
    """The base artifact has no parent and no origin to diff against."""
    result = regions.stage.tool(
        "diff_tiff_regions",
        {"artifact_id": str(regions.base_id)},
        token=regions.stage.reader_token,
    )
    assert "422" in error_text(result)


def test_diff_blind_token_is_denied(regions: RegionStage) -> None:
    v1_id = _patch_chain(regions, [{"op": "set_text", "index": 0, "text": "Nowa!"}])

    result = regions.stage.tool(
        "diff_tiff_regions",
        {"artifact_id": str(v1_id)},
        token=regions.stage.blind_token,
    )
    assert "403" in error_text(result)


def test_patched_regions_can_be_saved_to_library_filed_and_deleted(
    regions: RegionStage,
) -> None:
    v1_id = _patch_chain(regions, [{"op": "set_text", "index": 0, "text": "Silver!"}])
    folder = regions.stage.ok(
        "create_library_folder",
        {"name": "Ground Truth"},
        token=regions.stage.editor_token,
    )

    saved = regions.stage.ok(
        "save_artifact_to_library",
        {
            "artifact_id": str(v1_id),
            "name": "Silver GT",
            "folder_id": folder["folder_id"],
        },
        token=regions.stage.editor_token,
    )
    listed = regions.stage.ok("list_library", {}, token=regions.stage.editor_token)
    by_id = {item["artifact"]["artifact_id"]: item for item in listed}

    assert saved["artifact"]["artifact_id"] == str(v1_id)
    assert saved["name"] == "Silver GT"
    assert saved["folder_id"] == folder["folder_id"]
    assert by_id[str(v1_id)]["name"] == "Silver GT"
    assert by_id[str(v1_id)]["folder_id"] == folder["folder_id"]

    deleted = regions.stage.ok(
        "delete_library_item",
        {"artifact_id": str(v1_id)},
        token=regions.stage.editor_token,
    )
    remaining = regions.stage.ok("list_library", {}, token=regions.stage.editor_token)

    assert deleted == {"deleted": str(v1_id)}
    assert str(v1_id) not in {item["artifact"]["artifact_id"] for item in remaining}


def test_save_artifact_to_library_denies_reader_token(regions: RegionStage) -> None:
    v1_id = _patch_chain(regions, [{"op": "set_text", "index": 0, "text": "Silver!"}])

    result = regions.stage.tool(
        "save_artifact_to_library",
        {"artifact_id": str(v1_id), "name": "Silver GT"},
        token=regions.stage.reader_token,
    )

    assert "403" in error_text(result)
