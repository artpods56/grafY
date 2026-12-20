from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.shared.app_state import require_resources

from grafy_api.features.credentials.service import CredentialService


@runtime_checkable
class _Services(Protocol):
    credentials: CredentialService


def credential_service(request: Request) -> CredentialService:
    return require_resources(request.app, _Services).credentials


CredentialDependency = Annotated[CredentialService, Depends(credential_service)]
