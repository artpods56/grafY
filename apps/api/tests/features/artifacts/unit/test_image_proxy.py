import pytest
from grafy_shared.config.tiler import TilerConfig
from pydantic import HttpUrl, SecretStr, ValidationError


def test_enabled_proxy_requires_strong_key() -> None:
    with pytest.raises(ValidationError):
        TilerConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            tiler_url=HttpUrl("http://tiler:8100"),
            tiler_shared_key=SecretStr("short"),
        )


@pytest.mark.parametrize(
    "keys", ["x" * 32 + ",short", "," + "x" * 32, ",".join(["x" * 32] * 3)]
)
def test_rotation_rejects_invalid_key_lists(keys: str) -> None:
    with pytest.raises(ValidationError):
        TilerConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            tiler_url=HttpUrl("http://tiler:8100"),
            tiler_shared_key=SecretStr(keys),
        )
