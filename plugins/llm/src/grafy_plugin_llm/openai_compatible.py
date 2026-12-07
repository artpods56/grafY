from collections.abc import Mapping
from ipaddress import ip_address
import json
from typing import Annotated, Protocol, cast, final, override
from uuid import UUID

import grafy_workbench.schema.nodes as _schema_nodes
import httpx
from grafy_core.artifacts import JsonObject, NodeConfig, NodeInput, NodeOutput
from grafy_core.config_ui import field_ui, when_port_connected
from grafy_core.credential_verification import UNREACHABLE, verify_http_credential
from grafy_core.domain.credentials import CredentialVerificationResult
from grafy_core.domain.node_secrets import JsonValue
from grafy_core.domain.run_failures import FailureCode, FailureDetail
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.egress import EgressRejectedError
from grafy_core.field_options import (
    FieldOption,
    FieldOptionsContext,
    FieldOptionsResult,
    FieldOptionsStatus,
)
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    NodeSecretMissingError,
    UserFacingNodeError,
    bind_active_node,
)
from grafy_core.plugins import (
    NodeHttpEgressContract,
    NodeSecretInput,
    PluginRuntimeContext,
)
from grafy_core.ports.node_secrets import NodeSecretResolverPort
from grafy_core.prompt_contracts import PromptMessage
from grafy_core.runtime.artifact_values import inline_model_artifact
from grafy_workbench.schema.values import JsonSchemaText
from pydantic import (
    AnyHttpUrl,
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    StrictStr,
    TypeAdapter,
    model_validator,
)

import grafy_plugin_llm.prompt as _prompt
from grafy_plugin_llm.artifacts import COMPLETION, CompletionPayload
from grafy_plugin_llm.declaration import LLM
from grafy_plugin_llm.reasoning import (
    REASONING_EFFORT_LABELS,
    ReasoningEffortChoice,
)

_ = (_prompt.__name__, _schema_nodes.__name__)  # notes classes before these ports


LLM.register(inline_model_artifact(COMPLETION, CompletionPayload))


DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1"


def drop_legacy_base_url(data: object) -> object:
    """Ignore legacy node-level ``base_url`` in saved graph documents."""

    if isinstance(data, Mapping) and "base_url" in data:
        return {key: value for key, value in data.items() if key != "base_url"}
    return data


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


class OpenAICompatibleConfig(NodeConfig):
    model: StrictStr = Field(
        default="gpt-4.1-mini",
        min_length=1,
        description="Provider model identifier.",
        json_schema_extra=field_ui(dynamic_options=True),
    )
    temperature: float = Field(
        default=0.0,
        ge=0.0,
        le=2.0,
        description="Sampling temperature passed to the provider.",
        json_schema_extra=field_ui(advanced=True, widget="slider"),
    )
    reasoning_effort: ReasoningEffortChoice = Field(
        default="default",
        title="Reasoning level",
        description=(
            "How much a reasoning model may think before answering. Default sends "
            "no level and leaves the model's own setting alone. More thinking "
            "costs time and tokens, and a model that cannot reason rejects the "
            "levels."
        ),
        json_schema_extra=field_ui(
            advanced=True, widget="segmented", enum_labels=REASONING_EFFORT_LABELS
        ),
    )
    max_completion_tokens: int = Field(
        default=2_048,
        ge=1,
        le=1_000_000,
        description="Maximum number of generated tokens.",
        json_schema_extra=field_ui(advanced=True),
    )
    timeout_ms: int = Field(
        default=120_000,
        ge=1_000,
        le=900_000,
        description="Maximum provider request time in milliseconds.",
        json_schema_extra=field_ui(advanced=True),
    )
    max_retries: int = Field(
        default=0,
        ge=0,
        le=5,
        description=(
            "Maximum SDK retries after a failed provider request. Keep at zero "
            "when duplicate provider calls are unacceptable."
        ),
        json_schema_extra=field_ui(advanced=True),
    )
    schema_name: StrictStr = Field(
        default="structured_response",
        min_length=1,
        max_length=64,
        pattern=r"^[a-zA-Z0-9_-]+$",
        description="Provider-facing name used when a JSON Schema is connected.",
        json_schema_extra=field_ui(visible_when=when_port_connected("json_schema")),
    )
    strict: bool = Field(
        default=True,
        description="Whether the provider must enforce a connected JSON Schema.",
        json_schema_extra=field_ui(
            widget="switch", visible_when=when_port_connected("json_schema")
        ),
    )

    @model_validator(mode="before")
    @classmethod
    def _ignore_legacy_base_url(cls, data: object) -> object:
        return drop_legacy_base_url(data)


