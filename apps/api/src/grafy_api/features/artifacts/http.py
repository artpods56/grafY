from collections.abc import Awaitable
from typing import Annotated

from fastapi import Header, Query
from fastapi.responses import Response
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.images.service import IMAGE_CACHE_CONTROL
from grafy_api.shared.auth_dependencies import (
    require_workspace_capability_dependency,
)

ViewArtifacts = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
]

EditProject = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
]


Page = Annotated[int, Query(ge=0, le=1023)]
Conditional = Annotated[str | None, Header(alias="If-None-Match")]


async def image_response(read: Awaitable[ImageRead]) -> Response:
    result = await read
    return Response(
        result.body,
        status_code=304 if result.not_modified else 200,
        media_type=result.content_type or None,
        headers={"ETag": result.etag, "Cache-Control": IMAGE_CACHE_CONTROL},
    )
