"""Shared OpenAI-compatible URL, model-list, and request helpers."""

import json
import os
from collections.abc import Mapping
from dataclasses import dataclass
from ipaddress import ip_address
from typing import cast

import httpx
from openai import Omit
from pydantic import AnyHttpUrl, SecretStr, TypeAdapter

from grafy_core.providers.verification import UNREACHABLE, verify_http_credential
from grafy_core.domain.credentials import CredentialVerificationResult
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.providers.egress import EgressRejectedError
from grafy_core.nodes.field_options import (
    FieldOption,
    FieldOptionsContext,
    FieldOptionsResult,
    FieldOptionsStatus,
)

from grafy_plugin_ai.llm.reasoning import is_openrouter, reasoning_choices

DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"
MAX_PROVIDER_MODELS = 2_000
_MAX_MODELS_RESPONSE_BYTES = 4 * 1024 * 1024
_UNREACHABLE_MODELS = "Could not reach provider endpoint to list models."
_NON_CHAT_MODEL_FRAGMENTS = (
    "embedding",
    "whisper",
    "tts-",
    "dall-e",
    "moderation",
    "sora",
    "babbage",
    "davinci",
    "audio-",
)


def resolve_openai_base_url(config: Mapping[str, JsonValue]) -> str:
    """Extract and validate the credential's bound ``base_url``."""

    raw = config.get("base_url", DEFAULT_OPENAI_BASE_URL)
    if not isinstance(raw, str):
        raise ValueError("Credential base_url must be a string")
    return validate_openai_base_url(raw)


def validate_openai_base_url(value: str) -> str:
    """Accept an OpenAI-compatible base URL and return it without a trailing slash.

    HTTPS is required except for localhost and loopback addresses. User info,
    a query, and a fragment are rejected so a credential cannot hide in the URL.
    """

    if value != value.strip():
        raise ValueError("base_url must not have surrounding whitespace")
    url = TypeAdapter(AnyHttpUrl).validate_python(value)
    if url.username is not None or url.password is not None:
        raise ValueError("base_url must not include user information")
    if url.query is not None:
        raise ValueError("base_url must not include a query")
    if url.fragment is not None:
        raise ValueError("base_url must not include a fragment")
    host = url.host
    if host is None:
        raise ValueError("base_url must include a host")
    if url.scheme == "http":
        is_loopback = host == "localhost"
        if host.startswith("[") and host.endswith("]"):
            host = host[1:-1]
        if not is_loopback:
            try:
                is_loopback = ip_address(host).is_loopback
            except ValueError:
                is_loopback = False
        if not is_loopback:
            raise ValueError(
                "base_url must use HTTPS unless it targets localhost or a "
                "loopback IP address"
            )
    return str(url).rstrip("/")


def egress_rejection(exc: BaseException) -> EgressRejectedError | None:
    """The egress refusal inside a wrapped connection error, if there was one."""

    current: BaseException | None = exc
    while current is not None:
        if isinstance(current, EgressRejectedError):
            return current
        current = current.__cause__
    return None


def vision_status_guidance(status_code: int) -> str:
    """What to check after an image request failed with this HTTP status."""

    if status_code == 400:
        return (
            "The provider rejected the request. Check whether the model "
            "accepts image inputs and the chosen reasoning level."
        )
    if status_code == 401:
        return "The provider did not accept the configured API key."
    if status_code == 402:
        return "The provider requires additional credits or quota for this request."
    if status_code == 403:
        return "The configured API key does not have access to this model or endpoint."
    if status_code == 404:
        return "Check that the base URL and model identifier are correct."
    if status_code == 408:
        return "The provider timed out while processing the request."
    if status_code == 429:
        return "The provider rate limit or account quota was exceeded."
    if 500 <= status_code <= 599:
        return (
            "The provider is currently unavailable or failed while "
            "processing the request."
        )
    return "The provider rejected the request."


def safe_default_headers(api_key_value: str) -> dict[str, str | Omit]:
    """Send this request's bearer token and drop ambient OpenAI environment headers."""

    custom_headers_env = os.environ.get("OPENAI_CUSTOM_HEADERS")
    headers: dict[str, str | Omit] = {}
    if custom_headers_env is not None:
        for line in custom_headers_env.split("\n"):
            colon = line.find(":")
            if colon >= 0:
                header_name = line[:colon].strip()
                if header_name:
                    headers[header_name] = Omit()
    headers["OpenAI-Organization"] = Omit()
    headers["OpenAI-Project"] = Omit()
    headers["Authorization"] = f"Bearer {api_key_value}"
    return headers


def _is_non_chat_model(model_id: str) -> bool:
    lowered = model_id.lower()
    for fragment in _NON_CHAT_MODEL_FRAGMENTS:
        if fragment in lowered:
            return True
    return False


def _supports_image_input(item: dict[str, object]) -> bool | None:
    architecture = item.get("architecture")
    if not isinstance(architecture, dict):
        return None
    modalities = cast(dict[str, object], architecture).get("input_modalities")
    if not isinstance(modalities, list) or not modalities:
        return None
    for modality in cast(list[object], modalities):
        if isinstance(modality, str) and modality.strip().lower() == "image":
            return True
    return False


@dataclass(frozen=True, slots=True)
class _ModelEntry:
    option: FieldOption
    created: float
    image_input: bool | None


