from typing import Annotated, ClassVar, Protocol, final, override
from uuid import UUID

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.nodes.config_ui import field_ui
from grafy_core.contracts.ocr import DocumentOcr, DocumentOcrFeature, DocumentOcrResult
from grafy_core.artifacts.documents import PdfFile, RasterImage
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
from pydantic import Field, SecretStr, StrictStr, model_validator

from grafy_plugin_ai.llm.declaration import LLM
from grafy_plugin_ai.llm.openai_client import (
    DEFAULT_OPENAI_BASE_URL,
    drop_legacy_base_url,
    list_openai_compatible_vision_models,
    resolve_openai_base_url,
    verify_openai_compatible_api_key,
)
from grafy_plugin_ai.llm.reasoning import (
    REASONING_EFFORT_LABELS,
    ReasoningEffortChoice,
)

_DEFAULT_SYSTEM_PROMPT = (
    "Transcribe the document accurately into clean Markdown. "
    "Preserve headings, lists, tables, and reading order. "
    "Do not add commentary."
)


class VisionLlmOcrConfig(NodeConfig):
    model: StrictStr = Field(
        default="gpt-4.1-mini",
        min_length=1,
        title="Model",
        description="Vision model identifier.",
        json_schema_extra=field_ui(dynamic_options=True),
    )
    system_prompt: StrictStr = Field(
        default=_DEFAULT_SYSTEM_PROMPT,
        title="System instructions",
        description="Instructions that tell the model how to transcribe the page.",
        json_schema_extra=field_ui(widget="textarea"),
    )
    user_prompt: StrictStr = Field(
        default="Transcribe this document page into clean Markdown.",
        title="User instructions",
        description="Instructions sent with the page image.",
        json_schema_extra=field_ui(widget="textarea"),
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
        description=(
            "How much a reasoning model may think before transcribing. Default "
            "sends no level and leaves the model's own setting alone. More "
            "thinking costs time and tokens, and a model that cannot reason "
            "rejects the levels."
        ),
        json_schema_extra=field_ui(
            advanced=True, widget="segmented", enum_labels=REASONING_EFFORT_LABELS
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
    timeout_ms: int = Field(
        default=120_000,
        ge=1_000,
        le=900_000,
        title="Time limit (ms)",
        description="Maximum provider request time in milliseconds.",
        json_schema_extra=field_ui(advanced=True),
    )
    max_retries: int = Field(
        default=0,
        ge=0,
        le=5,
        title="Max retries",
        description=(
            "Maximum SDK retries after a failed provider request. Keep at zero "
            "when a duplicate OCR call is unacceptable."
        ),
        json_schema_extra=field_ui(advanced=True),
    )

    @model_validator(mode="before")
    @classmethod
    def _ignore_legacy_base_url(cls, data: object) -> object:
        return drop_legacy_base_url(data)


class VisionLlmOcrProvider(Protocol):
    async def process(
        self,
        *,
        document: RasterImage | PdfFile,
        config: VisionLlmOcrConfig,
        api_key: SecretStr,
        workspace_id: UUID,
        base_url: str = DEFAULT_OPENAI_BASE_URL,
    ) -> DocumentOcrResult: ...


class VisionLlmOcrProviderError(UserFacingNodeError):
    """A provider failure whose message is safe to show to graph users."""


class VisionLlmOcrReader(DocumentOcr):
    features: ClassVar[frozenset[DocumentOcrFeature]] = frozenset()

    def __init__(
        self,
        *,
        config: VisionLlmOcrConfig,
        api_key: SecretStr,
        workspace_id: UUID,
        provider: VisionLlmOcrProvider,
        base_url: str = DEFAULT_OPENAI_BASE_URL,
    ) -> None:
        self._config = config
        self._api_key = api_key
        self._workspace_id = workspace_id
        self._provider = provider
        self._base_url = base_url

    async def read(self, document: RasterImage | PdfFile) -> DocumentOcrResult:
        return await self._provider.process(
            document=document,
            config=self._config,
            api_key=self._api_key,
            workspace_id=self._workspace_id,
            base_url=self._base_url,
        )


class VisionLlmOcrProviderInput(NodeInput):
    pass


class VisionLlmOcrProviderOutput(NodeOutput):
    engine: Annotated[
        VisionLlmOcrReader,
        Field(
            title="Document OCR engine",
            description=(
                "Reads a scanned image into Markdown with a vision language model."
            ),
        ),
    ]


#: The credential this node reads with `context.secrets.require_with_config(OCR_API_KEY.name)`.
OCR_API_KEY = NodeSecretInput(
    name="api_key",
    title="API key",
    description="Write-only bearer credential for the configured API base URL.",
    provider_kind="openai_compatible",
    verifier=verify_openai_compatible_api_key,
)


def build_vision_llm_ocr_provider_node(
    context: PluginRuntimeContext,
) -> "VisionLlmOcrProviderNode":
    from grafy_plugin_ai.llm.ocr_sdk import VisionLlmOcrSdkProvider

    return VisionLlmOcrProviderNode(
        provider=VisionLlmOcrSdkProvider(),
        node_secrets=context.node_secrets,
    )


@LLM.node(
    operator_id="llm.ocr.provider",
    version=1,
    title="Vision LLM OCR",
    factory=build_vision_llm_ocr_provider_node,
    required_capabilities=(
        PluginRuntimeCapability.NETWORK_EGRESS,
        PluginRuntimeCapability.NODE_SECRETS,
    ),
    secret_inputs=(OCR_API_KEY,),
    http_egress=NodeHttpEgressContract(dynamic_destinations=True),
    field_options={"model": list_openai_compatible_vision_models},
)
@final
class VisionLlmOcrProviderNode(
    Node[VisionLlmOcrConfig, VisionLlmOcrProviderInput, VisionLlmOcrProviderOutput]
):
    """Supplies a vision-model OCR reader. Connect it to a Document OCR node."""

    def __init__(
        self,
        *,
        provider: VisionLlmOcrProvider,
        node_secrets: NodeSecretResolverPort,
    ) -> None:
        self._provider = provider
        self._node_secrets = node_secrets

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: VisionLlmOcrConfig,
        _inputs: VisionLlmOcrProviderInput,
        /,
    ) -> VisionLlmOcrProviderOutput:
        try:
            if context.secrets.workspace_id is not None:
                resolved = await context.secrets.require_with_config(OCR_API_KEY.name)
            else:
                resolved = await self._node_secrets.resolve_secret_with_config(
                    workspace_id=context.workspace_id,
                    project_id=context.project_id,
                    graph_id=context.graph_id,
                    node_id=context.node_id,
                    name=OCR_API_KEY.name,
                    dependencies={},
                    actor_user_id=context.actor_user_id,
                )
            api_key = resolved.value
            base_url = resolve_openai_base_url(resolved.config)
        except NodeSecretMissingError as exc:
            # The key is missing, not broken: say so, so the author can add it.
            raise VisionLlmOcrProviderError(
                "Vision LLM OCR could not resolve its API key for "
                f"node {context.node_id!r} and model {config.model!r}",
                code=exc.code,
                detail=exc.detail,
            ) from exc
        except Exception as exc:
            raise VisionLlmOcrProviderError(
                "Vision LLM OCR could not resolve its API key for "
                f"node {context.node_id!r} and model {config.model!r}"
            ) from exc
        return VisionLlmOcrProviderOutput(
            engine=VisionLlmOcrReader(
                config=config,
                api_key=api_key,
                workspace_id=context.workspace_id,
                provider=self._provider,
                base_url=base_url,
            )
        )
