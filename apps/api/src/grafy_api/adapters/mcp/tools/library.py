"""The Workspace Library: files and saved results a user keeps across Projects."""

import base64
import binascii
from typing import Annotated, Any, Final
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import GrafyClient, UploadItem
from pydantic import Field

from grafy_api.adapters.mcp.context import (
    DESTRUCTIVE,
    EDIT,
    IDEMPOTENT_EDIT,
    READ,
    dump,
    grafy,
    tool,
)

_MAX_INLINE_UPLOAD_BYTES: Final = 2 * 1024 * 1024


async def list_library() -> list[dict[str, Any]]:
    """Artifacts saved in the Workspace Library."""
    async with grafy() as (client, workspace_id):
        return [dump(item) for item in await client.library.list(workspace_id)]


async def upload_file(
    filename: Annotated[
        str, Field(description="The extension decides the file format")
    ],
    content_base64: str,
    save_to_library: bool = True,
) -> dict[str, Any]:
    """Upload a small file (up to 2 MiB) and get its typed artifact reference.

    Use reserve_upload, PUT and complete_upload for larger files or whenever
    the deployment uses signed object-storage URLs.
    """
    try:
        content = base64.b64decode(content_base64, validate=True)
    except binascii.Error as exc:
        raise ToolError("content_base64 is not valid base64") from exc
    if len(content) > _MAX_INLINE_UPLOAD_BYTES:
        raise ToolError("Inline uploads are limited to 2 MiB")
    async with grafy() as (client, workspace_id):
        upload = await client.uploads.upload(workspace_id, content, filename=filename)
        result, _ = await _upload_result(client, workspace_id, upload, save_to_library)
        return result


async def reserve_upload(
    filename: Annotated[
        str,
        Field(
            min_length=1,
            max_length=255,
            description="The extension decides the file format",
        ),
    ],
    byte_size: Annotated[
        int, Field(ge=0, description="Exact byte length of the file to upload")
    ],
    content_type: Annotated[
        str | None,
        Field(
            default=None,
            max_length=255,
            description="Optional MIME type, e.g. text/csv",
        ),
    ] = None,
) -> dict[str, Any]:
    """Reserve a file, then PUT exactly byte_size raw bytes before expires_at.

    For kind "storage" (S3/MinIO), stream directly to the short-lived, create-only
    signed url with the returned headers and NO Authorization header. Keep the URL
    secret. For kind "api", use a bearer-authenticated client on the Grafy API
    origin for the relative url (or use upload_file instead for up to 2 MiB).
    After a successful PUT, call complete_upload with upload_id.
    """
    if filename.strip() == "":
        raise ToolError("filename must not be blank")
    async with grafy() as (client, workspace_id):
        target = await client.uploads.reserve(
            workspace_id,
            filename=filename,
            byte_size=byte_size,
            content_type=content_type,
        )
        return dump(target)


async def complete_upload(
    upload_id: UUID,
    save_to_library: bool = True,
    folder_id: Annotated[
        UUID | None,
        Field(
            description="Optional Library folder to file the saved item in (requires save_to_library=true)"
        ),
    ] = None,
) -> dict[str, Any]:
    """Finish a successful PUT and return the typed artifact, saved by default.

    Without saving, content_hash is null. Supply the file's SHA-256 hex digest
    to place_artifacts or save the artifact with save_artifact_to_library first.
    """
    if folder_id is not None and not save_to_library:
        raise ToolError("folder_id requires save_to_library=true")
    async with grafy() as (client, workspace_id):
        upload = await client.uploads.complete(workspace_id, str(upload_id))
        result, resolved_folder_id = await _upload_result(
            client, workspace_id, upload, save_to_library, folder_id
        )
        return {
            **result,
            "folder_id": str(resolved_folder_id)
            if resolved_folder_id is not None
            else None,
        }


async def _upload_result(
    client: GrafyClient,
    workspace_id: UUID,
    upload: UploadItem,
    save_to_library: bool,
    folder_id: UUID | None = None,
) -> tuple[dict[str, Any], UUID | None]:
    content_hash: str | None = None
    saved = False
    resolved_folder_id: UUID | None = None
    if save_to_library and upload.artifact_id is not None:
        item = await client.library.save_from_upload(
            workspace_id,
            artifact_id=upload.artifact_id,
            original_filename=upload.filename,
        )
        content_hash = item.artifact.sha256
        saved = True
        resolved_folder_id = item.folder_id
        if folder_id is not None:
            await client.library.move_artifacts(
                workspace_id,
                artifact_ids=[item.artifact.artifact_id],
                folder_id=folder_id,
            )
            resolved_folder_id = folder_id
    return (
        {
            **dump(upload),
            "content_hash": content_hash,
            "saved_to_library": saved,
        },
        resolved_folder_id,
    )


