import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_core.nodes.config_ui import validate_config_ui_schema
from grafy_core.contracts.schema import JSON_SCHEMA
from grafy_core.contracts.table import TABLE_DATA
from grafy_plugin_gis.eval_nodes import EvalGeoPointsConfig
from grafy_plugin_gis.nodes import TableToGeoFeaturesConfig, VectorLayerConfig
from grafy_plugin_ai.llm.structured_extractor import LlmStructuredExtractorConfig
from grafy_workbench.extract.nodes import ExtractFromTableConfig
from grafy_workbench.extract.sequence_config import ExtractSequenceConfig
from grafy_workbench.image.select_tiff_window import SelectTiffWindowConfig
from grafy_workbench.table.import_file import TableImportConfig
from grafy_plugin_map_toponyms.label_studio import ExportLabelStudioConfig
from grafy_plugin_map_toponyms.text_regions import DetectTextConfig, TiffTextRegions
from grafy_plugin_map_toponyms.transliteration import TransliterateConfig
from grafy_workbench.table.decisions import ApplyTableDecisionsConfig
from grafy_workbench.table.expand_abbreviations import ExpandAbbreviationsConfig
from grafy_workbench.table.from_structured import MakeTableConfig
from grafy_workbench.table.merge_by_key import MergeByKeyConfig
from grafy_workbench.table.concat import ConcatTablesConfig
from grafy_plugin_map_toponyms.place_matching import MatchPlacesConfig
from pydantic import BaseModel, JsonValue


