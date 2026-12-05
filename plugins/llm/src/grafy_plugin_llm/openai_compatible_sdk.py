import json
import os
from typing import Final, cast, final, override
from uuid import UUID

import httpx
from openai import (
    APIConnectionError,
    APIResponseValidationError,
    APIStatusError,
    APITimeoutError,
    AsyncOpenAI,
    Omit,
    OpenAIError,
)
from openai.types.chat import (
    ChatCompletionContentPartImageParam,
    ChatCompletionContentPartParam,
    ChatCompletionContentPartTextParam,
    ChatCompletionMessageParam,
    ChatCompletionSystemMessageParam,
    ChatCompletionUserMessageParam,
)
from openai.types.chat.completion_create_params import (
    CompletionCreateParamsNonStreaming,
)
from openai.types.shared_params import ResponseFormatJSONSchema
from pydantic import SecretStr

from grafy_core.artifacts import JsonObject
from grafy_core.domain.run_failures import (
    provider_status_failure,
    provider_unreachable_failure,
)
from grafy_core.egress import (
    EgressPolicy,
    EgressRejectedError,
    PinnedPublicAddressTransport,
)
from grafy_core.nodes import active_node_context, emit_node_progress
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.prompt_contracts import PromptMessage, PromptMessageRole
from grafy_core.schema_contracts import (
    parse_json_schema,
    validate_json_schema_value,
)
from grafy_core.ports.storage import FileStoragePort

from grafy_plugin_llm.completion_response import (
    check_choice_error,
    parse_chat_completion,
)
from grafy_plugin_llm.openai_compatible import (
    DEFAULT_OPENAI_BASE_URL,
    OpenAICompatibleConfig,
    OpenAICompatibleProvider,
    OpenAICompatibleProviderError,
    OpenAICompatibleProviderResponse,
)
from grafy_plugin_llm.reasoning import reasoning_effort_param
from grafy_plugin_llm.prompt_images import (
    PromptImageDataError,
    PromptImageDataLoader,
)


OPENAI_COMPATIBLE_MAX_IMAGES: Final = 8
# What a failure names as the provider: the key's provider kind.
_PROVIDER: Final = "openai_compatible"
OPENAI_COMPATIBLE_MAX_IMAGE_BYTES: Final = 20_000_000
OPENAI_COMPATIBLE_MAX_TOTAL_IMAGE_BYTES: Final = 50_000_000
OPENAI_COMPATIBLE_SUPPORTED_IMAGE_CONTENT_TYPES: Final = frozenset(
    {
        "image/gif",
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
    }
)


def egress_rejection(exc: BaseException) -> EgressRejectedError | None:
    """The egress refusal inside a wrapped connection error, if there was one."""

    current: BaseException | None = exc
    while current is not None:
        if isinstance(current, EgressRejectedError):
            return current
        current = current.__cause__
    return None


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