async def save_result_to_library(
    project_id: UUID,
    node_id: str,
    output_port: str,
    name: str,
    call_path: list[str] | None = None,
    item_index: Annotated[
        int | None,
        Field(ge=0, description="Save one item of a list output instead of all"),
    ] = None,
    folder_id: Annotated[
        UUID | None,
        Field(description="Optional Library folder to file the saved item in"),
    ] = None,
) -> dict[str, Any]:
    """Keep a node's current result in the Library, so other Projects can use it
    and it survives the Project's next Run."""
    async with grafy() as (client, workspace_id):
        result = await client.runs.instance_result(
            workspace_id,
            project_id,
            node_id=node_id,
            call_path=call_path or [],
        )
        if result.result_fingerprint is None:
            raise ToolError(f"Node {node_id!r} has no result yet; run it first")
        item = await client.library.save_from_instance(
            workspace_id,
            project_id=project_id,
            node_id=node_id,
            result_fingerprint=result.result_fingerprint,
            output_port=output_port,
            name=name,
            call_path=tuple(call_path or []),
            item_index=item_index,
        )
        if folder_id is not None:
            await client.library.move_artifacts(
                workspace_id,
                artifact_ids=[item.artifact.artifact_id],
                folder_id=folder_id,
            )
            item = item.model_copy(update={"folder_id": folder_id})
    return dump(item)


async def save_artifact_to_library(
    artifact_id: UUID,
    name: str,
    folder_id: Annotated[
        UUID | None,
        Field(description="Optional Library folder to file the saved item in"),
    ] = None,
) -> dict[str, Any]:
    """Keep an existing Workspace artifact in the Library under a name.

    Use this after patch_tiff_regions, patch_table, patch_geo_features or
    create_artifact so the curated artifact appears in the Library, can be filed
    in folders, and can be placed on graphs without passing content_hash.
    """
    async with grafy() as (client, workspace_id):
        item = await client.library.save_artifact(
            workspace_id,
            artifact_id=artifact_id,
            name=name,
        )
        if folder_id is not None:
            await client.library.move_artifacts(
                workspace_id,
                artifact_ids=[item.artifact.artifact_id],
                folder_id=folder_id,
            )
            item = item.model_copy(update={"folder_id": folder_id})
    return dump(item)


async def delete_library_item(artifact_id: UUID) -> dict[str, Any]:
    """Remove an artifact from the Library. Graphs that use it keep their exact
    reference and show it as missing."""
    async with grafy() as (client, workspace_id):
        await client.library.delete(workspace_id, artifact_id)
    return {"deleted": str(artifact_id)}


async def list_library_folders() -> list[dict[str, Any]]:
    """Your Library folders (a tree; folders belong to you, not the Workspace)."""
    async with grafy() as (client, workspace_id):
        return [dump(item) for item in await client.library.list_folders(workspace_id)]


async def create_library_folder(
    name: str, parent_id: UUID | None = None
) -> dict[str, Any]:
    """Create a Library folder, at the top or inside another folder."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.library.create_folder(
                workspace_id, name=name, parent_id=parent_id
            )
        )


async def rename_library_folder(folder_id: UUID, name: str) -> dict[str, Any]:
    """Rename a Library folder."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.library.rename_folder(workspace_id, folder_id, name=name)
        )


async def move_library_folder(
    folder_id: UUID,
    parent_id: Annotated[UUID | None, Field(description="null moves it to the top")],
) -> dict[str, Any]:
    """Move a Library folder under another folder, or to the top."""
    async with grafy() as (client, workspace_id):
        return dump(
            await client.library.move_folder(
                workspace_id, folder_id, parent_id=parent_id
            )
        )


async def delete_library_folder(folder_id: UUID) -> dict[str, Any]:
    """Delete a Library folder; its artifacts stay in the Library, unfiled."""
    async with grafy() as (client, workspace_id):
        await client.library.delete_folder(workspace_id, folder_id)
    return {"deleted": str(folder_id)}


async def file_library_items(
    artifact_ids: Annotated[list[UUID], Field(min_length=1)],
    folder_id: Annotated[UUID | None, Field(description="null for unfiled")],
) -> dict[str, Any]:
    """Put Library artifacts in a folder, or take them out of folders."""
    async with grafy() as (client, workspace_id):
        await client.library.move_artifacts(
            workspace_id, artifact_ids=artifact_ids, folder_id=folder_id
        )
    return {"moved": [str(artifact_id) for artifact_id in artifact_ids]}


TOOLS: Final = (
    tool(list_library, READ, tags={"library"}),
    tool(upload_file, EDIT, tags={"library"}),
    tool(reserve_upload, EDIT, tags={"library"}),
    tool(complete_upload, EDIT, tags={"library"}),
    tool(save_result_to_library, EDIT, tags={"library"}),
    tool(save_artifact_to_library, EDIT, tags={"library"}),
    tool(delete_library_item, DESTRUCTIVE, tags={"library"}),
    tool(list_library_folders, READ, tags={"library", "folders"}),
    tool(create_library_folder, EDIT, tags={"library", "folders"}),
    tool(rename_library_folder, IDEMPOTENT_EDIT, tags={"library", "folders"}),
    tool(move_library_folder, IDEMPOTENT_EDIT, tags={"library", "folders"}),
    tool(delete_library_folder, DESTRUCTIVE, tags={"library", "folders"}),
    tool(file_library_items, IDEMPOTENT_EDIT, tags={"library", "folders"}),
)
