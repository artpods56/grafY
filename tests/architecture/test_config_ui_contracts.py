import pytest
from grafy_api.bootstrap.families import build_application_registry
from grafy_core.contracts.ocr import TiffTextRegions
from grafy_core.nodes.config_ui import validate_config_ui_schema
from grafy_core.contracts.schema import JSON_SCHEMA
from grafy_core.contracts.table import TABLE_DATA
from grafy_plugin_gis.evaluation.geo_points import EvalGeoPointsConfig
from grafy_plugin_gis.features.from_table import TableToGeoFeaturesConfig
from grafy_plugin_gis.join.spatial_join import SpatialJoinConfig
from grafy_plugin_gis.maps.vector_layer import VectorLayerConfig
from grafy_plugin_ai.llm.structured_extractor import LlmStructuredExtractorConfig
from grafy_workbench.extract.nodes import ExtractFromTableConfig
from grafy_workbench.extract.sequence_config import ExtractSequenceConfig
from grafy_workbench.image.select_tiff_window import SelectTiffWindowConfig
from grafy_workbench.table.import_file import TableImportConfig
from grafy_plugin_map_toponyms.transliteration import TransliterateConfig
from grafy_workbench.table.decisions import ApplyTableDecisionsConfig
from grafy_workbench.table.expand_abbreviations import ExpandAbbreviationsConfig
from grafy_workbench.table.from_structured import MakeTableConfig
from grafy_workbench.table.merge_by_key import MergeByKeyConfig
from grafy_workbench.table.concat import ConcatTablesConfig
from grafy_workbench.table.filter_rows import FilterTableConfig
from grafy_workbench.table.join_tables import JoinTablesConfig
from grafy_workbench.table.aggregate_rows import AggregateTableConfig
from grafy_plugin_map_toponyms.places.match_places import MatchPlacesConfig
from pydantic import BaseModel, JsonValue

