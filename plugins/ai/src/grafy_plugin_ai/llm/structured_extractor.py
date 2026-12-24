"""OpenAI-compatible structured extractor provider (`llm.structured_extractor.provider@1`)."""

import re
from datetime import date
from typing import Annotated, ClassVar, Protocol, final, override
from uuid import UUID

from pydantic import Field, SecretStr, StrictStr, model_validator

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.contracts.extract import (
    ExtractionRequest,
    ExtractionResult,
    StructuredExtractor,
    StructuredExtractorFeature,
)
from grafy_core.domain.plugin_capabilities import PluginRuntimeCapability
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    NodeSecretMissingError,
    UserFacingNodeError,
)
from grafy_core.plugins import (
    NodeHttpEgressContract,
    NodeSecretInput,
    PluginRuntimeContext,
)
from grafy_core.ports.node_secrets import NodeSecretResolverPort
from grafy_core.contracts.services import ServiceCacheIdentity

from grafy_plugin_ai.llm.declaration import LLM
from grafy_plugin_ai.llm.openai_client import (
    DEFAULT_OPENAI_BASE_URL,
    drop_legacy_base_url,
    list_openai_compatible_models,
    resolve_openai_base_url,
    verify_openai_compatible_api_key,
)
from grafy_plugin_ai.llm.reasoning import (
    REASONING_EFFORT_LABELS,
    ReasoningEffortChoice,
)

_DEFAULT_SYSTEM_PROMPT = (
    "Extract structured data that matches the provided JSON Schema. "
    "Use only information present in the input. Return JSON only."
)


class LlmStructuredExtractorConfig(NodeConfig):
    model: StrictStr = Field(
        default="gpt-4.1-mini",
        min_length=1,
        title="Model",
        description="Model identifier.",
        json_schema_extra=field_ui(dynamic_options=True),
    )
    system_prompt: StrictStr = Field(
        default=_DEFAULT_SYSTEM_PROMPT,
        title="System instructions",
        description="Base system prompt sent with every extraction request.",
        json_schema_extra=field_ui(advanced=True, widget="textarea"),
    )
    temperature: float = Field(
        default=0.0,
        ge=0.0,
        le=2.0,
        title="Temperature",
        description="Sampling temperature passed to the provider.",
        json_schema_extra=field_ui(advanced=True, widget="slider"),
    )
    reasoning_effort: ReasoningEffortChoice = Field(
        default="default",
        title="Reasoning level",
        description="How much a reasoning model may think before extracting.",
        json_schema_extra=field_ui(
            advanced=True,
            widget="segmented",
            enum_labels=REASONING_EFFORT_LABELS,
        ),
    )
    max_completion_tokens: int = Field(
        default=4_096,
        ge=1,
        le=1_000_000,
        title="Max completion tokens",
        description="Maximum number of generated tokens.",
        json_schema_extra=field_ui(advanced=True),
    )
    strict_schema: bool = Field(
        default=True,
        title="Strict JSON Schema",
        description="Ask the provider to enforce the JSON Schema strictly.",
        json_schema_extra=field_ui(advanced=True, widget="switch"),
    )
    max_concurrency: int = Field(
        default=4,
        ge=1,
        le=32,
        title="Max concurrent requests",
        description="Maximum concurrent extraction calls for table batches.",
        json_schema_extra=field_ui(advanced=True),
    )
    max_retries: int = Field(
        default=2,
        ge=0,
        le=5,
        title="Max retries",
        description="Maximum SDK retries after transient provider failures.",
        json_schema_extra=field_ui(advanced=True),
    )
    timeout_ms: int = Field(
        default=120_000,
        ge=1_000,
        le=900_000,
        title="Time limit (ms)",
        description="Maximum provider request time in milliseconds.",
        json_schema_extra=field_ui(advanced=True),
    )

    @model_validator(mode="before")
    @classmethod
    def _ignore_legacy_base_url(cls, data: object) -> object:
        return drop_legacy_base_url(data)


class LlmStructuredExtractorProvider(Protocol):
    async def extract(
        self,
        *,
        request: ExtractionRequest,
        config: LlmStructuredExtractorConfig,
        api_key: SecretStr,
        workspace_id: UUID,
        base_url: str = DEFAULT_OPENAI_BASE_URL,
    ) -> ExtractionResult: ...


class LlmStructuredExtractorProviderError(UserFacingNodeError):
    """A provider failure whose message is safe to show to graph users."""


def _model_revision(model: str) -> str | None:
    """Only explicit snapshots can identify an answer before the request runs."""
    if len(model) > 255 or model != model.strip():
        return None
    snapshot = re.search(r"[-@:]([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{8})$", model)
    if snapshot:
        try:
            date.fromisoformat(snapshot[1])
        except ValueError:
            return None
        return model
    # A provider version (@42, :v2.1) or a full release (-v1.2.3) is
    # distinct from a family name such as gpt-4.1 or deepseek-v3.
    if re.search(r"(?:[@:]v?[0-9]+(?:\.[0-9]+)*|-v[0-9]+\.[0-9]+\.[0-9]+)$", model):
        return model
    return None


