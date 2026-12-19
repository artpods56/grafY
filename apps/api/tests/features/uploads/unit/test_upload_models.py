from datetime import timedelta

import pytest
from grafy_api.features.uploads.contracts import UploadServiceConfig
from grafy_api.features.uploads.schemas import CreateUploadRequest
from grafy_api.shared.settings import STAGED_UPLOAD_HARD_MAX_BYTES
from pydantic import ValidationError


def test_create_upload_request_strips_and_rejects_blank_filename() -> None:
    request = CreateUploadRequest(filename="  notes.bin  ", byte_size=1)
    assert request.filename == "notes.bin"

    with pytest.raises(ValidationError, match="Upload filename is required"):
        _ = CreateUploadRequest(filename="   ", byte_size=1)


def test_create_upload_request_rejects_size_above_hard_max() -> None:
    with pytest.raises(ValidationError):
        _ = CreateUploadRequest(
            filename="huge.bin",
            byte_size=STAGED_UPLOAD_HARD_MAX_BYTES + 1,
        )


def test_upload_service_config_rejects_lifetime_not_exceeding_target_ttl() -> None:
    with pytest.raises(ValidationError, match="lifetime must exceed"):
        _ = UploadServiceConfig(
            upload_lifetime=timedelta(minutes=10),
            upload_target_ttl=timedelta(minutes=15),
        )