class OpenAICompatibleInput(NodeInput):
    messages: Annotated[
        list[PromptMessage],
        Field(
            min_length=1, title="Instructions", description="Ordered prompt messages."
        ),
    ]
    json_schema: Annotated[
        JsonSchemaText | None,
        Field(
            title="Answer format",
            description="Optional schema for a structured completion.",
        ),
    ] = None


class OpenAICompatibleOutput(NodeOutput):
    completion: Annotated[
        CompletionPayload,
        Field(
            title="Answer", description="Completion content and safe provider metadata."
        ),
    ]


class OpenAICompatibleProviderResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: StrictStr
    structured_value: JsonObject | None = None
    model: StrictStr = Field(min_length=1)
    response_id: StrictStr | None = None
    finish_reason: StrictStr | None = None
    usage: JsonObject = Field(default_factory=dict)


class OpenAICompatibleProvider(Protocol):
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
    ) -> OpenAICompatibleProviderResponse: ...


class OpenAICompatibleProviderError(RuntimeError):
    """A provider failure whose message is safe to show to graph users.

    ``code`` and ``detail`` classify it the way ``UserFacingNodeError`` does, so the
    node that turns it into one keeps them.
    """

    def __init__(
        self,
        message: str,
        *,
        code: FailureCode = "step_reported",
        detail: FailureDetail | None = None,
    ) -> None:
        super().__init__(message)
        self.code: FailureCode = code
        self.detail: FailureDetail | None = detail


class OpenAICompatibleExecutionError(UserFacingNodeError):
    pass


def build_openai_compatible_node(
    context: PluginRuntimeContext,
) -> "OpenAICompatibleNode":
    from grafy_plugin_llm.openai_compatible_sdk import (
        OpenAICompatibleSdkProvider,
    )

    return OpenAICompatibleNode(
        provider=OpenAICompatibleSdkProvider(
            uow=context.uow,
            storage=context.storage,
        ),
        node_secrets=context.node_secrets,
    )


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