@final
class OpenAICompatibleSdkProvider(OpenAICompatibleProvider):
    """OpenAI SDK adapter for compatible Chat Completions providers."""

    def __init__(
        self,
        *,
        uow: UnitOfWorkPort,
        storage: FileStoragePort,
        egress_policy: EgressPolicy | None = None,
    ) -> None:
        self._uow = uow
        self._storage = storage
        # The OpenAI SDK builds its own requests, so the base URL an author named
        # can only be pinned from below. `None` takes the deployment policy named
        # by `GRAFY_EGRESS_TRUSTED_DESTINATIONS`, read when the request is dialed.
        self._egress_policy = egress_policy

    @override
    async def complete(
        self,
        messages: list[PromptMessage],
        json_schema: str | None,
        config: OpenAICompatibleConfig,
        api_key: SecretStr,
        /,
        *,
        workspace_id: UUID,
        base_url: str = DEFAULT_OPENAI_BASE_URL,
    ) -> OpenAICompatibleProviderResponse:
        image_count = sum(len(message.image_refs) for message in messages)
        if image_count > OPENAI_COMPATIBLE_MAX_IMAGES:
            raise OpenAICompatibleProviderError(
                "OpenAI-compatible completion requests support at most "
                f"{OPENAI_COMPATIBLE_MAX_IMAGES} images, got {image_count}"
            )

        request_messages: list[ChatCompletionMessageParam] = []
        total_image_bytes = 0
        image_loader = PromptImageDataLoader(
            uow=self._uow,
            storage=self._storage,
            provider_title="OpenAI-compatible completions",
            max_image_bytes=OPENAI_COMPATIBLE_MAX_IMAGE_BYTES,
            max_total_image_bytes=OPENAI_COMPATIBLE_MAX_TOTAL_IMAGE_BYTES,
            supported_content_types=(OPENAI_COMPATIBLE_SUPPORTED_IMAGE_CONTENT_TYPES),
        )
        for index, message in enumerate(messages):
            if message.role is PromptMessageRole.SYSTEM:
                if message.image_refs:
                    raise OpenAICompatibleProviderError(
                        f"System prompt message {index} cannot contain image refs"
                    )
                request_messages.append(
                    ChatCompletionSystemMessageParam(
                        role="system",
                        content=message.text,
                    )
                )
                continue
            if message.role is not PromptMessageRole.USER:
                raise OpenAICompatibleProviderError(
                    f"Unsupported prompt message role {message.role!r} at "
                    f"position {index}"
                )
            if not message.image_refs:
                request_messages.append(
                    ChatCompletionUserMessageParam(
                        role="user",
                        content=message.text,
                    )
                )
                continue

            content_parts: list[ChatCompletionContentPartParam] = [
                ChatCompletionContentPartTextParam(
                    type="text",
                    text=message.text,
                )
            ]
            prepared_images = sum(
                len(earlier.image_refs) for earlier in messages[:index]
            )
            for image_ref in message.image_refs:
                try:
                    image_url, image_bytes = await image_loader.data_url(
                        image_ref,
                        workspace_id=workspace_id,
                        remaining_total_bytes=(
                            OPENAI_COMPATIBLE_MAX_TOTAL_IMAGE_BYTES - total_image_bytes
                        ),
                    )
                except PromptImageDataError as exc:
                    cause = exc.__cause__ if exc.__cause__ is not None else exc
                    raise OpenAICompatibleProviderError(str(exc)) from cause
                total_image_bytes += image_bytes
                prepared_images += 1
                if image_count > 1:
                    await emit_node_progress(
                        active_node_context(),
                        f"Preparing image {prepared_images} of {image_count}",
                        current=prepared_images,
                        total=image_count,
                    )
                content_parts.append(
                    ChatCompletionContentPartImageParam(
                        type="image_url",
                        image_url={"url": image_url},
                    )
                )
            request_messages.append(
                ChatCompletionUserMessageParam(
                    role="user",
                    content=content_parts,
                )
            )

        request: CompletionCreateParamsNonStreaming = {
            "model": config.model,
            "messages": request_messages,
            "temperature": config.temperature,
            "max_completion_tokens": config.max_completion_tokens,
        }
        level = reasoning_effort_param(config.reasoning_effort)
        if level is not None:
            request["reasoning_effort"] = level
        if json_schema is not None:
            schema_object = parse_json_schema(
                json_schema,
                context=f"completion schema {config.schema_name!r}",
            )
            response_format: ResponseFormatJSONSchema = {
                "type": "json_schema",
                "json_schema": {
                    "name": config.schema_name,
                    "schema": schema_object,
                    "strict": config.strict,
                },
            }
            request["response_format"] = response_format

        endpoint = f"{base_url}/chat/completions"
        api_key_value = api_key.get_secret_value()
        default_headers = safe_default_headers(api_key_value)

        try:
            async with httpx.AsyncClient(
                timeout=config.timeout_ms / 1_000,
                limits=httpx.Limits(
                    max_connections=1000, max_keepalive_connections=100
                ),
                follow_redirects=False,
                transport=PinnedPublicAddressTransport(policy=self._egress_policy),
            ) as http_client:
                async with AsyncOpenAI(
                    api_key=api_key_value,
                    admin_api_key="",
                    organization="",
                    project="",
                    webhook_secret="",
                    base_url=base_url,
                    timeout=config.timeout_ms / 1_000,
                    max_retries=config.max_retries,
                    default_headers=cast(dict[str, str], default_headers),
                    # The SDK dials through either HTTP library: it accepts a legacy
                    # `httpx` client as readily as an `httpx2` one, and translates that
                    # library's exceptions into its own, which is how the egress pin
                    # under this client keeps retrying a destination's other addresses.
                    # Only the annotation of this parameter names `httpx2` alone, so the
                    # check the SDK makes itself stands in for the one waived here.
                    http_client=http_client,  # pyright: ignore[reportArgumentType]
                ) as client:
                    await emit_node_progress(active_node_context(), "Calling LLM…")
                    completion = await client.chat.completions.create(**request)
        except APITimeoutError:
            code, detail = provider_unreachable_failure(_PROVIDER)
            raise OpenAICompatibleProviderError(
                f"Chat Completions request to {endpoint!r} timed out for model "
                f"{config.model!r}",
                code=code,
                detail=detail,
            ) from None
        except APIStatusError as exc:
            if exc.status_code == 400:
                guidance = (
                    "The provider rejected the request. Check whether the model "
                    "supports the supplied messages, including images, the chosen "
                    "reasoning level, and strict JSON Schema response formatting."
                )
            elif exc.status_code == 401:
                guidance = "The provider did not accept the configured API key."
            elif exc.status_code == 402:
                guidance = (
                    "The provider requires additional credits or quota for this "
                    "request."
                )
            elif exc.status_code == 403:
                guidance = (
                    "The configured API key does not have access to this model "
                    "or endpoint."
                )
            elif exc.status_code == 404:
                guidance = "Check that the base URL and model identifier are correct."
            elif exc.status_code == 408:
                guidance = "The provider timed out while processing the request."
            elif exc.status_code == 429:
                guidance = "The provider rate limit or account quota was exceeded."
            elif 500 <= exc.status_code <= 599:
                guidance = (
                    "The provider is currently unavailable or failed while "
                    "processing the request."
                )
            else:
                guidance = "The provider rejected the request."
            code, detail = provider_status_failure(exc.status_code, provider=_PROVIDER)
            raise OpenAICompatibleProviderError(
                f"Chat Completions request to {endpoint!r} returned HTTP "
                f"{exc.status_code} for model {config.model!r}. {guidance}",
                code=code,
                detail=detail,
            ) from None
        except (APIConnectionError, EgressRejectedError) as exc:
            # SDK versions may wrap transport refusals in connection errors. A
            # refusal this deployment made is about the author's own configuration
            # and belongs in the message, while a provider that will not answer
            # does not get to put its text in front of them.
            rejection = egress_rejection(exc)
            if rejection is not None:
                raise OpenAICompatibleProviderError(
                    f"Chat Completions request to {endpoint!r} may not be dialed "
                    f"by this deployment for model {config.model!r}: {rejection}"
                ) from None
            code, detail = provider_unreachable_failure(_PROVIDER)
            raise OpenAICompatibleProviderError(
                f"Chat Completions request to {endpoint!r} could not connect for "
                f"model {config.model!r}",
                code=code,
                detail=detail,
            ) from None
        except APIResponseValidationError:
            raise OpenAICompatibleProviderError(
                f"Chat Completions response from {endpoint!r} did not match the "
                f"SDK response model for {config.model!r}"
            ) from None
        except OpenAIError as exc:
            raise OpenAICompatibleProviderError(
                f"Chat Completions request to {endpoint!r} failed for model "
                f"{config.model!r} with {exc.__class__.__name__}"
            ) from None

        parsed = parse_chat_completion(
            completion,
            endpoint=endpoint,
            model=config.model,
            service_name="Chat Completions",
            error_type=OpenAICompatibleProviderError,
        )

        if not parsed.choices:
            raise OpenAICompatibleProviderError(
                f"Chat Completions response from {endpoint!r} contained no choices "
                f"for model {config.model!r}"
            )

        choice = parsed.choices[0]
        check_choice_error(
            choice,
            endpoint=endpoint,
            model=config.model,
            service_name="Chat Completions",
            error_type=OpenAICompatibleProviderError,
        )
        if choice.message.refusal is not None and choice.message.refusal != "":
            raise OpenAICompatibleProviderError(
                f"Chat Completions choice {choice.index} was refused for model "
                f"{config.model!r}"
            )
        assistant_content = choice.message.text_content()
        if assistant_content is None:
            raise OpenAICompatibleProviderError(
                f"Chat Completions choice {choice.index} did not contain text for "
                f"model {config.model!r}"
            )

        structured_value: JsonObject | None = None
        if json_schema is not None:
            try:
                structured_json: object = json.loads(assistant_content)
            except json.JSONDecodeError:
                raise OpenAICompatibleProviderError(
                    f"Chat Completions choice {choice.index} returned invalid JSON "
                    f"for schema {config.schema_name!r} and model {config.model!r}"
                ) from None
            if not isinstance(structured_json, dict):
                raise OpenAICompatibleProviderError(
                    f"Chat Completions choice {choice.index} JSON must be an object "
                    f"for schema {config.schema_name!r} and model {config.model!r}"
                )
            try:
                structured_value = validate_json_schema_value(
                    json_schema,
                    cast(JsonObject, structured_json),
                )
            except Exception:
                raise OpenAICompatibleProviderError(
                    f"Chat Completions choice {choice.index} JSON did not match "
                    f"schema {config.schema_name!r} for model {config.model!r}"
                ) from None

        safe_usage: JsonObject = {}
        if parsed.usage is not None:
            safe_usage = {
                "prompt_tokens": parsed.usage.prompt_tokens,
                "completion_tokens": parsed.usage.completion_tokens,
                "total_tokens": parsed.usage.total_tokens,
            }
        resolved_model = (parsed.model or "").strip() or config.model
        return OpenAICompatibleProviderResponse(
            content=assistant_content,
            structured_value=structured_value,
            model=resolved_model,
            response_id=parsed.id,
            finish_reason=choice.finish_reason,
            usage=safe_usage,
        )