def _extract_model_entries(body: object, *, openrouter: bool) -> list[_ModelEntry]:
    if not isinstance(body, dict):
        return []
    raw_models = cast(dict[str, object], body).get("data")
    if not isinstance(raw_models, list):
        return []
    seen: set[str] = set()
    entries: list[_ModelEntry] = []
    for item in cast(list[object], raw_models):
        if not isinstance(item, dict):
            continue
        item_map = cast(dict[str, object], item)
        model_id = item_map.get("id")
        if not isinstance(model_id, str):
            continue
        cleaned = model_id.strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        raw_created = item_map.get("created")
        created = (
            float(raw_created)
            if isinstance(raw_created, int | float)
            and not isinstance(raw_created, bool)
            else 0.0
        )
        option = FieldOption(
            cleaned,
            dependent_choices=reasoning_choices(item_map, openrouter=openrouter),
        )
        entries.append(_ModelEntry(option, created, _supports_image_input(item_map)))
    return entries


async def list_openai_compatible_models(
    context: FieldOptionsContext,
    *,
    max_models: int = MAX_PROVIDER_MODELS,
    require_image_input: bool = False,
) -> FieldOptionsResult:
    """Offer the configured origin's ``/models`` entries for a model field."""

    resolved = context.secrets.get("api_key")
    if resolved is None:
        return FieldOptionsResult(
            status=FieldOptionsStatus.UNCONFIGURED,
            message="Configure an API key to list provider models.",
        )
    try:
        base_url = resolve_openai_base_url(resolved.config)
    except Exception:
        return FieldOptionsResult(
            status=FieldOptionsStatus.UNREACHABLE, message=_UNREACHABLE_MODELS
        )
    try:
        async with context.http_client.stream(
            "GET",
            f"{base_url.rstrip('/')}/models",
            headers={"Authorization": f"Bearer {resolved.value.get_secret_value()}"},
            follow_redirects=False,
        ) as response:
            if response.status_code in {401, 403}:
                return FieldOptionsResult(
                    status=FieldOptionsStatus.INVALID_CREDENTIAL,
                    message="Provider rejected the API key.",
                )
            if response.status_code == 404:
                return FieldOptionsResult(
                    status=FieldOptionsStatus.UNREACHABLE,
                    message="Endpoint did not expose /models.",
                )
            if response.status_code != 200:
                return FieldOptionsResult(
                    status=FieldOptionsStatus.UNREACHABLE,
                    message=_UNREACHABLE_MODELS,
                )
            body = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=16_384):
                body.extend(chunk)
                if len(body) > _MAX_MODELS_RESPONSE_BYTES:
                    return FieldOptionsResult(
                        status=FieldOptionsStatus.UNREACHABLE,
                        message="Provider model list exceeded the response size limit.",
                    )
    except EgressRejectedError:
        return FieldOptionsResult(
            status=FieldOptionsStatus.EGRESS_BLOCKED,
            message="Endpoint is blocked by deployment egress policy.",
        )
    except httpx.HTTPError:
        return FieldOptionsResult(
            status=FieldOptionsStatus.UNREACHABLE, message=_UNREACHABLE_MODELS
        )

    try:
        parsed = json.loads(body)
    except (ValueError, RecursionError):
        return FieldOptionsResult(
            status=FieldOptionsStatus.UNREACHABLE,
            message="Provider returned an unreadable model list.",
        )

    entries = _extract_model_entries(parsed, openrouter=is_openrouter(base_url))
    filtered = [
        entry for entry in entries if not _is_non_chat_model(entry.option.value)
    ]
    candidates = filtered if filtered else entries
    if require_image_input:
        vision_candidates = [entry for entry in candidates if entry.image_input is True]
        if vision_candidates:
            candidates = vision_candidates
    candidates.sort(key=lambda item: (-item.created, item.option.value.lower()))
    total_count = len(candidates)
    limited = candidates[:max_models]
    return FieldOptionsResult(
        status=FieldOptionsStatus.OK,
        options=tuple(item.option for item in limited),
        total_count=total_count,
        truncated=total_count > len(limited),
    )


async def list_openai_compatible_vision_models(
    context: FieldOptionsContext,
    *,
    max_models: int = MAX_PROVIDER_MODELS,
) -> FieldOptionsResult:
    """Offer vision-capable ``/models`` entries when the provider reports modalities."""

    return await list_openai_compatible_models(
        context, max_models=max_models, require_image_input=True
    )


def _model_count(body: object) -> str | None:
    if isinstance(body, dict):
        models = cast(dict[str, object], body).get("data")
        if isinstance(models, list):
            return f"{len(cast(list[object], models))} models available"
    return None


async def verify_openai_compatible_api_key(
    key: SecretStr, config: Mapping[str, JsonValue], client: httpx.AsyncClient
) -> CredentialVerificationResult:
    """Confirm a bearer key against the configured origin's ``/models`` endpoint."""

    base_url = config.get("base_url", "https://api.openai.com/v1")
    if not isinstance(base_url, str):
        return UNREACHABLE
    try:
        base_url = validate_openai_base_url(base_url)
    except ValueError:
        return UNREACHABLE
    return await verify_http_credential(
        client,
        f"{base_url.rstrip('/')}/models",
        f"Bearer {key.get_secret_value()}",
        message="Verified OpenAI-compatible key.",
        account_hint=_model_count,
        missing_endpoint_message="Endpoint did not expose /models for verification.",
    )