def test_registered_nodes_have_valid_config_ui_schemas() -> None:
    failures: list[str] = []
    for registration in build_application_registry().nodes:
        node = registration.node_class
        ports = node.input_contract.ports
        errors = validate_config_ui_schema(
            node.config_contract.model.model_json_schema(),
            input_ports=ports.keys(),
            table_input_ports={
                port.name
                for port in ports.values()
                if TABLE_DATA.key in port.accepted_types
            },
            schema_input_ports={
                port.name
                for port in ports.values()
                if JSON_SCHEMA.key in port.accepted_types
            },
        )
        failures.extend(f"{registration.key}: {error}" for error in errors)
    assert failures == []


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        (
            DetectTextConfig,
            {
                "scope": {"x-grafy-widget": "segmented"},
                "strategy": {"x-grafy-widget": "segmented"},
                **{
                    name: {
                        "x-grafy-visible-when": {
                            "field": "scope",
                            "eq": "Selected area",
                        }
                    }
                    for name in ("col", "row", "width", "height")
                },
            },
        ),
        (
            SelectTiffWindowConfig,
            {
                "scope": {"x-grafy-widget": "segmented"},
                **{
                    name: {
                        "x-grafy-visible-when": {
                            "field": "scope",
                            "eq": "Selected area",
                        }
                    }
                    for name in ("col", "row", "width", "height")
                },
            },
        ),
        (
            ConcatTablesConfig,
            {
                "add_source_index": {"x-grafy-widget": "switch"},
                "source_index_column": {
                    "x-grafy-visible-when": {"field": "add_source_index", "eq": True}
                },
            },
        ),
        (
            TableImportConfig,
            {
                "delimiter": {
                    "x-grafy-advanced": True,
                    "x-grafy-visible-when": {
                        "portArtifactType": {"port": "file", "notIn": ["file.xlsx@1"]}
                    },
                },
                "sheet_name": {
                    "x-grafy-visible-when": {
                        "portArtifactType": {"port": "file", "notIn": ["file.csv@1"]}
                    }
                },
                "skip_empty_rows": {
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                },
            },
        ),
        (
            LlmStructuredExtractorConfig,
            {
                "temperature": {"x-grafy-advanced": True, "x-grafy-widget": "slider"},
                "reasoning_effort": {
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "segmented",
                    "x-grafy-enum-labels": {
                        "default": "Default",
                        "low": "Low",
                        "medium": "Medium",
                        "high": "High",
                    },
                },
                "strict_schema": {
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                },
                "system_prompt": {
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "textarea",
                },
            },
        ),
        (
            MakeTableConfig,
            {
                "explode_field": {
                    "x-grafy-schema-field-from-port": {
                        "port": "json_schema",
                        "kind": "array",
                        "noneLabel": "Document",
                    }
                },
                "repeat_fields": {
                    "x-grafy-schema-field-from-port": {
                        "port": "json_schema",
                        "kind": "repeatable",
                    },
                    "x-grafy-visible-when": {
                        "field": "explode_field",
                        "truthy": True,
                    },
                },
                "flatten_records": {"x-grafy-widget": "switch"},
                "keep_empty_rows": {
                    "x-grafy-widget": "switch",
                    "x-grafy-visible-when": {
                        "field": "explode_field",
                        "truthy": True,
                    },
                },
            },
        ),
        (
            ExtractFromTableConfig,
            {
                # keep_columns names several source columns at once, so it stays a
                # list control rather than a single-column picker.
                "keep_columns": {},
                "explode_field": {
                    "x-grafy-schema-field-from-port": {
                        "port": "json_schema",
                        "kind": "array",
                        "noneLabel": "Source row",
                    }
                },
                "repeat_fields": {
                    "x-grafy-schema-field-from-port": {
                        "port": "json_schema",
                        "kind": "repeatable",
                    },
                    "x-grafy-visible-when": {
                        "field": "explode_field",
                        "truthy": True,
                    },
                },
                "flatten_records": {"x-grafy-widget": "switch"},
                "keep_empty_rows": {
                    "x-grafy-widget": "switch",
                    "x-grafy-visible-when": {
                        "field": "explode_field",
                        "truthy": True,
                    },
                },
            },
        ),
        (
            ExportLabelStudioConfig,
            {
                "label_studio_url": {"x-grafy-group": "Label Studio"},
                "project_title": {"x-grafy-group": "Label Studio"},
                "s3_bucket": {"x-grafy-group": "Storage (S3 / MinIO)"},
                "skip_auto_drop": {
                    "x-grafy-visible-when": {
                        "field": "mode",
                        "eq": "Region crops (fast triage)",
                    }
                },
                "tile_edge_px": {
                    "x-grafy-advanced": True,
                    "x-grafy-visible-when": {
                        "field": "mode",
                        "eq": "Tiled windows (polygons)",
                    },
                },
            },
        ),
        (
            MatchPlacesConfig,
            {
                "reference_column": {
                    "x-grafy-column-from-port": {
                        "port": "reference",
                        "valueTypes": ["text"],
                    }
                },
                "candidate_column": {
                    "x-grafy-column-from-port": {
                        "port": "candidates",
                        "valueTypes": ["text"],
                    }
                },
                "reference_scope_column": {
                    "x-grafy-advanced": True,
                    "x-grafy-column-from-port": {"port": "reference"},
                },
                "candidate_scope_column": {
                    "x-grafy-advanced": True,
                    "x-grafy-column-from-port": {"port": "candidates"},
                },
                "scope_boost": {
                    "x-grafy-widget": "slider",
                    "x-grafy-visible-when": {
                        "any": [
                            {"field": "reference_scope_column", "truthy": True},
                            {"field": "candidate_scope_column", "truthy": True},
                        ]
                    },
                },
                "sort_by": {
                    "x-grafy-advanced": True,
                    "x-grafy-enum-labels": {
                        "input": "Reference order",
                        "score_desc": "Best match first",
                    },
                },
            },
        ),
        (
            ApplyTableDecisionsConfig,
            {
                "key_column": {
                    "x-grafy-column-from-port": {"port": "items"},
                },
                "label_column": {
                    "x-grafy-column-from-port": {"port": "items"},
                },
                "lon_column": {
                    "x-grafy-column-from-port": {
                        "port": "items",
                        "valueTypes": ["number", "integer", "decimal"],
                    }
                },
                "lat_column": {
                    "x-grafy-column-from-port": {
                        "port": "items",
                        "valueTypes": ["number", "integer", "decimal"],
                    }
                },
                "candidate_source_column": {
                    "x-grafy-column-from-port": {"port": "items"},
                },
                "auto_status_column": {
                    "x-grafy-column-from-port": {"port": "items"},
                },
            },
        ),
        (
            TableToGeoFeaturesConfig,
            {
                "geometry_column": {
                    "x-grafy-column-from-port": {
                        "port": "table",
                        "valueTypes": ["text"],
                    }
                },
                "feature_id_column": {
                    "x-grafy-column-from-port": {"port": "table"},
                },
            },
        ),
        (
            EvalGeoPointsConfig,
            {
                "predicted_lon_column": {
                    "x-grafy-column-from-port": {
                        "port": "predicted",
                        "valueTypes": ["number", "integer", "decimal"],
                    }
                },
                "predicted_lat_column": {
                    "x-grafy-column-from-port": {
                        "port": "predicted",
                        "valueTypes": ["number", "integer", "decimal"],
                    }
                },
                "predicted_name_column": {
                    "x-grafy-column-from-port": {
                        "port": "predicted",
                        "valueTypes": ["text"],
                    }
                },
                "predicted_key_column": {
                    "x-grafy-column-from-port": {"port": "predicted"},
                },
                "reference_lon_column": {
                    "x-grafy-column-from-port": {
                        "port": "reference",
                        "valueTypes": ["number", "integer", "decimal"],
                    }
                },
                "reference_lat_column": {
                    "x-grafy-column-from-port": {
                        "port": "reference",
                        "valueTypes": ["number", "integer", "decimal"],
                    }
                },
                "reference_name_column": {
                    "x-grafy-column-from-port": {
                        "port": "reference",
                        "valueTypes": ["text"],
                    }
                },
                "reference_key_column": {
                    "x-grafy-column-from-port": {"port": "reference"},
                },
            },
        ),
        (
            TransliterateConfig,
            {
                "source_column": {
                    "x-grafy-column-from-port": {
                        "port": "table",
                        "valueTypes": ["text"],
                    }
                },
                # The new column is named by the person configuring the node,
                # so it is not picked from the input table.
                "output_column": {},
            },
        ),
        (
            VectorLayerConfig,
            {
                "visible": {"x-grafy-widget": "switch"},
                "style": {
                    "x-grafy-widget": "segmented",
                    "x-grafy-enum-labels": {
                        "vector": "Uniform",
                        "categorized_points": "Categories",
                    },
                },
            },
        ),
    ],
)
def test_config_fields_emit_expected_ui_hints(
    model: type[BaseModel], expected: dict[str, dict[str, JsonValue]]
) -> None:
    properties = model.model_json_schema()["properties"]
    for name, hints in expected.items():
        assert {
            key: value
            for key, value in properties[name].items()
            if key.startswith("x-grafy-")
        } == hints


