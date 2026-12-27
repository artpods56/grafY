import zlib
from pathlib import Path

import pytest
from PIL import Image

from grafy_core.nodes import UserFacingNodeError
from grafy_core.raster.codec import verify_staged_png


def _idat(data: bytes) -> bytes:
    chunk = b"IDAT" + data
    return len(data).to_bytes(4, "big") + chunk + zlib.crc32(chunk).to_bytes(4, "big")


@pytest.mark.parametrize("missing", [1, 2, 3, 4])
def test_staged_png_requires_complete_zlib_trailer(
    tmp_path: Path, missing: int
) -> None:
    path = tmp_path / "image.png"
    Image.new("RGB", (4, 4)).save(path)
    png = path.read_bytes()
    start = png.index(b"IDAT")
    end = start + 4 + int.from_bytes(png[start - 4 : start], "big")
    path.write_bytes(
        png[: start - 4] + _idat(png[start + 4 : end - missing]) + png[end + 4 :]
    )
    with Image.open(path) as image:
        image.verify()

    with pytest.raises(UserFacingNodeError, match="malformed"):
        verify_staged_png(path)


def test_staged_png_accepts_zlib_trailer_split_across_chunks(tmp_path: Path) -> None:
    path = tmp_path / "image.png"
    Image.new("RGBA", (256, 256)).save(path)
    png = path.read_bytes()
    start = png.index(b"IDAT")
    end = start + 4 + int.from_bytes(png[start - 4 : start], "big")
    data = png[start + 4 : end]
    path.write_bytes(
        png[: start - 4] + _idat(data[:-2]) + _idat(data[-2:]) + png[end + 4 :]
    )

    verify_staged_png(path)
