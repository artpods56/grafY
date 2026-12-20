"""Prepare real uploaded files for Library scenarios in the test workspace."""

from uuid import UUID

from grafy_client import wire

from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

CSV_BYTES = b"station,salinity\nA,34.2\n"


def upload_csv(api: TestSDK, filename: str) -> wire.ImageUploadItemResponse:
    reserved = api.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename=filename,
            byte_size=len(CSV_BYTES),
            content_type="text/csv",
        ),
    )
    assert reserved.status_code == 201, reserved.text
    target = reserved.data
    sent = api.raw.request(
        target.method,
        target.url,
        content=CSV_BYTES,
        headers=target.headers or None,
    )
    if sent.status_code >= 400:
        raise AssertionError(sent.text)
    completed = api.uploads.complete_upload(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
    )
    assert completed.status_code == 200, completed.text
    return completed.data


def save_csv_to_library(api: TestSDK, filename: str = "measurements.csv") -> UUID:
    """Upload a real file and save it to the Library, returning its artifact id."""

    uploaded = upload_csv(api, filename)
    artifact_id = uploaded.artifact_id
    assert artifact_id is not None
    saved = api.library.save_library_artifact_from_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.SaveUploadedArtifactRequest(
            artifact_id=artifact_id,
            original_filename=uploaded.filename,
        ),
    )
    assert saved.status_code == 200, saved.text
    return artifact_id
