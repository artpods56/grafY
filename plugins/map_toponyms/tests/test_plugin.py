from grafy_api.bootstrap.families import build_application_registry
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.contracts.eval import RegionDetectionScorer, TextScorer
from grafy_core.contracts.ocr import CropTextReader, TextBoxDetector
from grafy_plugin_map_toponyms import MAP_TOPONYMS


def test_catalog_keeps_the_map_operators_and_artifact_types() -> None:
    registry = build_application_registry()
    assert MAP_TOPONYMS.slug == "external.map_toponyms"
    assert {
        contract.protocol for contract in MAP_TOPONYMS.service_contract_dependencies
    } == {TextBoxDetector, CropTextReader, RegionDetectionScorer, TextScorer}
    assert {node.key for node in MAP_TOPONYMS.nodes} == {
        ("ocr.split_tiff_windows", 1),
        ("ocr.split_tiff_windows", 2),
        ("ocr.detect_tiff_text", 2),
        ("ocr.detect_tiff_text_in_windows", 1),
        ("eval.tiff_regions", 1),
        ("eval.tiff_ocr", 1),
        ("eval.scorer.obb_iou", 1),
        ("eval.scorer.cyrillic_place", 1),
        ("ocr.detect_tiff_text", 1),
        ("ocr.recognize_tiff_text", 1),
        ("ocr.prepare_tiff_labels", 1),
        ("ocr.postprocess_tiff_regions", 1),
        ("ocr.filter_tiff_readings", 1),
        ("ocr.places_table", 1),
        ("ocr.collect_map_places", 1),
        ("ocr.georeference_places", 1),
        ("ocr.filter_tiff_jev", 1),
        ("ocr.export_label_studio", 1),
        ("ocr.import_label_studio", 1),
        ("table.match_places", 1),
        ("table.transliterate_cyrillic", 1),
        ("text.transliterate_cyrillic", 1),
    }
    for node in MAP_TOPONYMS.nodes:
        registration = registry.node_registration(*node.key)
        assert registration.plugin_slug == MAP_TOPONYMS.slug
        assert registration.node_class.__dict__.get("__doc__")
        if node.key[0].startswith("eval.scorer."):
            assert not registration.node_class.input_contract.ports
            assert set(registration.node_class.output_contract.ports) == {"scorer"}
    for key in (
        "ocr.tiff_text_regions",
        "ocr.tiff_recognized_text",
    ):
        assert (
            registry.artifact_type_owner(ArtifactTypeKey(key, 1)) == MAP_TOPONYMS.slug
        )

    transliteration = registry.node_registration("table.transliterate_cyrillic", 1)
    assert set(transliteration.node_class.input_contract.ports) == {"table"}
    assert set(transliteration.node_class.output_contract.ports) == {"table"}

    text = registry.node_registration("text.transliterate_cyrillic", 1)
    assert set(text.node_class.input_contract.ports) == {"text", "recognized"}
    assert set(text.node_class.output_contract.ports) == {"text", "recognized"}
    assert text.node_class.input_contract.ports["text"].exclusive_group == "source"
    assert (
        text.node_class.input_contract.ports["recognized"].exclusive_group == "source"
    )
    assert text.node_class.output_contract.ports["text"].required
    assert text.node_class.output_contract.ports["text"].requires_input is None
    assert (
        text.node_class.output_contract.ports["recognized"].requires_input
        == "recognized"
    )


def test_legacy_window_nodes_remain_runnable_but_are_not_offered() -> None:
    registry = build_application_registry()

    hidden = {node.key for node in MAP_TOPONYMS.nodes if not node.listed}

    assert hidden == {
        ("ocr.split_tiff_windows", 1),
        ("ocr.detect_tiff_text", 1),
        ("ocr.detect_tiff_text_in_windows", 1),
    }
    for key in hidden:
        assert registry.node_registration(*key).factory is not None