# Feature candidates bring their own geometry, so column pickers are hidden.
_TABLE_CANDIDATES: JsonValue = {
    "portArtifactType": {
        "port": "candidates",
        "notIn": ["geo.feature_collection@1"],
        "whenUnconnected": "show",
    }
}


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
                    "x-grafy-enum-from-option": {
                        "field": "model",
                        "fallback": ["default", "low", "medium", "high"],
                    },
                    "x-grafy-enum-labels": {
                        "default": "Default",
                        "none": "Off",
                        "minimal": "Minimal",
                        "low": "Low",
                        "medium": "Medium",
                        "high": "High",
                        "xhigh": "XHigh",
                        "max": "Max",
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
            ExtractSequenceConfig,
            {
                "context_field": {
                    "x-grafy-advanced": True,
                    "x-grafy-group": "Prompt and context",
                },
                "max_pages": {
                    "x-grafy-advanced": True,
                    "x-grafy-group": "Continuity and retries",
                },
                "records_field": {
                    "x-grafy-advanced": True,
                    "x-grafy-group": "Continuity and retries",
                    "x-grafy-visible-when": {
                        "field": "check_continuity",
                        "truthy": True,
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
                "geometry_mode": {},
                "geometry_column": {
                    "x-grafy-column-from-port": {
                        "port": "table",
                        "valueTypes": ["text"],
                    },
                    "x-grafy-visible-when": {"field": "geometry_mode", "eq": "wkt"},
                },
                **{
                    name: {
                        "x-grafy-column-from-port": {
                            "port": "table",
                            "valueTypes": ["number", "integer", "decimal"],
                        },
                        "x-grafy-visible-when": {
                            "field": "geometry_mode",
                            "eq": "lon_lat",
                        },
                    }
                    for name in ("lon_column", "lat_column")
                },
                # Both modes read the CRS, so it is always shown.
                "source_crs": {},
                "feature_id_column": {
                    "x-grafy-column-from-port": {"port": "table"},
                },
            },
        ),
        (
            SpatialJoinConfig,
            {
                "polygon_column": {
                    "x-grafy-column-from-port": {"port": "candidates"},
                    "x-grafy-visible-when": {
                        "all": [
                            {"field": "mode", "eq": "point_in_polygon"},
                            _TABLE_CANDIDATES,
                        ]
                    },
                },
                "boundary_tolerance_m": {
                    "x-grafy-visible-when": {"field": "mode", "eq": "point_in_polygon"}
                },
                "max_rows": {},
                **{
                    name: {"x-grafy-visible-when": {"field": "mode", "eq": "radius"}}
                    for name in ("radius_km", "distance_column")
                },
                **{
                    name: {
                        "x-grafy-column-from-port": {
                            "port": "reference",
                            "valueTypes": ["number", "integer", "decimal"],
                        }
                    }
                    for name in ("reference_lon", "reference_lat")
                },
                **{
                    name: {
                        "x-grafy-column-from-port": {
                            "port": "candidates",
                            "valueTypes": ["number", "integer", "decimal"],
                        },
                        "x-grafy-visible-when": {
                            "all": [
                                {"field": "mode", "eq": "radius"},
                                _TABLE_CANDIDATES,
                            ]
                        },
                    }
                    for name in ("candidate_lon", "candidate_lat")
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
        (
            FilterTableConfig,
            {
                "match": {
                    "x-grafy-widget": "segmented",
                    "x-grafy-enum-labels": {
                        "all": "All conditions (AND)",
                        "any": "Any condition (OR)",
                    },
                },
            },
        ),
        (
            JoinTablesConfig,
            {
                "how": {
                    "x-grafy-enum-labels": {
                        "inner": "Inner",
                        "left": "Left",
                        "right": "Right",
                        "full": "Full outer",
                        "left_anti": "Left anti (unmatched)",
                        "left_semi": "Left semi (matched)",
                        "attach_lineage": "Attach lineage",
                        "links_only": "Links only",
                    },
                },
                "match_by": {
                    "x-grafy-widget": "segmented",
                    "x-grafy-enum-labels": {
                        "keys": "Key columns",
                        "position": "Row position",
                    },
                },
                "keys": {
                    "x-grafy-visible-when": {"field": "match_by", "neq": "position"},
                },
                "cardinality": {
                    "x-grafy-advanced": True,
                    "x-grafy-visible-when": {"field": "match_by", "neq": "position"},
                    "x-grafy-enum-labels": {
                        "many_to_many": "Many to many",
                        "one_to_one": "One to one",
                        "many_to_one": "Many left rows to one right row",
                        "one_to_many": "One left row to many right rows",
                    },
                },
                "trim_whitespace": {
                    "x-grafy-visible-when": {"field": "match_by", "neq": "position"},
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                },
                "case_insensitive": {
                    "x-grafy-visible-when": {"field": "match_by", "neq": "position"},
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                },
                "match_empty_keys": {
                    "x-grafy-visible-when": {"field": "match_by", "neq": "position"},
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                },
                "strict_text": {
                    "x-grafy-visible-when": {"field": "match_by", "neq": "position"},
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                },
                "right_prefix": {
                    "x-grafy-advanced": True,
                    "x-grafy-visible-when": {
                        "field": "how",
                        "in": ["inner", "left", "right", "full"],
                    },
                },
                "keep_right_key": {
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                    "x-grafy-visible-when": {
                        "all": [
                            {"field": "match_by", "neq": "position"},
                            {"field": "how", "in": ["inner", "left", "right", "full"]},
                        ],
                    },
                },
            },
        ),
        (
            AggregateTableConfig,
            {
                "strict_text": {"x-grafy-advanced": True, "x-grafy-widget": "switch"},
                "sort_by": {"x-grafy-advanced": True},
                "sort_descending": {
                    "x-grafy-advanced": True,
                    "x-grafy-widget": "switch",
                    "x-grafy-visible-when": {"field": "sort_by", "truthy": True},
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
        (JoinTablesConfig, "keys", ["left", "right"]),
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


def test_filters_offer_strict_text_comparison_for_equality_and_membership() -> None:
    config = FilterTableConfig.model_json_schema()

    field = config["$defs"]["TableFilterCondition"]["properties"]["strict_text"]

    assert field["default"] is False
    assert field["x-grafy-widget"] == "switch"
    assert field["x-grafy-visible-when"] == {
        "field": "operator",
        "in": ["eq", "neq", "in", "not_in"],
    }


def test_tiff_artifact_window_has_no_config_visibility_rules() -> None:
    artifact_window = TiffTextRegions.model_json_schema()["$defs"]["TiffPixelWindow"]

    hints = {
        key
        for field in artifact_window["properties"].values()
        for key in field
        if key.startswith("x-grafy-")
    }

    assert artifact_window["properties"].keys() == {
        "page",
        "col",
        "row",
        "width",
        "height",
    }
    assert hints == set()
