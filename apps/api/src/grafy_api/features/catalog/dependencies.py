from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_core.plugins import PluginRegistry

from grafy_api.shared.app_state import get_identity, get_resources
from grafy_api.features.catalog.packs import CatalogPolicy


def plugin_registry(request: Request) -> PluginRegistry:
    return get_resources(request.app).plugin_registry


PluginRegistryDependency = Annotated[
    PluginRegistry,
    Depends(plugin_registry),
]


@runtime_checkable
class _PolicyOwner(Protocol):
    catalog_policy: CatalogPolicy


def catalog_policy(request: Request) -> CatalogPolicy:
    identity = get_identity(request.app)
    if not isinstance(identity, _PolicyOwner):
        raise RuntimeError("Catalog policy is not initialized")
    return identity.catalog_policy


CatalogPolicyDependency = Annotated[CatalogPolicy, Depends(catalog_policy)]
