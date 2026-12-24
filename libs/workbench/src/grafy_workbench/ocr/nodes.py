from typing import Annotated, final, override

from grafy_core.contracts.artifacts import IMAGE_REGIONS, ImageRegionSet, MarkdownValue
from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.contracts.ocr import DocumentOcr, DocumentOcrFeature
from grafy_core.artifacts.declared_values import note_declaration
from grafy_core.artifacts.documents import PdfFile, RasterImage
from grafy_core.nodes import (
    Node,
    NodeExecutionContext,
    RequiresServiceFeature,
    bind_active_node,
)
from grafy_core.contracts.table import Table
from pydantic import Field

import grafy_workbench.table.declaration as _table_declaration
import grafy_workbench.text.nodes as _text_nodes
from grafy_workbench.ocr.declaration import OCR

_ = (_table_declaration.__name__, _text_nodes.__name__)
# Image regions are owned by the image plugin; note the type so this output
# derives without importing that plugin from a builtin family.
note_declaration(ImageRegionSet, IMAGE_REGIONS.key)


class OcrConfig(NodeConfig):
    pass


class OcrInput(NodeInput):
    document: Annotated[
        RasterImage | PdfFile,
        Field(
            title="Scan or PDF",
            description="One scanned page or a PDF to read.",
        ),
    ]
    engine: Annotated[
        DocumentOcr,
        Field(
            title="OCR engine",
            description="A Document OCR engine that reads the page or PDF.",
        ),
    ]


class OcrOutput(NodeOutput):
    markdown: Annotated[
        MarkdownValue,
        Field(
            title="Transcription",
            description="The reading, with pages kept in order.",
        ),
    ]
    blocks: Annotated[
        Table | None,
        RequiresServiceFeature("engine", DocumentOcrFeature.BLOCKS),
        Field(
            default=None,
            title="Text blocks",
            description=(
                "One row per piece the reader found: page, kind of region, "
                "text, and box."
            ),
        ),
    ] = None
    regions: Annotated[
        ImageRegionSet | None,
        RequiresServiceFeature("engine", DocumentOcrFeature.REGIONS),
        Field(
            default=None,
            title="Boxes on the page",
            description="Where each region sits on the page, in pixels.",
        ),
    ] = None


@OCR.node(
    operator_id="ocr.read_document",
    version=1,
    title="Document OCR",
)
@final
class OcrNode(Node[OcrConfig, OcrInput, OcrOutput]):
    """Reads a scan or PDF through a connected OCR provider."""

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        _config: OcrConfig,
        inputs: OcrInput,
        /,
    ) -> OcrOutput:
        # The engine was built by another node. Bind this run so its API calls
        # report here, on the card that stays working while the read happens.
        async with bind_active_node(context):
            await context.progress("Reading document…")
            result = await inputs.engine.read(inputs.document)
        return OcrOutput(
            markdown=result.markdown,
            blocks=result.blocks,
            regions=result.regions,
        )
