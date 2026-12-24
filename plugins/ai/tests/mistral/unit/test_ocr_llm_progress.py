"""Mistral OCR assembly reports each page processed."""

from mistralai.client.models.ocrresponse import OCRResponse

from grafy_core.nodes import bind_active_node
from grafy_plugin_ai.mistral.ocr import MistralOcrConfig, assemble_ocr_output
from grafy_testkit.fakes.progress import Reporter, context_for, messages_of


def ocr_page(index: int, markdown: str) -> dict[str, object]:
    return {
        "index": index,
        "markdown": markdown,
        "images": [],
        "dimensions": {"dpi": 200, "height": 100, "width": 80},
    }


def ocr_response(*pages: dict[str, object]) -> OCRResponse:
    return OCRResponse.model_validate(
        {
            "model": "mistral-ocr-latest",
            "usage_info": {"pages_processed": len(pages), "doc_size_bytes": 1200},
            "pages": list(pages),
        }
    )


async def test_mistral_assembly_counts_pages() -> None:
    reporter = Reporter()
    response = ocr_response(ocr_page(0, "one"), ocr_page(1, "two"))
    async with bind_active_node(context_for(reporter)):
        assembled = await assemble_ocr_output(response, MistralOcrConfig())

    quiet = await assemble_ocr_output(response, MistralOcrConfig())

    assert assembled.markdown.markdown == "one\n\ntwo"
    assert quiet.markdown.markdown == assembled.markdown.markdown
    assert messages_of(reporter) == [
        "Parsing OCR layout…",
        "Processing page 1 of 2",
        "Processing page 2 of 2",
    ]
    assert reporter.events[1][1:] == (1, 2)
    assert reporter.events[2][1:] == (2, 2)
