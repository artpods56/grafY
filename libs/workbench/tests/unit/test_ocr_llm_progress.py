"""Document, extraction and stacking nodes report progress on the active card."""

from typing import ClassVar

from grafy_core.contracts.artifacts import MarkdownValue
from grafy_core.contracts.ocr import DocumentOcr, DocumentOcrFeature, DocumentOcrResult
from grafy_core.artifacts.documents import PdfFile
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.nodes import active_node_context, emit_node_progress
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_testkit.fakes.progress import Reporter, context_for, messages_of
from grafy_workbench.ocr.nodes import OcrConfig, OcrInput, OcrNode
from grafy_workbench.table.concat import (
    ConcatTablesConfig,
    ConcatTablesInput,
    ConcatTablesNode,
)
from grafy_workbench.table.markdown_tables import (
    ExtractMarkdownTablesConfig,
    ExtractMarkdownTablesInput,
    ExtractMarkdownTablesNode,
)


def text_table(name: str) -> Table:
    return Table(
        columns=[TableColumn(id="name", title="Name", value_type=TableValueType.TEXT)],
        rows=[{"name": name}],
    )


class TalkingReader(DocumentOcr):
    features: ClassVar[frozenset[DocumentOcrFeature]] = frozenset()

    def __init__(self) -> None:
        self.seen: NodeExecutionContext | None = None

    async def read(self, document: object) -> DocumentOcrResult:
        del document
        self.seen = active_node_context()
        await emit_node_progress(self.seen, "Calling engine…")
        return DocumentOcrResult(markdown=MarkdownValue(markdown="read"))


async def test_document_ocr_reports_on_the_card_that_is_reading() -> None:
    reporter = Reporter()
    context = context_for(reporter)
    reader = TalkingReader()
    document = PdfFile.from_content(
        b"%PDF-1.4", content_type="application/pdf", filename="page.pdf"
    )

    output = await OcrNode().run(
        context,
        OcrConfig(),
        OcrInput(document=document, engine=reader),
    )

    assert output.markdown.markdown == "read"
    assert reader.seen is context
    assert active_node_context() is None
    assert messages_of(reporter) == ["Reading document…", "Calling engine…"]


async def test_extract_and_stack_count_each_table() -> None:
    reporter = Reporter()
    markdown = (
        "<table><tr><td>a</td><td>b</td></tr></table>\n"
        "<table><tr><td>c</td><td>d</td></tr></table>"
    )
    await ExtractMarkdownTablesNode().run(
        context_for(reporter),
        ExtractMarkdownTablesConfig(),
        ExtractMarkdownTablesInput(markdown=MarkdownValue(markdown=markdown)),
    )
    assert messages_of(reporter) == [
        "Extracting tables…",
        "Extracting table 1 of 2",
        "Extracting table 2 of 2",
    ]
    assert reporter.events[1][1:] == (1, 2)
    assert reporter.events[2][1:] == (2, 2)

    stacking = Reporter()
    await ConcatTablesNode().run(
        context_for(stacking),
        ConcatTablesConfig(),
        ConcatTablesInput(tables=[text_table("a"), text_table("b")]),
    )
    assert messages_of(stacking) == [
        "Stacking tables…",
        "Stacking table 1 of 2",
        "Stacking table 2 of 2",
    ]
    assert stacking.events[0][1:] == (0, 2)
    assert stacking.events[2][1:] == (2, 2)
