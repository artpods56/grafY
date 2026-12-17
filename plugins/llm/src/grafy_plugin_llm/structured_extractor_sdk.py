"""OpenAI SDK adapter for structured JSON extraction."""

import copy
import json
import re
from collections.abc import Mapping
from typing import Final, cast, final, override
from uuid import UUID

import httpx
from openai import (
    APIConnectionError,
    APIResponseValidationError,
    APIStatusError,
    APITimeoutError,
    AsyncOpenAI,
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
from grafy_core.contracts.extract import ExtractionRequest, ExtractionResult
from grafy_core.documents import PdfFile, RasterImage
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
from grafy_core.schema_contracts import parse_json_schema, validate_json_schema_value

from grafy_plugin_llm.completion_response import (
    check_choice_error,
    parse_chat_completion,
)
from grafy_plugin_llm.ocr import VisionLlmOcrProviderError
from grafy_plugin_llm.ocr_sdk import data_url, prepare_image
from grafy_plugin_llm.openai_client import (
    DEFAULT_OPENAI_BASE_URL,
    egress_rejection,
    safe_default_headers,
)
from grafy_plugin_llm.reasoning import reasoning_effort_param
from grafy_plugin_llm.structured_extractor import (
    LlmStructuredExtractorConfig,
    LlmStructuredExtractorProvider,
    LlmStructuredExtractorProviderError,
)

_PROVIDER: Final = "openai_compatible"
_SCHEMA_NAME_PATTERN: Final = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
_DEFAULT_SCHEMA_NAME: Final = "structured_extraction"


def _as_dict(value: object) -> dict[str, object] | None:
    if isinstance(value, dict):
        return cast(dict[str, object], value)
    return None


def _as_list(value: object) -> list[object] | None:
    if isinstance(value, list):
        return cast(list[object], value)
    return None


def _is_object_schema(schema: dict[str, object]) -> bool:
    declared = schema.get("type")
    if declared == "object":
        return True
    if isinstance(declared, list) and "object" in cast(list[object], declared):
        return True
    return "properties" in schema


def _allows_null(schema: dict[str, object]) -> bool:
    if "const" in schema and schema["const"] is not None:
        return False
    enum_values = _as_list(schema.get("enum"))
    if enum_values is not None and not any(value is None for value in enum_values):
        return False
    declared = schema.get("type")
    if declared is None and ("const" in schema or enum_values is not None):
        return True
    if declared == "null":
        return True
    if isinstance(declared, list) and "null" in cast(list[object], declared):
        return True
    for key in ("anyOf", "oneOf"):
        options = _as_list(schema.get(key))
        if options is None:
            continue
        for option in options:
            child = _as_dict(option)
            if child is not None and child.get("type") == "null":
                return True
    return False


def _with_null(schema: dict[str, object]) -> dict[str, object]:
    nulled_as_branch = ("anyOf", "oneOf", "$ref", "enum", "const")
    if any(key in schema for key in nulled_as_branch) or "type" not in schema:
        return {"anyOf": [schema, {"type": "null"}]}
    declared = schema["type"]
    if isinstance(declared, str):
        return {**schema, "type": [declared, "null"]}
    if isinstance(declared, list):
        return {**schema, "type": [*declared, "null"]}
    return {"anyOf": [schema, {"type": "null"}]}


def _strict_object(schema: dict[str, object]) -> None:
    props = _as_dict(schema.get("properties")) or {}
    required_names: set[str] = set()
    required_raw = _as_list(schema.get("required"))
    if required_raw is not None:
        for name in required_raw:
            if isinstance(name, str):
                required_names.add(name)
    schema["additionalProperties"] = False
    schema["required"] = list(props.keys())
    for name, prop in list(props.items()):
        prop_schema = _as_dict(prop)
        if name in required_names or prop_schema is None:
            continue
        if _allows_null(prop_schema):
            continue
        props[name] = _with_null(prop_schema)


def _normalize_in_place(node: object) -> None:
    items = _as_list(node)
    if items is not None:
        for item in items:
            _normalize_in_place(item)
        return
    schema = _as_dict(node)
    if schema is None:
        return
    for key in ("properties", "$defs"):
        raw = _as_dict(schema.get(key))
        if raw is not None:
            for child in raw.values():
                _normalize_in_place(child)
    if "items" in schema:
        _normalize_in_place(schema.get("items"))
    for key in ("anyOf", "oneOf"):
        raw = _as_list(schema.get(key))
        if raw is not None:
            for child in raw:
                _normalize_in_place(child)
    if _is_object_schema(schema):
        _strict_object(schema)


def normalize_strict_schema(schema: Mapping[str, object]) -> dict[str, object]:
    """Copy a JSON Schema into the shape OpenAI strict mode accepts.

    Every object schema forbids additional properties and lists every property
    as required. A property that was optional and did not already allow null
    gains a null alternative so the original schema's missing fields stay valid.
    """

    copied = copy.deepcopy(dict(schema))
    _normalize_in_place(copied)
    return copied


def _resolve_ref(
    schema: dict[str, object], root_schema: dict[str, object]
) -> dict[str, object]:
    ref = schema.get("$ref")
    if isinstance(ref, str) and ref.startswith("#/$defs/"):
        defs = _as_dict(root_schema.get("$defs"))
        if defs is not None:
            resolved = _as_dict(defs.get(ref.removeprefix("#/$defs/")))
            if resolved is not None:
                return resolved
    return schema


def _strip_synthesized_nulls(
    value: object,
    schema: dict[str, object],
    root_schema: dict[str, object] | None = None,
) -> object:
    """Remove ``null`` values synthesized for optional non-nullable wire fields."""

    root = schema if root_schema is None else root_schema
    resolved = _resolve_ref(schema, root)
    value_dict = _as_dict(value)
    if value_dict is not None and _is_object_schema(resolved):
        props = _as_dict(resolved.get("properties")) or {}
        required_raw = _as_list(resolved.get("required")) or []
        required_names = {name for name in required_raw if isinstance(name, str)}
        cleaned: dict[str, object] = {}
        for key, item in value_dict.items():
            prop_schema = _as_dict(props.get(key))
            if prop_schema is None:
                cleaned[key] = item
                continue
            target_schema = _resolve_ref(prop_schema, root)
            if (
                item is None
                and key not in required_names
                and not _allows_null(target_schema)
            ):
                continue
            cleaned[key] = _strip_synthesized_nulls(item, target_schema, root)
        return cleaned
    value_list = _as_list(value)
    if value_list is not None:
        items_schema = _as_dict(resolved.get("items"))
        if items_schema is not None:
            return [
                _strip_synthesized_nulls(item, items_schema, root)
                for item in value_list
            ]
    return value


def _safe_schema_name(name: str) -> str:
    if _SCHEMA_NAME_PATTERN.fullmatch(name):
        return name
    return _DEFAULT_SCHEMA_NAME


def _status_guidance(status_code: int) -> str:
    if status_code == 400:
        return (
            "The provider rejected the request. Check whether the model "
            "supports the supplied messages, including images, the chosen "
            "reasoning level, and strict JSON Schema response formatting."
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


def _system_text(
    config: LlmStructuredExtractorConfig, request: ExtractionRequest
) -> str:
    if request.instructions.strip():
        if config.system_prompt:
            return f"{config.system_prompt}\n\n{request.instructions}"
        return request.instructions
    return config.system_prompt


def _user_message(
    text: str | None,
    data_url: str | None,
) -> ChatCompletionUserMessageParam:
    if data_url is None:
        return ChatCompletionUserMessageParam(role="user", content=text or "")
    parts: list[ChatCompletionContentPartParam] = []
    if text is not None:
        parts.append(ChatCompletionContentPartTextParam(type="text", text=text))
    parts.append(
        ChatCompletionContentPartImageParam(
            type="image_url",
            image_url={"url": data_url},
        )
    )
    return ChatCompletionUserMessageParam(role="user", content=parts)


async def _image_data_url(image: RasterImage) -> str:
    try:
        mime, payload = await prepare_image(image)
    except VisionLlmOcrProviderError as exc:
        raise LlmStructuredExtractorProviderError(
            str(exc).replace("Vision LLM OCR", "LLM Structured Extractor"),
            code=exc.code,
            detail=exc.detail,
        ) from exc
    return data_url(mime, payload)


@final
class LlmStructuredExtractorSdkProvider(LlmStructuredExtractorProvider):
    """OpenAI SDK adapter that returns one JSON object for a text or image input."""

    def __init__(self, *, egress_policy: EgressPolicy | None = None) -> None:
        self._egress_policy = egress_policy

    @override
    async def extract(
        self,
        *,
        request: ExtractionRequest,
        config: LlmStructuredExtractorConfig,
        api_key: SecretStr,
        workspace_id: UUID,
        base_url: str = DEFAULT_OPENAI_BASE_URL,
    ) -> ExtractionResult:
        del workspace_id
        if isinstance(request.document, PdfFile):
            raise LlmStructuredExtractorProviderError(
                "LLM Structured Extractor does not support PDF documents yet."
            )
        try:
            schema_definition = parse_json_schema(
                request.json_schema,
                context="structured extraction schema",
            )
        except ValueError as exc:
            raise LlmStructuredExtractorProviderError(str(exc)) from exc
        wire_schema = (
            normalize_strict_schema(schema_definition)
            if config.strict_schema
            else schema_definition
        )
        messages: list[ChatCompletionMessageParam] = []
        system_text = _system_text(config, request)
        if system_text.strip():
            messages.append(
                ChatCompletionSystemMessageParam(role="system", content=system_text)
            )
        data_url: str | None = None
        if isinstance(request.document, RasterImage):
            await emit_node_progress(active_node_context(), "Preparing image…")
            data_url = await _image_data_url(request.document)
        messages.append(_user_message(request.text, data_url))
        response_format: ResponseFormatJSONSchema = {
            "type": "json_schema",
            "json_schema": {
                "name": _safe_schema_name(request.schema_name),
                "schema": wire_schema,
                "strict": config.strict_schema,
            },
        }
        completion_request: CompletionCreateParamsNonStreaming = {
            "model": config.model,
            "messages": messages,
            "temperature": config.temperature,
            "max_completion_tokens": config.max_completion_tokens,
            "response_format": response_format,
        }
        level = reasoning_effort_param(config.reasoning_effort)
        if level is not None:
            completion_request["reasoning_effort"] = level
        endpoint = f"{base_url}/chat/completions"
        api_key_value = api_key.get_secret_value()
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
                    default_headers=cast(
                        dict[str, str], safe_default_headers(api_key_value)
                    ),
                    # The SDK stub types this as httpx2; runtime accepts this httpx client.
                    http_client=http_client,  # pyright: ignore[reportArgumentType]
                ) as client:
                    await emit_node_progress(
                        active_node_context(), "Calling structured extractor…"
                    )
                    completion = await client.chat.completions.create(
                        **completion_request
                    )
        except APITimeoutError:
            code, detail = provider_unreachable_failure(_PROVIDER)
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor request to {endpoint!r} timed out "
                f"for model {config.model!r}",
                code=code,
                detail=detail,
            ) from None
        except APIStatusError as exc:
            code, detail = provider_status_failure(exc.status_code, provider=_PROVIDER)
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor request to {endpoint!r} returned HTTP "
                f"{exc.status_code} for model {config.model!r}. "
                f"{_status_guidance(exc.status_code)}",
                code=code,
                detail=detail,
            ) from None
        except (APIConnectionError, EgressRejectedError) as exc:
            rejection = egress_rejection(exc)
            if rejection is not None:
                raise LlmStructuredExtractorProviderError(
                    f"LLM Structured Extractor request to {endpoint!r} may not be "
                    f"dialed by this deployment for model {config.model!r}: "
                    f"{rejection}"
                ) from None
            code, detail = provider_unreachable_failure(_PROVIDER)
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor request to {endpoint!r} could not "
                f"connect for model {config.model!r}",
                code=code,
                detail=detail,
            ) from None
        except APIResponseValidationError:
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor response from {endpoint!r} did not "
                f"match the SDK response model for {config.model!r}"
            ) from None
        except OpenAIError as exc:
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor request to {endpoint!r} failed for "
                f"model {config.model!r} with {exc.__class__.__name__}"
            ) from None

        parsed = parse_chat_completion(
            completion,
            endpoint=endpoint,
            model=config.model,
            service_name="LLM Structured Extractor",
            error_type=LlmStructuredExtractorProviderError,
        )
        if not parsed.choices:
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor response from {endpoint!r} contained "
                f"no choices for model {config.model!r}"
            )
        choice = parsed.choices[0]
        check_choice_error(
            choice,
            endpoint=endpoint,
            model=config.model,
            service_name="LLM Structured Extractor",
            error_type=LlmStructuredExtractorProviderError,
        )
        if choice.message.refusal is not None and choice.message.refusal != "":
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor choice {choice.index} was refused "
                f"for model {config.model!r}"
            )
        assistant_content = choice.message.text_content()
        if assistant_content is None:
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor choice {choice.index} did not contain "
                f"text for model {config.model!r}"
            )
        try:
            parsed_json: object = json.loads(assistant_content)
        except json.JSONDecodeError:
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor choice {choice.index} returned "
                f"invalid JSON for model {config.model!r}"
            ) from None
        if config.strict_schema:
            parsed_json = _strip_synthesized_nulls(parsed_json, schema_definition)
        if not isinstance(parsed_json, dict):
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor choice {choice.index} JSON must be "
                f"an object for model {config.model!r}"
            )
        try:
            data = validate_json_schema_value(
                request.json_schema,
                cast(JsonObject, parsed_json),
            )
        except Exception:
            raise LlmStructuredExtractorProviderError(
                f"LLM Structured Extractor choice {choice.index} JSON did not "
                f"match the schema for model {config.model!r}"
            ) from None
        safe_usage: JsonObject = {}
        if parsed.usage is not None:
            safe_usage = {
                "prompt_tokens": parsed.usage.prompt_tokens,
                "completion_tokens": parsed.usage.completion_tokens,
                "total_tokens": parsed.usage.total_tokens,
            }
        resolved_model = (parsed.model or "").strip() or config.model
        return ExtractionResult(data=data, model=resolved_model, usage=safe_usage)
