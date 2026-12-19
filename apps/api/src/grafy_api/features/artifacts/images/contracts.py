from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class ImageRead:
    body: bytes
    content_type: str
    etag: str
    not_modified: bool = False
