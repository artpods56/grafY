"""Human names that can identify an input without exposing its storage key."""

from pathlib import PureWindowsPath

from grafy_core.artifacts import JsonObject, LibraryProvenance


def artifact_source_name(
    library_name: str | None,
    provenance: LibraryProvenance | None,
    metadata: JsonObject,
) -> str | None:
    if library_name:
        return library_name
    if provenance and provenance.name:
        return provenance.name
    if provenance and provenance.original_filename:
        return PureWindowsPath(provenance.original_filename).name
    title = metadata.get("title")
    if isinstance(title, str) and title.strip():
        return title.strip()
    for key in ("original_filename", "download_name", "source_name"):
        value = metadata.get(key)
        if isinstance(value, str) and value.strip() and "://" not in value:
            # Accept a filename from either platform without its local path.
            return PureWindowsPath(value.strip()).name
    return None
