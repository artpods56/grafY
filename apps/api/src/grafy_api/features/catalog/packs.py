"""Curated discovery groups and deployment-wide catalog policy."""

from dataclasses import dataclass
from typing import Literal

from grafy_core.nodes import ServiceContractKey
from grafy_core.plugins import NodeRegistration, PluginRegistry
from grafy_shared.config.catalog import CatalogOverrides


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
            "table.from_structured",
            "schema.builder",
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
        "Load features from GeoJSON or a web service, and move between features and tables.",
        "maps",
        operators=(
            "gis.wfs.import",
            "gis.geojson.parse",
            "gis.table.to_features",
            "gis.features.to_table",
            "gis.geonames.lookup",
            "gis.sgkp.lookup",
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
            "ocr.split_tiff_windows",
            "ocr.detect_tiff_text",
            "ocr.detect_tiff_text_in_windows",
            "ocr.prepare_tiff_labels",
            "ocr.postprocess_tiff_regions",
            "ocr.filter_tiff_jev",
        ),
        engines=(ServiceContractKey("ocr.box_detector", 1),),
        assembly=("ocr.detect_tiff_text", "ocr.prepare_tiff_labels"),
        links=(
            TaskLink(
                "ocr.detect_tiff_text", "regions", "ocr.prepare_tiff_labels", "regions"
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
            "table.from_structured",
            "table.apply_decisions",
        ),
    ),
    TaskDefinition(
        "mark_up_images",
        "Crop and mark images",
        "Cut regions out of an image, or draw them on it.",
        "images",
        operators=("image.preprocess", "image.crop_regions", "image.draw_regions"),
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
        "label_studio",
        "Annotate in Label Studio",
        "Send map text regions to Label Studio and bring the annotations back.",
        "quality",
        operators=("ocr.export_label_studio", "ocr.import_label_studio"),
    ),
    TaskDefinition(
        "work_with_lists",
        "Work with lists",
        "Group items into a list, count them, or take some of them.",
        "graph",
        operators=(
            "sequence.collect",
            "sequence.count",
            "sequence.slice",
            "sequence.item_at",
        ),
    ),
    TaskDefinition(
        "reuse_graphs",
        "Reuse graphs and values",
        "Give a graph inputs and outputs, call it from another, and insert constants.",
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
        "label_studio",
        "Label Studio",
        "Exchange map text annotations with Label Studio.",
        tasks=("label_studio",),
    ),
    PackDefinition(
        "subgraphs",
        "Sub-graphs & Constants",
        "Define graph inputs and outputs, call sibling graphs, and insert constants.",
        tasks=("reuse_graphs",),
    ),
    PackDefinition(
        "evaluation",
        "Evaluation",
        "Score predictions against reference data, aggregate metrics, and compare models.",
        tasks=("score_results", "compare_evaluations"),
    ),
)


def _in_task(task: TaskDefinition, node: NodeRegistration) -> bool:
    if node.key[0] in task.operators:
        return True
    if node.role != "provider":
        return False
    return any(
        key in task.engines
        for output in node.node_class.output_contract.ports.values()
        for key in output.service_contracts
    )


@dataclass(frozen=True, slots=True)
class CatalogTask:
    definition: TaskDefinition
    pack_slugs: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class CatalogPack:
    definition: PackDefinition
    operator_count: int
    provider_count: int
    includes_project_graphs: bool


def _check_assembly(task: TaskDefinition, nodes: dict[str, NodeRegistration]) -> None:
    """Refuse an assembly that names a node or a port the Task cannot wire."""
    strangers = set(task.assembly) - set(task.operators)
    if strangers:
        raise ValueError(
            f"Task {task.slug!r} assembles nodes it does not list: {sorted(strangers)}"
        )
    for link in task.links:
        if link.source not in task.assembly or link.target not in task.assembly:
            raise ValueError(f"Task {task.slug!r} links a node outside its assembly")
        outputs = nodes[link.source].node_class.output_contract.ports
        inputs = nodes[link.target].node_class.input_contract.ports
        if link.source_port not in outputs or link.target_port not in inputs:
            raise ValueError(
                f"Task {task.slug!r} links an unknown port: "
                f"{link.source}.{link.source_port} -> {link.target}.{link.target_port}"
            )


