from grafy_api.bootstrap.families import (
    APPLICATION_FAMILIES,
    build_application_registry,
)
from grafy_core.contracts.artifacts import (
    HTML_PAGE,
    IMAGE_REGIONS,
    INTEGER_VALUE,
    RASTER_IMAGE,
    TEXT_VALUE,
)
from grafy_core.contracts.code_execution import PythonExecution
from grafy_core.contracts.eval import (
    GeoPointScorer,
    RegionDetectionScorer,
    TableScorer,
    TextScorer,
)
from grafy_core.contracts.extract import StructuredExtractor
from grafy_core.contracts.ocr import CropTextReader, DocumentOcr, TextBoxDetector
from grafy_core.contracts.metrics import EVAL_COMPARISON, EVAL_ITEM_RESULT, EVAL_SUMMARY
from grafy_core.raster.transforms import VIRTUAL_RASTER
from grafy_core.contracts.schema import JSON_DATA, JSON_SCHEMA
from grafy_core.contracts.table import TABLE_DATA
from grafy_workbench.catalog import build_builtin_registry

EXPECTED_BUILTIN_OPERATORS = {
    ("code.docker", 1),
    ("python.execute", 1),
    ("image.select_tiff_window", 1),
    ("image.draw_regions", 1),
    ("image.crop_regions", 1),
    ("image.preprocess", 1),
    ("sequence.collect", 1),
    ("sequence.count", 1),
    ("sequence.slice", 1),
    ("sequence.item_at", 1),
    ("sequence.to_table", 1),
    ("sequence.apply_corrections", 1),
    ("value.integer", 1),
    ("value.apply_correction", 1),
    ("text.input", 1),
    ("schema.builder", 1),
    ("schema.import", 1),
    ("table.import", 1),
    ("table.apply_decisions", 1),
    ("table.merge_by_key", 1),
    ("table.expand_abbreviations", 1),
    ("table.split_records", 1),
    ("table.concat", 1),
    ("table.filter", 1),
    ("table.join", 1),
    ("table.aggregate", 1),
    ("table.from_structured", 1),
    ("table.extract_from_markdown", 1),
    ("ocr.read_document", 1),
    ("extract.structured", 1),
    ("extract.sequence", 1),
    ("extract.from_table", 1),
    ("eval.text", 1),
    ("eval.table", 1),
    ("eval.aggregate", 1),
    ("eval.compare", 1),
    ("eval.scorer.text_exact", 1),
    ("eval.scorer.text_cer", 1),
    ("eval.scorer.text_fuzzy", 1),
    ("eval.scorer.table_classification", 1),
}


def test_builtin_catalog_keeps_artifact_support_without_retired_operators() -> None:
    registry = build_builtin_registry()

    assert {node.key for node in registry.nodes} == EXPECTED_BUILTIN_OPERATORS
    assert {artifact.key for artifact in registry.artifact_types} >= {
        TEXT_VALUE.key,
        HTML_PAGE.key,
        INTEGER_VALUE.key,
        RASTER_IMAGE.key,
        VIRTUAL_RASTER.key,
        TABLE_DATA.key,
        JSON_DATA.key,
    }
    assert registry.artifact_type_owner(JSON_DATA.key) == "schema"
    # The Sequence family consumes contracts owned by Value and Table.
    assert "sequence" in {plugin.slug for plugin in registry.plugins}
    assert registry.artifact_type_owner(INTEGER_VALUE.key) != "sequence"
    assert registry.artifact_type_owner(TABLE_DATA.key) == "table"
    installed_operators = {node.key[0] for node in registry.nodes}
    assert "sequence.collect" in installed_operators
    assert not installed_operators & {
        "text.split",
        "table.text.normalize",
        "file.interpret",
        "image.decode",
    }


def test_file_operators_belong_to_the_families_that_own_their_types() -> None:
    registry = build_builtin_registry()

    for operator_id in ("image.draw_regions", "image.crop_regions", "image.preprocess"):
        assert registry.node_registration(operator_id, 1).plugin_slug == "image"
    assert registry.node_registration("table.import", 1).plugin_slug == "table"
    for artifact_type in (RASTER_IMAGE, VIRTUAL_RASTER, IMAGE_REGIONS):
        assert registry.artifact_type_owner(artifact_type.key) == "image"
    assert registry.artifact_type_owner(TABLE_DATA.key) == "table"


def test_application_catalog_has_unique_nodes_with_explicit_descriptions() -> None:
    registry = build_application_registry()

    keys = [node.key for node in registry.nodes]

    assert keys
    assert len(set(keys)) == len(keys)
    for node in registry.nodes:
        assert node.description.strip(), node.key
        assert "ABC" not in node.description, node.key


def test_every_schema_port_is_called_answer_format() -> None:
    titles: dict[tuple[str, str], str | None] = {}
    for node in build_application_registry().nodes:
        for name, port in node.node_class.input_contract.ports.items():
            if port.accepts == JSON_SCHEMA.key:
                titles[node.key[0], name] = port.title
        for name, port in node.node_class.output_contract.ports.items():
            if port.produces == JSON_SCHEMA.key:
                titles[node.key[0], name] = port.title

    assert ("extract.structured", "json_schema") in titles
    assert set(titles.values()) == {"Answer format"}, titles


def test_builtin_code_family_owns_python_execution() -> None:
    owners = [
        plugin.slug
        for plugin in APPLICATION_FAMILIES
        for contract in plugin.service_contracts
        if contract.protocol is PythonExecution
    ]

    assert owners == ["code"]


def test_builtin_ocr_family_owns_the_shared_service_contracts() -> None:
    owners = {
        contract.protocol: plugin.slug
        for plugin in APPLICATION_FAMILIES
        for contract in plugin.service_contracts
        if contract.protocol in {DocumentOcr, TextBoxDetector, CropTextReader}
    }
    assert owners == {
        DocumentOcr: "ocr",
        TextBoxDetector: "ocr",
        CropTextReader: "ocr",
    }


def test_builtin_extract_family_owns_the_structured_extractor() -> None:
    owners = {
        contract.protocol: plugin.slug
        for plugin in APPLICATION_FAMILIES
        for contract in plugin.service_contracts
        if contract.protocol is StructuredExtractor
    }
    assert owners == {StructuredExtractor: "extract"}

    registry = build_builtin_registry()
    for registration in registry.nodes:
        if registration.plugin_slug != "extract":
            continue
        doc = registration.node_class.__dict__["__doc__"]
        assert isinstance(doc, str) and doc.strip(), registration.key


def test_builtin_eval_family_owns_the_shared_service_contracts() -> None:
    contracts = {TextScorer, TableScorer, RegionDetectionScorer, GeoPointScorer}
    owners = {
        (contract.protocol, plugin.slug)
        for plugin in APPLICATION_FAMILIES
        for contract in plugin.service_contracts
        if contract.protocol in contracts
    }
    assert owners == {(contract, "eval") for contract in contracts}

    registry = build_builtin_registry()
    for spec in (EVAL_ITEM_RESULT, EVAL_SUMMARY, EVAL_COMPARISON):
        assert registry.artifact_type_owner(spec.key) == "eval"

    for registration in registry.nodes:
        if registration.plugin_slug != "eval":
            continue
        doc = registration.node_class.__dict__["__doc__"]
        assert isinstance(doc, str) and doc.strip(), registration.key
