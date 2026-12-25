"""The region routes with real sessions and personal access tokens.

The tiler is ``PixelTiler``, which serves real pixels in the tiler's shapes. Happy
paths call the typed ``GrafyClient`` endpoints; ``.raw`` stays for invalid payloads
and expected HTTP errors.
"""

import asyncio
import base64
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.artifacts.regions import service as region_service
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import ApiResponse, wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.identity import WorkspaceCapability
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.pixel_tiler import PixelTiler
from grafy_testkit.api.sdk import TestSDK
from PIL import Image
from pydantic import BaseModel

PAPER = (230, 220, 200)


@dataclass(frozen=True)
class RegionStage:
    stage: Stage
    api: TestSDK
    source_id: UUID
    base_id: UUID
    base_hash: str

    def post(
        self,
        action: str,
        body: BaseModel | Mapping[str, object],
        *,
        token: str | None = None,
        artifact_id: UUID | None = None,
        workspace_id: UUID | None = None,
    ) -> httpx.Response:
        """Post as a token, or as the signed-in owner when there is none."""
        headers = {"Authorization": f"Bearer {token}"}
        if token is None:
            headers = {
                "Origin": "http://testserver",
                "X-CSRF-Token": self.stage.csrf_value,
            }
            self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
            self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)
        payload = (
            body.model_dump(mode="json") if isinstance(body, BaseModel) else dict(body)
        )
        try:
            return self.api.raw.post(
                f"/v1/workspaces/{workspace_id or self.stage.workspace.id}"
                f"/artifacts/{artifact_id or self.base_id}/regions/{action}",
                json=payload,
                headers=headers,
            )
        finally:
            self.api.raw.cookies.clear()

    def inspect(
        self, request: wire.InspectTiffRegionsRequest, *, token: str
    ) -> ApiResponse[wire.InspectTiffRegionsResponse]:
        """Inspect as a token actor through the typed client endpoints."""
        return self.api.artifacts.inspect_tiff_regions(
            workspace_id=self.stage.workspace.id,
            artifact_id=self.base_id,
            body=request,
            headers={"Authorization": f"Bearer {token}"},
        )

    def patch(
        self, request: wire.PatchTiffRegionsRequest, *, token: str | None = None
    ) -> ApiResponse[wire.PatchTiffRegionsResponse]:
        """Patch as a token actor, or as the signed-in owner when there is none."""
        headers = {"Authorization": f"Bearer {token}"}
        if token is None:
            headers = {
                "Origin": "http://testserver",
                "X-CSRF-Token": self.stage.csrf_value,
            }
            self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
            self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)
        try:
            return self.api.artifacts.patch_tiff_regions(
                workspace_id=self.stage.workspace.id,
                artifact_id=self.base_id,
                body=request,
                headers=headers,
            )
        finally:
            self.api.raw.cookies.clear()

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
    with stage_for(tmp_path, "regions.sqlite3") as stage:
        with BytesIO() as tiff:
            page.save(tiff, "TIFF", compression="tiff_lzw")
            uploaded = stage.ok(
                "upload_file",
                {
                    "filename": "scan.tif",
                    "content_base64": base64.b64encode(tiff.getvalue()).decode(),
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
                            "reading": None,
                        },
                        {
                            "polygon": [[200, 50], [300, 50], [300, 80], [200, 80]],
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


def test_inspect_returns_a_picture_and_what_it_shows(regions: RegionStage) -> None:
    request = wire.InspectTiffRegionsRequest(x=100, y=20, width=80, height=40)

    result = regions.inspect(request, token=regions.stage.reader_token)

    assert result.status_code == 200
    with Image.open(BytesIO(base64.b64decode(result.data.png_base64))) as picture:
        assert picture.size == (80, 40)
    assert result.data.inspection.artifact_id == regions.base_id
    assert [region.index for region in result.data.inspection.visible_regions] == [0]
    assert (
        result.response.json()["inspection"]["visible_regions"][0]["reading_text"]
        is None
    )


def test_an_agent_patch_is_signed_and_keeps_its_provenance(
    regions: RegionStage,
) -> None:
    request = wire.PatchTiffRegionsRequest(
        expected_content_hash=regions.base_hash,
        ops=[
            wire.SetRegionTextOp(op="set_text", index=0, text="Nowa"),
            wire.AddRegionOp(op="add", box=(320, 50, 400, 80)),
        ],
        note="Checked against the scan",
        preview_crop=wire.InspectTiffRegionsRequest(),
    )

    result = regions.patch(request, token=regions.stage.editor_token)

    assert result.status_code == 201
    patched = result.data
    assert patched.preview_error is None
    assert patched.preview is not None
    assert patched.preview.inspection.total_regions == 3
    assert patched.receipt.index_map == [0, 1]
    assert patched.receipt.added_indices == [2]
    assert result.response.json()["receipt"]["created_at"].endswith("Z")
    created = regions.stored(patched.receipt.artifact_id)
    assert created.metadata["authored_by"] == "agent"
    assert created.metadata["derived_from_artifact_id"] == str(regions.base_id)
    assert created.metadata["created_at"] != ""
    assert "title" not in created.metadata
    assert created.metadata["region_patch"] == {
        "base_artifact_id": str(regions.base_id),
        "op_counts": {"set_text": 1, "add": 1},
        "index_map": [0, 1],
        "added_indices": [2],
        "modified_indices": [0],
        "deleted_base_indices": [],
        "delete_reasons": {},
        "note": "Checked against the scan",
    }
    assert created.inline_payload is not None
    saved = created.inline_payload["regions"]
    assert isinstance(saved, list)
    assert saved[0]["reading"] == {
        "text": "Nowa",
        "confidence": None,
        "model": "agent-patch",
    }
    assert (saved[0]["text"], saved[0]["score"]) == ("N0wa", 0.5)
    assert saved[1]["reading"] is None


def test_a_browser_patch_is_the_users_own(regions: RegionStage) -> None:
    request = wire.PatchTiffRegionsRequest(
        ops=[wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")]
    )

    result = regions.patch(request)

    assert result.status_code == 201
    created = regions.stored(result.data.receipt.artifact_id)
    assert created.metadata["authored_by"] == "user"
    assert created.inline_payload is not None
    saved = created.inline_payload["regions"]
    assert isinstance(saved, list)
    assert saved[0]["reading"]["model"] == "manual"


def test_inspect_needs_view_artifacts(regions: RegionStage) -> None:
    response = regions.post(
        "inspect", wire.InspectTiffRegionsRequest(), token=regions.stage.blind_token
    )

    assert response.status_code == 403
    assert "png_base64" not in response.text


def test_patch_needs_edit_project(regions: RegionStage) -> None:
    request = wire.PatchTiffRegionsRequest(
        ops=[wire.DeleteRegionOp(op="delete", index=0)]
    )

    response = regions.post("patch", request, token=regions.stage.reader_token)

    assert response.status_code == 403


def test_patch_needs_view_artifacts(regions: RegionStage) -> None:
    stage = regions.stage
    regions.api.raw.cookies.set(SESSION_COOKIE, stage.session_cookie)
    regions.api.raw.cookies.set(CSRF_COOKIE, stage.csrf_value)
    issued = regions.api.workspaces.create_personal_access_token(
        workspace_id=stage.workspace.id,
        headers={"Origin": "http://testserver", "X-CSRF-Token": stage.csrf_value},
        body=wire.PersonalAccessTokenCreateRequest(
            label="edit only",
            scopes=[WorkspaceCapability.EDIT_PROJECT.value],  # pyright: ignore[reportArgumentType]
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    ).data
    regions.api.raw.cookies.clear()
    request = wire.PatchTiffRegionsRequest(
        ops=[wire.DeleteRegionOp(op="delete", index=0)]
    )

    response = regions.post("patch", request, token=issued.token)

    assert response.status_code == 403


@pytest.mark.parametrize(
    ("action", "body"),
    [
        ("inspect", wire.InspectTiffRegionsRequest()),
        (
            "patch",
            wire.PatchTiffRegionsRequest(
                ops=[wire.DeleteRegionOp(op="delete", index=0)]
            ),
        ),
    ],
)
def test_another_workspace_does_not_see_the_artifact(
    regions: RegionStage, action: str, body: BaseModel
) -> None:
    # The signed-in owner may view and edit both Workspaces.
    response = regions.post(action, body, workspace_id=regions.stage.other_workspace.id)

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"


def test_a_stale_content_hash_is_a_conflict(regions: RegionStage) -> None:
    request = wire.PatchTiffRegionsRequest(
        expected_content_hash="0" * 64,
        ops=[wire.DeleteRegionOp(op="delete", index=0)],
    )

    response = regions.post("patch", request, token=regions.stage.editor_token)

    assert response.status_code == 409
    assert error_body(response).code == "artifact.region_content_conflict"


def test_an_explicit_crop_over_one_megapixel_is_too_large(
    regions: RegionStage,
) -> None:
    request = wire.InspectTiffRegionsRequest(x=0, y=0, width=1001, height=1000)

    response = regions.post("inspect", request, token=regions.stage.reader_token)

    assert response.status_code == 413
    assert error_body(response).code == "artifact.region_limit_exceeded"


@pytest.mark.parametrize(
    ("body", "detail"),
    [
        (
            wire.PatchTiffRegionsRequest(
                ops=[
                    wire.DeleteRegionOp(op="delete", index=0),
                    wire.SetRegionTextOp(op="set_text", index=0, text="Nowa"),
                ]
            ),
            "conflicts with ops[0]",
        ),
        (
            wire.PatchTiffRegionsRequest(
                ops=[wire.DeleteRegionOp(op="delete", index=2)]
            ),
            "there is no region 2",
        ),
        (
            wire.PatchTiffRegionsRequest(
                ops=[wire.AdjustRegionBoxOp(op="adjust", index=0, dx=-500)]
            ),
            "no area on the page",
        ),
        (
            wire.PatchTiffRegionsRequest(
                ops=[wire.DeleteRegionOp(op="delete", index=0)],
                preview_crop=wire.InspectTiffRegionsRequest(highlight_indices=[1]),
            ),
            "there is no region 1",
        ),
        (
            wire.PatchTiffRegionsRequest(
                ops=[wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")],
                preview_crop=wire.InspectTiffRegionsRequest(
                    x=1190, y=0, width=20, height=10
                ),
            ),
            "outside the page",
        ),
    ],
)
def test_a_patch_that_does_not_fit_explains_why(
    regions: RegionStage, body: wire.PatchTiffRegionsRequest, detail: str
) -> None:
    response = regions.post("patch", body, token=regions.stage.editor_token)

    assert response.status_code == 422
    error = error_body(response)
    assert error.code == "artifact.invalid_region_request"
    assert detail in error.detail


def test_inspect_refuses_an_index_past_the_last_region(regions: RegionStage) -> None:
    request = wire.InspectTiffRegionsRequest(focus_region_indices=[2])

    response = regions.post("inspect", request, token=regions.stage.reader_token)

    assert response.status_code == 422
    assert "there is no region 2" in error_body(response).detail


@pytest.mark.parametrize(
    ("action", "body"),
    [
        ("inspect", wire.InspectTiffRegionsRequest()),
        (
            "patch",
            wire.PatchTiffRegionsRequest(
                ops=[wire.DeleteRegionOp(op="delete", index=0)]
            ),
        ),
    ],
)
def test_an_artifact_without_text_regions_is_refused(
    regions: RegionStage, action: str, body: BaseModel
) -> None:
    response = regions.post(
        action, body, token=regions.stage.editor_token, artifact_id=regions.source_id
    )

    assert response.status_code == 422
    assert error_body(response).code == "artifact.invalid_region_request"


def test_a_malformed_operation_is_refused_by_the_schema(regions: RegionStage) -> None:
    response = regions.post(
        "patch", {"ops": [{"index": 0}]}, token=regions.stage.editor_token
    )

    assert response.status_code == 422
    assert error_body(response).code == "request.validation_failed"


def test_a_hung_preview_still_returns_the_receipt(
    regions: RegionStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    views = get_resources(regions.stage.client.app).workbench.artifact_source_views  # pyright: ignore[reportArgumentType]

    async def hang(*args: object, **kwargs: object) -> None:
        _ = await asyncio.Event().wait()

    monkeypatch.setattr(views, "region", hang)
    monkeypatch.setattr(region_service, "PREVIEW_TIMEOUT_SECONDS", 0.05)
    request = wire.PatchTiffRegionsRequest(
        ops=[wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")],
        preview_crop=wire.InspectTiffRegionsRequest(),
    )

    result = regions.patch(request, token=regions.stage.editor_token)

    assert result.status_code == 201
    assert result.data.preview is None
    assert result.data.preview_error == "The preview could not be rendered"
    assert regions.stored(result.data.receipt.artifact_id).sha256 == (
        result.data.receipt.content_hash
    )


# --- Diff route tests ---


def _get(
    regions: RegionStage,
    path: str,
    *,
    token: str | None = None,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    """GET as a token actor, or as the signed-in owner when there is none."""
    request_headers: dict[str, str] = {}
    if token is not None:
        request_headers["Authorization"] = f"Bearer {token}"
    else:
        request_headers["Origin"] = "http://testserver"
        request_headers["X-CSRF-Token"] = regions.stage.csrf_value
        regions.api.raw.cookies.set(SESSION_COOKIE, regions.stage.session_cookie)
        regions.api.raw.cookies.set(CSRF_COOKIE, regions.stage.csrf_value)
    if headers:
        request_headers.update(headers)
    try:
        return regions.api.raw.get(
            f"/v1/workspaces/{regions.stage.workspace.id}{path}",
            headers=request_headers,
        )
    finally:
        regions.api.raw.cookies.clear()


def _patch_chain(regions: RegionStage, ops: list[wire.RegionPatchOp]) -> UUID:
    """Patch the base artifact and return the new artifact's id."""
    request = wire.PatchTiffRegionsRequest(ops=ops)
    result = regions.patch(request, token=regions.stage.editor_token)
    assert result.status_code == 201
    return result.data.receipt.artifact_id


def test_diff_chain_parent_uses_patch_metadata(regions: RegionStage) -> None:
    """v0 -> v1 -> v2: baseline=parent on v2 diffs against v1 via patch_metadata."""
    v1_id = _patch_chain(
        regions, [wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")]
    )
    v2_id = _patch_chain(
        regions,
        [wire.SetRegionTextOp(op="set_text", index=0, text="Nowa!")],
    )
    # Re-patch v1 to get v2 derived from v1, not from v0.
    request = wire.PatchTiffRegionsRequest(
        ops=[wire.AddRegionOp(op="add", box=(320, 50, 400, 80), text="extra")]
    )
    # Patch v1 (not the base) to create v2.
    regions.api.raw.cookies.set(SESSION_COOKIE, regions.stage.session_cookie)
    regions.api.raw.cookies.set(CSRF_COOKIE, regions.stage.csrf_value)
    try:
        v2_result = regions.api.artifacts.patch_tiff_regions(
            workspace_id=regions.stage.workspace.id,
            artifact_id=v1_id,
            body=request,
            headers={
                "Origin": "http://testserver",
                "X-CSRF-Token": regions.stage.csrf_value,
            },
        )
    finally:
        regions.api.raw.cookies.clear()
    assert v2_result.status_code == 201
    v2_id = v2_result.data.receipt.artifact_id

    response = _get(
        regions,
        f"/artifacts/{v2_id}/regions/diff",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 200
    body = response.json()
    assert body["method"] == "patch_metadata"
    assert body["base_artifact_id"] == str(v1_id)
    assert body["target_artifact_id"] == str(v2_id)
    assert (
        body["summary"]["base_total"]
        == body["summary"]["unchanged"]
        + body["summary"]["modified"]
        + body["summary"]["deleted"]
    )
    assert (
        body["summary"]["target_total"]
        == body["summary"]["unchanged"]
        + body["summary"]["modified"]
        + body["summary"]["added"]
    )


def test_diff_chain_origin_walks_to_root(regions: RegionStage) -> None:
    """v0 -> v1 -> v2: baseline=origin on v2 walks past v1 to v0."""
    v1_id = _patch_chain(
        regions, [wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")]
    )
    request = wire.PatchTiffRegionsRequest(
        ops=[wire.AddRegionOp(op="add", box=(320, 50, 400, 80), text="extra")]
    )
    regions.api.raw.cookies.set(SESSION_COOKIE, regions.stage.session_cookie)
    regions.api.raw.cookies.set(CSRF_COOKIE, regions.stage.csrf_value)
    try:
        v2_result = regions.api.artifacts.patch_tiff_regions(
            workspace_id=regions.stage.workspace.id,
            artifact_id=v1_id,
            body=request,
            headers={
                "Origin": "http://testserver",
                "X-CSRF-Token": regions.stage.csrf_value,
            },
        )
    finally:
        regions.api.raw.cookies.clear()
    assert v2_result.status_code == 201
    v2_id = v2_result.data.receipt.artifact_id

    response = _get(
        regions,
        f"/artifacts/{v2_id}/regions/diff?baseline=origin",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 200
    body = response.json()
    # origin walks v2 -> v1 -> v0; v1 is a region artifact with same source+page,
    # so origin resolves to v0 (the root with no derived_from parent that is a
    # region artifact). Actually v0 IS the base created in the fixture, which has
    # no derived_from_artifact_id. So the walk stops at v1 (v0 has no parent).
    # Wait: v1's parent is v0 (the fixture base). v0 has no derived_from. So the
    # walk goes v2 -> v1 -> v0, and v0 has no parent, so the walk stops at v0.
    # But v0 IS a region artifact. So origin = v0.
    assert body["base_artifact_id"] == str(regions.base_id)


def test_diff_explicit_against(regions: RegionStage) -> None:
    """?against=<id> diffs against that artifact regardless of lineage."""
    v1_id = _patch_chain(
        regions, [wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")]
    )

    response = _get(
        regions,
        f"/artifacts/{v1_id}/regions/diff?against={regions.base_id}",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 200
    body = response.json()
    assert body["base_artifact_id"] == str(regions.base_id)
    assert body["target_artifact_id"] == str(v1_id)


def test_diff_against_and_origin_is_422(regions: RegionStage) -> None:
    response = _get(
        regions,
        f"/artifacts/{regions.base_id}/regions/diff?against={regions.base_id}&baseline=origin",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 422
    assert error_body(response).code == "artifact.invalid_region_request"


def test_diff_no_derived_from_without_against_is_422(regions: RegionStage) -> None:
    """The fixture base has no derived_from_artifact_id; baseline=parent fails."""
    response = _get(
        regions,
        f"/artifacts/{regions.base_id}/regions/diff",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 422
    assert error_body(response).code == "artifact.invalid_region_request"
    assert "against" in error_body(response).detail


def test_diff_cross_workspace_target_is_404(regions: RegionStage) -> None:
    regions.api.raw.cookies.set(SESSION_COOKIE, regions.stage.session_cookie)
    regions.api.raw.cookies.set(CSRF_COOKIE, regions.stage.csrf_value)
    try:
        response = regions.api.raw.get(
            f"/v1/workspaces/{regions.stage.other_workspace.id}"
            f"/artifacts/{regions.base_id}/regions/diff",
            headers={
                "Origin": "http://testserver",
                "X-CSRF-Token": regions.stage.csrf_value,
            },
        )
    finally:
        regions.api.raw.cookies.clear()

    assert response.status_code == 404


def test_diff_cross_workspace_against_is_404(regions: RegionStage) -> None:
    v1_id = _patch_chain(
        regions, [wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")]
    )
    regions.api.raw.cookies.set(SESSION_COOKIE, regions.stage.session_cookie)
    regions.api.raw.cookies.set(CSRF_COOKIE, regions.stage.csrf_value)
    try:
        response = regions.api.raw.get(
            f"/v1/workspaces/{regions.stage.other_workspace.id}"
            f"/artifacts/{v1_id}/regions/diff?against={regions.base_id}",
            headers={
                "Origin": "http://testserver",
                "X-CSRF-Token": regions.stage.csrf_value,
            },
        )
    finally:
        regions.api.raw.cookies.clear()

    assert response.status_code == 404


def test_diff_needs_view_artifacts(regions: RegionStage) -> None:
    response = _get(
        regions,
        f"/artifacts/{regions.base_id}/regions/diff?against={regions.base_id}",
        token=regions.stage.blind_token,
    )

    assert response.status_code == 403


def test_diff_non_region_artifact_is_422(regions: RegionStage) -> None:
    response = _get(
        regions,
        f"/artifacts/{regions.source_id}/regions/diff?against={regions.source_id}",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 422
    assert error_body(response).code == "artifact.invalid_region_request"


def test_diff_happy_path_through_typed_endpoint(regions: RegionStage) -> None:
    """The typed client endpoint returns the parsed diff response."""
    v1_id = _patch_chain(
        regions, [wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")]
    )

    result = regions.api.artifacts.diff_tiff_regions(
        workspace_id=regions.stage.workspace.id,
        artifact_id=v1_id,
        headers={"Authorization": f"Bearer {regions.stage.reader_token}"},
    )

    assert result.status_code == 200
    diff = result.data
    assert diff.method == "patch_metadata"
    assert diff.base_artifact_id == regions.base_id
    assert diff.target_artifact_id == v1_id
    assert diff.summary.base_total == 2
    assert diff.summary.target_total == 2
    assert diff.summary.modified == 1
    assert diff.summary.unchanged == 1
    assert len(diff.modified) == 1
    assert diff.modified[0].base_index == 0
    assert diff.modified[0].target_index == 0
    assert diff.modified[0].text_changed is True
    assert diff.modified[0].geometry_changed is False


# --- X-Grafy-Derived-From header tests ---


def test_content_derived_from_header_on_200(regions: RegionStage) -> None:
    """Derived artifacts carry X-Grafy-Derived-From on the content response.

    The header is set in the headers dict before the ETag/304 check in
    get_artifact_content, so both 200 and 304 responses carry it. Inline
    region artifacts never reach the 304 path (content_etag returns None for
    them), so only the 200 case is exercised here.
    """
    v1_id = _patch_chain(
        regions, [wire.SetRegionTextOp(op="set_text", index=0, text="Nowa")]
    )

    response = _get(
        regions,
        f"/artifacts/{v1_id}/content",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 200
    assert response.headers["X-Grafy-Derived-From"] == str(regions.base_id)


def test_content_no_derived_from_header_when_not_derived(
    regions: RegionStage,
) -> None:
    response = _get(
        regions,
        f"/artifacts/{regions.base_id}/content",
        token=regions.stage.reader_token,
    )

    assert response.status_code == 200
    assert "X-Grafy-Derived-From" not in response.headers


def test_patch_metadata_now_includes_index_map(regions: RegionStage) -> None:
    """F1: the stored region_patch metadata carries index_map for the diff fast path."""
    request = wire.PatchTiffRegionsRequest(
        ops=[
            wire.SetRegionTextOp(op="set_text", index=0, text="Nowa"),
            wire.DeleteRegionOp(op="delete", index=1, reason="duplicate"),
        ]
    )

    result = regions.patch(request, token=regions.stage.editor_token)

    assert result.status_code == 201
    created = regions.stored(result.data.receipt.artifact_id)
    region_patch = created.metadata["region_patch"]
    assert "index_map" in region_patch
    assert region_patch["index_map"] == result.data.receipt.index_map
    assert region_patch["delete_reasons"] == {"1": "duplicate"}
