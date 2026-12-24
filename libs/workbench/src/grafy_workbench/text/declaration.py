from grafy_core.contracts.artifacts import (
    HTML_PAGE,
    MARKDOWN,
    TEXT_VALUE,
    HtmlPage,
    MarkdownValue,
    TextValuePayload,
)
from grafy_core.plugins import Plugin
from grafy_core.runtime.artifact_values import inline_model_artifact, scalar_artifact


TEXT = Plugin(
    slug="text",
    title="Text",
)
TEXT.register(scalar_artifact(TEXT_VALUE, str, TextValuePayload))
TEXT.register(inline_model_artifact(MARKDOWN, MarkdownValue))
TEXT.register(inline_model_artifact(HTML_PAGE, HtmlPage))
