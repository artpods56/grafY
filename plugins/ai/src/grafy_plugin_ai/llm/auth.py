"""The credential the LLM operators share. Registers no operator."""

from grafy_core.plugins import NodeSecretInput

from grafy_plugin_ai.llm.openai_client import verify_openai_compatible_api_key

#: The credential every LLM node reads with `context.secrets.require_with_config(OCR_API_KEY.name)`.
OCR_API_KEY = NodeSecretInput(
    name="api_key",
    title="API key",
    description="Write-only bearer credential for the configured API base URL.",
    provider_kind="openai_compatible",
    verifier=verify_openai_compatible_api_key,
)