class CatalogPolicy:
    """Resolve discovery metadata without changing the execution registry."""

    def __init__(
        self,
        registry: PluginRegistry,
        overrides: CatalogOverrides,
        definitions: tuple[PackDefinition, ...] = PACKS,
        tasks: tuple[TaskDefinition, ...] = TASKS,
    ) -> None:
        operator_ids = {node.key[0] for node in registry.nodes}
        nodes_by_id = {node.key[0]: node for node in registry.nodes}
        contract_keys = {contract.key for contract in registry.service_contracts}
        task_slugs = {task.slug for task in tasks}
        if len(task_slugs) != len(tasks):
            raise ValueError("Duplicate catalog task slug")
        for task in tasks:
            unknown_ids = set(task.operators) - operator_ids
            if unknown_ids:
                raise ValueError(
                    f"Task {task.slug!r} has unknown operators: {sorted(unknown_ids)}"
                )
            for key in task.engines:
                if key not in contract_keys:
                    raise ValueError(
                        f"Task {task.slug!r} has an unknown service contract: {key}"
                    )
            _check_assembly(task, nodes_by_id)
        slugs = {pack.slug for pack in definitions}
        if len(slugs) != len(definitions):
            raise ValueError("Duplicate catalog pack slug")
        for pack in definitions:
            unknown_tasks = set(pack.tasks) - task_slugs
            if unknown_tasks:
                raise ValueError(
                    f"Pack {pack.slug!r} has unknown tasks: {sorted(unknown_tasks)}"
                )
        packs_of_task = {
            task.slug: tuple(
                pack.slug for pack in definitions if task.slug in pack.tasks
            )
            for task in tasks
        }
        for task in tasks:
            if not packs_of_task[task.slug]:
                raise ValueError(f"Task {task.slug!r} is in no catalog pack")

        self._task_slugs = {
            node.key: tuple(task.slug for task in tasks if _in_task(task, node))
            for node in registry.nodes
        }
        for node in registry.nodes:
            if node.listed and not self._task_slugs[node.key]:
                raise ValueError(f"Listed operator {node.key} has no catalog task")
        self._pack_slugs = {
            node.key: tuple(
                pack.slug
                for pack in definitions
                if set(pack.tasks) & set(self._task_slugs[node.key])
            )
            for node in registry.nodes
        }
        self._project_graph_tasks = frozenset(
            task.slug for task in tasks if task.includes_project_graphs
        )

        defaults = overrides.defaults.workspace_packs
        unknown_packs = (set(overrides.packs) | set(defaults or ())) - slugs
        if unknown_packs:
            raise ValueError(
                f"GRAFY_CATALOG_CONFIG has unknown packs: {sorted(unknown_packs)}"
            )
        unknown_operators = set(overrides.operators) - operator_ids
        if unknown_operators:
            raise ValueError(
                f"GRAFY_CATALOG_CONFIG has unknown operators: {sorted(unknown_operators)}"
            )

        self.always_on_slugs = frozenset(
            pack.slug for pack in definitions if pack.always_on
        )
        self._disabled_packs = frozenset(
            slug for slug, enabled in overrides.packs.items() if not enabled
        )
        disabled_always_on = self.always_on_slugs & self._disabled_packs
        if disabled_always_on:
            raise ValueError(
                f"GRAFY_CATALOG_CONFIG cannot disable always-on packs: {sorted(disabled_always_on)}"
            )
        self._disabled_operators = frozenset(
            operator_id
            for operator_id, enabled in overrides.operators.items()
            if not enabled
        )
        self.default_workspace_pack_slugs = tuple(
            pack.slug
            for pack in definitions
            if self.is_pack_enabled(pack.slug)
            and (
                pack.always_on
                or (pack.default_enabled if defaults is None else pack.slug in defaults)
            )
        )
        self.packs = tuple(
            self._describe(pack, registry)
            for pack in definitions
            if self.is_pack_enabled(pack.slug)
        )
        enabled_packs = {pack.definition.slug for pack in self.packs}
        self.tasks = tuple(
            CatalogTask(
                definition=task,
                pack_slugs=tuple(
                    slug for slug in packs_of_task[task.slug] if slug in enabled_packs
                ),
            )
            for task in tasks
            if set(packs_of_task[task.slug]) & enabled_packs
        )

    def _describe(self, pack: PackDefinition, registry: PluginRegistry) -> CatalogPack:
        members = {
            (node.key[0], node.role)
            for node in registry.nodes
            if node.listed
            and self.is_operator_enabled(node.key[0])
            and pack.slug in self.pack_slugs_for(node)
        }
        return CatalogPack(
            definition=pack,
            operator_count=sum(role == "operator" for _, role in members),
            provider_count=sum(role == "provider" for _, role in members),
            includes_project_graphs=bool(self._project_graph_tasks & set(pack.tasks)),
        )

    def pack_slugs_for(self, registration: NodeRegistration) -> tuple[str, ...]:
        return self._pack_slugs[registration.key]

    def task_slugs_for(self, registration: NodeRegistration) -> tuple[str, ...]:
        return self._task_slugs[registration.key]

    def is_task_visible(self, task: CatalogTask, subscribed: frozenset[str]) -> bool:
        return any(slug in subscribed for slug in task.pack_slugs)

    def is_pack_enabled(self, slug: str) -> bool:
        return slug not in self._disabled_packs

    def is_operator_enabled(self, operator_id: str) -> bool:
        return operator_id not in self._disabled_operators

    def is_visible(
        self, registration: NodeRegistration, subscribed: frozenset[str]
    ) -> bool:
        return (
            registration.listed
            and self.is_operator_enabled(registration.key[0])
            and any(
                slug in subscribed and self.is_pack_enabled(slug)
                for slug in self.pack_slugs_for(registration)
            )
        )