def _extract_model_entries(body: object) -> list[tuple[str, float, bool | None]]:
    if not isinstance(body, dict):
        return []
    raw_models = cast(dict[str, object], body).get("data")
    if not isinstance(raw_models, list):
        return []
    seen: set[str] = set()
    entries: list[tuple[str, float, bool | None]] = []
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
        entries.append((cleaned, created, _supports_image_input(item_map)))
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

    entries = _extract_model_entries(parsed)
    filtered = [entry for entry in entries if not _is_non_chat_model(entry[0])]
    candidates = filtered if filtered else entries
    if require_image_input:
        vision_candidates = [entry for entry in candidates if entry[2] is True]
        if vision_candidates:
            candidates = vision_candidates
    candidates.sort(key=lambda item: (-item[1], item[0].lower()))
    total_count = len(candidates)
    limited = candidates[:max_models]
    return FieldOptionsResult(
        status=FieldOptionsStatus.OK,
        options=tuple(FieldOption(value=model_id) for model_id, _, _ in limited),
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


@LLM.node(
    operator_id="llm.openai_compatible.chat_completion",
    version=1,
    title="Ask a model",
    factory=build_openai_compatible_node,
    required_capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
    secret_inputs=(
        NodeSecretInput(
            name="api_key",
            title="API key",
            description=(
                "Write-only bearer credential for the configured API base URL."
            ),
            provider_kind="openai_compatible",
            verifier=verify_openai_compatible_api_key,
            curatable_fields=("model",),
        ),
    ),
    http_egress=NodeHttpEgressContract(dynamic_destinations=True),
    field_options={"model": list_openai_compatible_models},
)
@final
class OpenAICompatibleNode(
    Node[
        OpenAICompatibleConfig,
        OpenAICompatibleInput,
        OpenAICompatibleOutput,
    ]
):
    """Sends the instructions to a chat model and keeps the answer."""

    def __init__(
        self,
        *,
        provider: OpenAICompatibleProvider,
        node_secrets: NodeSecretResolverPort,
    ) -> None:
        self._provider = provider
        self._node_secrets = node_secrets

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: OpenAICompatibleConfig,
        inputs: OpenAICompatibleInput,
        /,
    ) -> OpenAICompatibleOutput:
        try:
            if context.secrets.workspace_id is not None:
                resolved = await context.secrets.require_with_config("api_key")
            else:
                resolved = await self._node_secrets.resolve_secret_with_config(
                    workspace_id=context.workspace_id,
                    project_id=context.project_id,
                    graph_id=context.graph_id,
                    node_id=context.node_id,
                    name="api_key",
                    dependencies={},
                    actor_user_id=context.actor_user_id,
                )
            api_key = resolved.value
            base_url = resolve_openai_base_url(resolved.config)
        except NodeSecretMissingError as exc:
            # The key is missing, not broken: say so, so the author can add it.
            raise OpenAICompatibleExecutionError(
                "OpenAI-compatible completion could not resolve its API key for "
                f"node {context.node_id!r} and model {config.model!r}",
                code=exc.code,
                detail=exc.detail,
            ) from exc
        except Exception as exc:
            raise OpenAICompatibleExecutionError(
                "OpenAI-compatible completion could not resolve its API key for "
                f"node {context.node_id!r} and model {config.model!r}"
            ) from exc

        schema_text = None if inputs.json_schema is None else inputs.json_schema.value
        image_total = sum(len(message.image_refs) for message in inputs.messages)
        try:
            async with bind_active_node(context):
                if image_total:
                    await context.progress(
                        "Preparing images…", current=0, total=image_total
                    )
                await context.progress("Calling LLM…")
                response = await self._provider.complete(
                    inputs.messages,
                    schema_text,
                    config,
                    api_key,
                    workspace_id=context.workspace_id,
                    base_url=base_url,
                )
            await context.progress("Parsing response…")
            return OpenAICompatibleOutput(
                completion=CompletionPayload(
                    content=response.content,
                    structured_value=response.structured_value,
                    model=response.model,
                    base_url=base_url,
                    response_id=response.response_id,
                    finish_reason=response.finish_reason,
                    message_count=len(inputs.messages),
                    source_image_artifact_ids=[
                        ref.artifact_id
                        for message in inputs.messages
                        for ref in message.image_refs
                    ],
                    schema=schema_text,
                    schema_name=(
                        config.schema_name if schema_text is not None else None
                    ),
                    schema_strict=(config.strict if schema_text is not None else None),
                    usage=response.usage,
                )
            )
        except OpenAICompatibleProviderError as exc:
            raise OpenAICompatibleExecutionError(
                str(exc), code=exc.code, detail=exc.detail
            ) from exc
        except Exception as exc:
            structured_context = (
                f"structured schema {config.schema_name!r}"
                if schema_text is not None
                else "text output"
            )
            raise OpenAICompatibleExecutionError(
                "OpenAI-compatible completion failed for "
                f"{structured_context}, model {config.model!r}, base URL "
                f"{base_url!r}, and {len(inputs.messages)} messages"
            ) from exc
