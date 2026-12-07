from datetime import datetime
from typing import Annotated, ClassVar
from uuid import UUID

from grafy_core.domain.credentials import (
    PROVIDER_KIND_PATTERN,
    CredentialVerificationStatus,
)
from grafy_core.domain.node_secrets import JsonValue
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    TypeAdapter,
    ValidationError,
    ValidatorFunctionWrapHandler,
    WrapValidator,
)

from grafy_api.credentials import MAX_CURATED_OPTIONS

_VERIFY_CONFIG = TypeAdapter(dict[str, JsonValue])


def _validate_filter_shape(
    value: object, handler: ValidatorFunctionWrapHandler
) -> object:
    try:
        return handler(value)
    except ValidationError:
        # A supplied dict key would otherwise be included in the error location.
        raise ValueError(
            f"Curated fields must map to lists of up to {MAX_CURATED_OPTIONS} strings"
        ) from None


type FieldOptionFilters = Annotated[
    dict[
        str,
        Annotated[
            list[Annotated[str, Field(strict=True)]],
            Field(max_length=MAX_CURATED_OPTIONS),
        ],
    ],
    WrapValidator(_validate_filter_shape),
]


def verification_config(value: dict[str, object]) -> dict[str, JsonValue]:
    return _VERIFY_CONFIG.validate_python(value)


class CredentialApiModel(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(extra="forbid")


class CredentialResponse(CredentialApiModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(from_attributes=True)

    id: UUID
    provider_kind: str
    label: str
    key_hint: str | None
    usable: bool
    supports_verification: bool
    verification_status: CredentialVerificationStatus
    verification_message: str | None
    verification_hint: str | None
    verified_at: datetime | None
    created_at: datetime
    updated_at: datetime
    base_url: str | None = None
    curatable_fields: list[str] = Field(default_factory=list)
    field_option_filters: dict[str, list[str]] = Field(default_factory=dict)


class CredentialListResponse(CredentialApiModel):
    credentials: list[CredentialResponse]


class CredentialVerificationResponse(CredentialApiModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(from_attributes=True)

    status: CredentialVerificationStatus
    message: str
    account_hint: str | None


class CredentialVerificationFailureDetail(CredentialApiModel):
    verification: CredentialVerificationResponse
    can_save_unverified: bool


class CredentialVerificationFailureResponse(CredentialApiModel):
    detail: CredentialVerificationFailureDetail


class CreateCredentialRequest(CredentialApiModel):
    provider_kind: str = Field(pattern=PROVIDER_KIND_PATTERN)
    label: str = Field(min_length=1, max_length=160)
    value: SecretStr
    verify: bool = True
    save_if_unverified: bool = False
    verify_config: dict[str, object] = Field(default_factory=dict)
    field_option_filters: FieldOptionFilters | None = None


class UpdateCredentialRequest(CredentialApiModel):
    label: str | None = Field(default=None, min_length=1, max_length=160)
    value: SecretStr | None = None
    verify: bool = True
    save_if_unverified: bool = False
    verify_config: dict[str, object] | None = None
    field_option_filters: FieldOptionFilters | None = None


class VerifySavedCredentialRequest(CredentialApiModel):
    config: dict[str, object] = Field(default_factory=dict)


class VerifyCandidateCredentialRequest(VerifySavedCredentialRequest):
    provider_kind: str = Field(pattern=PROVIDER_KIND_PATTERN)
    value: SecretStr