@pytest.mark.parametrize(
    ("model", "field", "names"),
    [
        (ExtractSequenceConfig, "match_fields", ["context_field", "record_field"]),
        (MergeByKeyConfig, "column_strategies", ["column", "strategy"]),
        (
            ExpandAbbreviationsConfig,
            "inline_rules",
            ["abbreviation", "expansion", "ambiguous"],
        ),
    ],
)
def test_mapping_settings_are_editable_lists_of_objects(
    model: type[BaseModel], field: str, names: list[str]
) -> None:
    schema = model.model_json_schema()

    setting = schema["properties"][field]
    item = schema["$defs"][setting["items"]["$ref"].removeprefix("#/$defs/")]

    assert setting["type"] == "array"
    assert setting["default"] == []
    assert item["type"] == "object"
    assert list(item["properties"]) == names


def test_tiff_artifact_window_has_no_config_visibility_rules() -> None:
    artifact_window = TiffTextRegions.model_json_schema()["$defs"]["TiffPixelWindow"]
    config = DetectTextConfig.model_json_schema()
    for name in ("col", "row", "width", "height"):
        config_field = dict(config["properties"][name])
        assert config_field.pop("x-grafy-visible-when") == {
            "field": "scope",
            "eq": "Selected area",
        }
        assert config_field == artifact_window["properties"][name]
