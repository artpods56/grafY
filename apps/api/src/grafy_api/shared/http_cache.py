def matches_current_etag(if_none_match: str | None, etag: str) -> bool:
    """Compare If-None-Match against the current entity tag for a GET."""
    if if_none_match is None:
        return False

    etag = etag.removeprefix("W/")
    for candidate in if_none_match.split(","):
        if candidate.strip().removeprefix("W/") in {etag, "*"}:
            return True

    return False