class LlmStructuredExtractor(StructuredExtractor):
    """Extracts structured JSON from text and images with one configured model."""

    features: ClassVar[frozenset[StructuredExtractorFeature]] = frozenset(
        {
            StructuredExtractorFeature.TEXT,
            StructuredExtractorFeature.IMAGE,
            StructuredExtractorFeature.MULTIMODAL,
        }
    )

    def __init__(
        self,
        *,
        config: LlmStructuredExtractorConfig,
        api_key: SecretStr,
        workspace_id: UUID,
        provider: LlmStructuredExtractorProvider,
        base_url: str = DEFAULT_OPENAI_BASE_URL,
    ) -> None:
        self._config = config
        self._api_key = api_key
        self._workspace_id = workspace_id
        self._provider = provider
        self._base_url = base_url

    def cache_identity(self) -> ServiceCacheIdentity:
        return ServiceCacheIdentity(
            deployment=f"openai_compatible:{self._base_url}",
            revision=_model_revision(self._config.model),
            options={
                "system_prompt": self._config.system_prompt,
                "temperature": self._config.temperature,
                "reasoning_effort": self._config.reasoning_effort,
                "max_completion_tokens": self._config.max_completion_tokens,
                "strict_schema": self._config.strict_schema,
            },
        )

    def max_concurrency(self) -> int:
        return self._config.max_concurrency

    async def extract(self, request: ExtractionRequest) -> ExtractionResult:
        return await self._provider.extract(
            request=request,
            config=self._config,
            api_key=self._api_key,
            workspace_id=self._workspace_id,
            base_url=self._base_url,
        )


class LlmStructuredExtractorProviderInput(NodeInput):
    pass


class LlmStructuredExtractorProviderOutput(NodeOutput):
    extractor: Annotated[
        LlmStructuredExtractor,
        Field(
            title="Structured extractor",
            description=(
                "Extracts structured JSON from text and images using an "
                "OpenAI-compatible model."
            ),
        ),
    ]


STRUCTURED_EXTRACTOR_API_KEY = NodeSecretInput(
    name="api_key",
    title="API key",
    description="Write-only bearer credential for the configured API base URL.",
    provider_kind="openai_compatible",
    verifier=verify_openai_compatible_api_key,
    curatable_fields=("model",),
)


def build_llm_structured_extractor_provider_node(
    context: PluginRuntimeContext,
) -> "LlmStructuredExtractorProviderNode":
    from grafy_plugin_ai.llm.structured_extractor_sdk import (
        LlmStructuredExtractorSdkProvider,
    )

    return LlmStructuredExtractorProviderNode(
        provider=LlmStructuredExtractorSdkProvider(),
        node_secrets=context.node_secrets,
    )


@LLM.node(
    operator_id="llm.structured_extractor.provider",
    version=1,
    title="LLM Structured Extractor",
    factory=build_llm_structured_extractor_provider_node,
    required_capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
    secret_inputs=(STRUCTURED_EXTRACTOR_API_KEY,),
    http_egress=NodeHttpEgressContract(dynamic_destinations=True),
    field_options={"model": list_openai_compatible_models},
)
@final
class LlmStructuredExtractorProviderNode(
    Node[
        LlmStructuredExtractorConfig,
        LlmStructuredExtractorProviderInput,
        LlmStructuredExtractorProviderOutput,
    ]
):
    """Supplies an OpenAI-compatible structured extractor. Connect it to an Extract node."""

    def __init__(
        self,
        *,
        provider: LlmStructuredExtractorProvider,
        node_secrets: NodeSecretResolverPort,
    ) -> None:
        self._provider = provider
        self._node_secrets = node_secrets

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: LlmStructuredExtractorConfig,
        _inputs: LlmStructuredExtractorProviderInput,
        /,
    ) -> LlmStructuredExtractorProviderOutput:
        try:
            if context.secrets.workspace_id is not None:
                resolved = await context.secrets.require_with_config(
                    STRUCTURED_EXTRACTOR_API_KEY.name
                )
            else:
                resolved = await self._node_secrets.resolve_secret_with_config(
                    workspace_id=context.workspace_id,
                    project_id=context.project_id,
                    graph_id=context.graph_id,
                    node_id=context.node_id,
                    name=STRUCTURED_EXTRACTOR_API_KEY.name,
                    dependencies={},
                    actor_user_id=context.actor_user_id,
                )
            api_key = resolved.value
            base_url = resolve_openai_base_url(resolved.config)
        except NodeSecretMissingError as exc:
            raise LlmStructuredExtractorProviderError(
                "LLM Structured Extractor could not resolve its API key for "
                f"node {context.node_id!r} and model {config.model!r}",
                code=exc.code,
                detail=exc.detail,
            ) from exc
        except Exception as exc:
            raise LlmStructuredExtractorProviderError(
                "LLM Structured Extractor could not resolve its API key for "
                f"node {context.node_id!r} and model {config.model!r}"
            ) from exc
        return LlmStructuredExtractorProviderOutput(
            extractor=LlmStructuredExtractor(
                config=config,
                api_key=api_key,
                workspace_id=context.workspace_id,
                provider=self._provider,
                base_url=base_url,
            )
        )
