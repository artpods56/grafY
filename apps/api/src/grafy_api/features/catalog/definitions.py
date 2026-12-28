"""Deployment-owned areas, discovery tasks and their pack definitions."""

from dataclasses import dataclass
from typing import Literal

from grafy_core.contracts.services import ServiceContractKey

type CatalogArea = Literal[
    "documents", "ai", "maps", "tables", "images", "quality", "graph"
]

AREAS: tuple[tuple[CatalogArea, str], ...] = (
    ("documents", "Documents"),
    ("ai", "AI"),
    ("maps", "Maps & GIS"),
    ("tables", "Tables"),
    ("images", "Images"),
    ("quality", "Quality"),
    ("graph", "Graph building"),
)
"""The fixed areas Tasks sit in, in browsing order. Only app code adds one."""


@dataclass(frozen=True, slots=True)
class TaskLink:
    """One wire of a Task's assembly: an output port into an input port."""

    source: str
    source_port: str
    target: str
    target_port: str


@dataclass(frozen=True, slots=True)
class TaskDefinition:
    """Something a user sets out to do, and the nodes and engines that do it.

    ``operators`` are ordered, the node a user usually starts from first.
    ``engines`` name Service contracts: every Provider node implementing one is
    an engine of this Task, so a new engine Plugin joins it without an edit.

    ``assembly`` is the Task shown already put together: some of its
    ``operators``, top to bottom, wired by ``links``. It is one way to do the
    Task, not every way; a Task of separate tools has none.
    """

    slug: str
    title: str
    description: str
    area: CatalogArea
    operators: tuple[str, ...] = ()
    engines: tuple[ServiceContractKey, ...] = ()
    includes_project_graphs: bool = False
    assembly: tuple[str, ...] = ()
    links: tuple[TaskLink, ...] = ()


TASKS = (
    TaskDefinition(
        "read_document",
        "Read text from a document",
        "Turn scanned pages and PDFs into text, then pull out tables.",
        "documents",
        operators=(
            "ocr.read_document",
            "table.extract_from_markdown",
            "text.transliterate_cyrillic",
        ),
        engines=(ServiceContractKey("ocr.document", 1),),
        assembly=("ocr.read_document", "table.extract_from_markdown"),
        links=(
            TaskLink(
                "ocr.read_document",
                "markdown",
                "table.extract_from_markdown",
                "markdown",
            ),
        ),
    ),
    TaskDefinition(
        "extract_structured",
        "Extract structured data",
        "Describe the fields you want and fill them from text, images, or tables.",
        "ai",
        operators=(
            "extract.structured",
            "extract.sequence",
            "table.from_structured",
            "schema.builder",
            "schema.import",
            "extract.from_table",
            "text.input",
        ),
        engines=(ServiceContractKey("extract.structured", 1),),
        assembly=("text.input", "extract.structured"),
        links=(TaskLink("text.input", "text", "extract.structured", "text"),),
    ),
    TaskDefinition(
        "import_geo_data",
        "Bring in geographic data",
        "Load features from GeoJSON, a GeoPackage or a web service, and move between features and tables.",
        "maps",
        operators=(
            "gis.wfs.import",
            "gis.geojson.parse",
            "gis.gpkg.read",
            "gis.table.to_features",
            "gis.features.to_table",
            "gis.geonames.lookup",
            "gis.sgkp.lookup",
            "gis.spatial_join",
        ),
        assembly=("gis.geojson.parse", "gis.features.to_table"),
        links=(
            TaskLink(
                "gis.geojson.parse", "features", "gis.features.to_table", "features"
            ),
        ),
    ),
    TaskDefinition(
        "mask_raster",
        "Mask a raster to an area",
        "Limit a georeferenced TIFF to the polygons of a feature collection, "
        "lazily per tile and window.",
        "maps",
        operators=("gis.raster.mask",),
    ),
    TaskDefinition(
        "compose_map",
        "Compose a map",
        "Stack vector, raster, and WMS layers into one map.",
        "maps",
        operators=(
            "gis.map.compose",
            "gis.map.vector_layer",
            "gis.map.raster_layer",
            "gis.map.raster_mosaic",
            "gis.map.wms_layer",
        ),
    ),
    TaskDefinition(
        "find_map_text",
        "Find text on map sheets",
        "Detect where the labels are on large TIFF map sheets.",
        "maps",
        operators=(
            "image.preprocess",
            "image.select_tiff_window",
            "ocr.split_tiff_windows",
            "ocr.detect_tiff_text",
            "ocr.postprocess_tiff_regions",
            "ocr.filter_tiff_jev",
        ),
        engines=(ServiceContractKey("ocr.box_detector", 1),),
        assembly=(
            "image.select_tiff_window",
            "ocr.detect_tiff_text",
            "ocr.postprocess_tiff_regions",
        ),
        links=(
            TaskLink(
                "image.select_tiff_window", "window", "ocr.detect_tiff_text", "window"
            ),
            TaskLink(
                "ocr.detect_tiff_text",
                "regions",
                "ocr.postprocess_tiff_regions",
                "regions",
            ),
        ),
    ),
    TaskDefinition(
        "read_map_labels",
        "Read map labels",
        "Read the detected labels and keep the ones that look like names.",
        "maps",
        operators=(
            "ocr.recognize_tiff_text",
            "ocr.filter_tiff_readings",
            "text.transliterate_cyrillic",
            "table.transliterate_cyrillic",
        ),
        engines=(ServiceContractKey("ocr.crop_reader", 1),),
        assembly=(
            "ocr.recognize_tiff_text",
            "ocr.filter_tiff_readings",
            "text.transliterate_cyrillic",
        ),
        links=(
            TaskLink(
                "ocr.recognize_tiff_text", "text", "ocr.filter_tiff_readings", "text"
            ),
            TaskLink(
                "ocr.filter_tiff_readings",
                "text",
                "text.transliterate_cyrillic",
                "recognized",
            ),
        ),
    ),
    TaskDefinition(
        "georeference_places",
        "Put place names on the map",
        "Gather the readings into a places table, match them, and georeference them.",
        "maps",
        operators=(
            "ocr.places_table",
            "ocr.collect_map_places",
            "table.match_places",
            "ocr.georeference_places",
        ),
    ),
    TaskDefinition(
        "work_with_tables",
        "Work with tables",
        "Read spreadsheets, join tables, and apply review decisions.",
        "tables",
        operators=(
            "table.import",
            "table.concat",
            "table.filter",
            "table.join",
            "table.aggregate",
            "table.from_structured",
            "table.apply_decisions",
            "table.merge_by_key",
            "table.expand_abbreviations",
            "table.split_records",
        ),
    ),
    TaskDefinition(
        "mark_up_images",
        "Crop and mark images",
        "Cut regions out of an image, or draw them on it.",
        "images",
        operators=(
            "image.preprocess",
            "image.select_tiff_window",
            "image.crop_regions",
            "image.draw_regions",
        ),
    ),
    TaskDefinition(
        "score_results",
        "Score results against references",
        "Measure text, tables, regions, and places against reference data.",
        "quality",
        operators=(
            "eval.text",
            "eval.table",
            "eval.tiff_regions",
            "eval.tiff_ocr",
            "eval.geo_points",
        ),
        engines=(
            ServiceContractKey("eval.text_scorer", 1),
            ServiceContractKey("eval.table_scorer", 1),
            ServiceContractKey("eval.region_scorer", 1),
            ServiceContractKey("eval.geo_point_scorer", 1),
        ),
    ),
    TaskDefinition(
        "compare_evaluations",
        "Compare evaluations",
        "Roll scores up and compare models side by side.",
        "quality",
        operators=("eval.aggregate", "eval.compare"),
    ),
    TaskDefinition(
        "run_python",
        "Run Python code",
        "Connect an environment and run a typed Python function.",
        "graph",
        operators=("python.execute",),
        engines=(ServiceContractKey("code.python_execution", 1),),
    ),
    TaskDefinition(
        "work_with_lists",
        "Work with lists",
        "Group items, count them, take a range, or list them in a table.",
        "graph",
        operators=(
            "sequence.collect",
            "sequence.count",
            "sequence.slice",
            "sequence.item_at",
            "sequence.to_table",
        ),
    ),
    TaskDefinition(
        "reuse_graphs",
        "Reuse graphs and values",
        "Call another graph as a step, and insert constants.",
        "graph",
        operators=("text.input", "value.integer"),
        includes_project_graphs=True,
    ),
)


