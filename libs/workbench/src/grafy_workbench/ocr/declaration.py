from grafy_core.contracts.artifacts import IMAGE_REGIONS, MARKDOWN, RASTER_IMAGE
from grafy_core.contracts.ocr import CropTextReader, DocumentOcr, TextBoxDetector
from grafy_core.contracts.files import PDF_FILE
from grafy_core.plugins import Plugin
from grafy_core.contracts.table import TABLE_DATA

OCR = Plugin(slug="ocr", title="OCR")
OCR.register_service_contract(DocumentOcr)
OCR.register_service_contract(TextBoxDetector)
OCR.register_service_contract(CropTextReader)
OCR.register_artifact_type_dependency(MARKDOWN)
OCR.register_artifact_type_dependency(TABLE_DATA)
OCR.register_artifact_type_dependency(IMAGE_REGIONS)
OCR.register_artifact_type_dependency(RASTER_IMAGE)
OCR.register_artifact_type_dependency(PDF_FILE)
