import gzip
import hashlib
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request, Response

from grafy_core.application.identity.authorization import authorize_workspace
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.plugins import PluginRegistry

from grafy_api.features.catalog.dependencies import (
    CatalogPolicyDependency,
    PluginRegistryDependency,
)
from grafy_api.features.catalog.packs import CatalogPolicy
from grafy_api.features.catalog.schemas import (
    CatalogPackResponse,
    NodeRegistryResponse,
    SetPackSubscriptionRequest,
)
from grafy_api.features.catalog.snapshot import CatalogSnapshot
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability_dependency,
)
from grafy_api.shared.http_cache import matches_current_etag


ViewCatalogAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
]
ManagePacksAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.MANAGE_PACKS),
]

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["workbench"])


@dataclass(frozen=True, slots=True)
class _CatalogContent:
    body: bytes
    compressed: bytes
    etag: str


@lru_cache(maxsize=8)
def _catalog_content(
    registry: PluginRegistry, policy: CatalogPolicy, subscribed: frozenset[str]
) -> _CatalogContent:
    # The deployment freezes its registry at startup. Only pack subscriptions
    # vary by Workspace, so identical sets can share the serialized response.
    catalog = NodeRegistryResponse.from_snapshot(
        CatalogSnapshot.from_registry(registry), policy, subscribed
    )
    body = catalog.model_dump_json(by_alias=True).encode()
    return _CatalogContent(
        body=body,
        compressed=gzip.compress(body, compresslevel=5),
        etag=f'W/"{hashlib.sha256(body).hexdigest()}"',
    )


@router.get("/nodes", response_model=NodeRegistryResponse)
async def list_nodes(
    request: Request,
    registry: PluginRegistryDependency,
    access: ViewCatalogAccess,
    policy: CatalogPolicyDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> Response:
    async with uow_factory() as uow:
        subscribed = await uow.workspace_packs.list_slugs(access.workspace_id)
    content = _catalog_content(registry, policy, subscribed | policy.always_on_slugs)
    headers = {
        "Cache-Control": "private, no-cache",
        "Vary": "Accept-Encoding",
        "ETag": content.etag,
    }
    if matches_current_etag(request.headers.get("if-none-match"), content.etag):
        return Response(status_code=304, headers=headers)

    body = content.body
    encodings = request.headers.get("accept-encoding", "").lower().split(",")
    if "gzip" in (encoding.strip() for encoding in encodings):
        body = content.compressed
        headers["Content-Encoding"] = "gzip"
    return Response(body, media_type="application/json", headers=headers)


@router.get("/packs", response_model=list[CatalogPackResponse])
async def list_packs(
    access: ViewCatalogAccess,
    policy: CatalogPolicyDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> list[CatalogPackResponse]:
    async with uow_factory() as uow:
        subscribed = await uow.workspace_packs.list_slugs(access.workspace_id)
    subscribed |= policy.always_on_slugs
    return [
        CatalogPackResponse.from_pack(pack, pack.definition.slug in subscribed)
        for pack in policy.packs
    ]


@router.put("/packs/{pack_slug}", response_model=CatalogPackResponse)
async def set_pack_subscription(
    pack_slug: str,
    body: SetPackSubscriptionRequest,
    access: ManagePacksAccess,
    policy: CatalogPolicyDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
) -> CatalogPackResponse:
    pack = next(
        (pack for pack in policy.packs if pack.definition.slug == pack_slug), None
    )
    if pack is None:
        raise HTTPException(status_code=404, detail="Pack not found")
    if not body.subscribed and pack.definition.always_on:
        raise HTTPException(status_code=400, detail="This pack is always on")

    async with uow_factory() as uow:
        await authorize_workspace(
            uow.identity,
            actor=access.actor,
            workspace_id=access.workspace_id,
            capability=WorkspaceCapability.MANAGE_PACKS,
        )
        if body.subscribed:
            await uow.workspace_packs.enable(
                access.workspace_id,
                pack_slug,
                enabled_at=datetime.now(UTC),
                enabled_by_user_id=access.actor.user_id,
            )
        else:
            await uow.workspace_packs.disable(access.workspace_id, pack_slug)
        await uow.commit()
    return CatalogPackResponse.from_pack(pack, body.subscribed)


__all__ = ["router"]