@dataclass(frozen=True, slots=True)
class PackDefinition:
    """A Workspace's switch for a bundle of Tasks; it groups nothing itself."""

    slug: str
    title: str
    description: str
    tasks: tuple[str, ...]
    always_on: bool = False
    default_enabled: bool = False


PACKS = (
    PackDefinition(
        "essentials",
        "Essentials",
        "Import tables, work with images, and handle lists.",
        tasks=("work_with_tables", "mark_up_images", "work_with_lists"),
        always_on=True,
        default_enabled=True,
    ),
    PackDefinition(
        "document_ocr",
        "Document OCR",
        "Read scanned documents and extract tables from Markdown.",
        tasks=("read_document",),
        default_enabled=True,
    ),
    PackDefinition(
        "ai",
        "Structured Extraction",
        "Define schemas and extract structured JSON from text, images, and tables.",
        tasks=("extract_structured",),
        default_enabled=True,
    ),
    PackDefinition(
        "code",
        "Python & Code",
        "Write Python steps with typed inputs and outputs.",
        tasks=("run_python",),
        default_enabled=True,
    ),
    PackDefinition(
        "maps",
        "Maps & GIS",
        "Import geographic data and assemble map layers.",
        tasks=("import_geo_data", "mask_raster", "compose_map"),
    ),
    PackDefinition(
        "map_toponyms",
        "Historical Map Toponyms",
        "Read, match, and georeference place names on historical maps.",
        tasks=("find_map_text", "read_map_labels", "georeference_places"),
    ),
    PackDefinition(
        "subgraphs",
        "Sub-graphs & Constants",
        "Call another graph as a step, and insert constants.",
        tasks=("reuse_graphs",),
    ),
    PackDefinition(
        "evaluation",
        "Evaluation",
        "Score predictions against reference data, aggregate metrics, and compare models.",
        tasks=("score_results", "compare_evaluations"),
    ),
)
