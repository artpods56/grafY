"""Response contracts shared by credential API slices."""

from typing import ClassVar

from grafy_core.domain.credentials import CredentialVerificationStatus
from pydantic import BaseModel, ConfigDict


class CredentialApiModel(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(extra="forbid")


class CredentialVerificationResponse(CredentialApiModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(from_attributes=True)

    status: CredentialVerificationStatus
    message: str
    account_hint: str | None
