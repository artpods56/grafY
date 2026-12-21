"""Make table turns one extracted object into rows."""

import json
from collections.abc import Mapping
from uuid import UUID

import pytest
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_core.plugins import NodeCachePolicy
from grafy_core.contracts.schema import JsonData
from grafy_core.contracts.table import Table, TableValueType
from grafy_workbench.schema.values import JsonSchemaText
from grafy_workbench.table.from_structured import (
    MakeTableConfig,
    MakeTableInput,
    MakeTableNode,
    MakeTableOutput,
)
from grafy_workbench.table.plugin import TABLES

WORKSPACE_ID = UUID("00000000-0000-0000-0000-0000000000ab")

SAMPLE: dict[str, object] = {
    "metadata": {"signature": "A-17", "year": 1820},
    "entities": [
        {"name": "Jan", "kind": "person"},
        {"name": "Krakow", "kind": "place"},
    ],
    "events": [{"name": "Sale", "year": 1821}],
}

SAMPLE_SCHEMA: dict[str, object] = {
    "type": "object",
    "properties": {
        "metadata": {
            "type": "object",
            "properties": {
                "signature": {"type": "string"},
                "year": {"type": "integer"},
            },
        },
        "entities": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "kind": {"type": "string"},
                },
            },
        },
        "events": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "year": {"type": "integer"},
                },
            },
        },
    },
}

_BANNED = ("explode", "array", "flatten", "schema")


def _schema(document: Mapping[str, object]) -> JsonSchemaText:
    return JsonSchemaText(value=json.dumps(document))


def _data(value: Mapping[str, object]) -> JsonData:
    return JsonData(value=dict(value))


def _shape(table: Table) -> list[tuple[str, str, TableValueType]]:
    return [(column.id, column.title, column.value_type) for column in table.columns]


async def _run(
    value: Mapping[str, object],
    document: Mapping[str, object],
    *,
    explode_field: str = "",
    repeat_fields: list[str] | None = None,
    flatten_records: bool = True,
    keep_empty_rows: bool = False,
) -> tuple[Table, NodeExecutionContext]:
    context = NodeExecutionContext(workspace_id=WORKSPACE_ID, node_id="make-table")
    result = await MakeTableNode().run(
        context,
        MakeTableConfig(
            explode_field=explode_field,
            repeat_fields=list(repeat_fields or []),
            flatten_records=flatten_records,
            keep_empty_rows=keep_empty_rows,
        ),
        MakeTableInput(data=_data(value), json_schema=_schema(document)),
    )
    return result.table, context


def _dotted_clash() -> dict[str, object]:
    return {
        "a.b": {"type": "string"},
        "a": {
            "type": "object",
            "properties": {"b": {"type": "string"}},
        },
    }


def test_make_table_declares_its_ports_and_plain_settings() -> None:
    registration = next(
        node for node in TABLES.nodes if node.key == ("table.from_structured", 1)
    )
    assert registration.cache_policy is NodeCachePolicy.EXACT
    assert MakeTableNode.operator_id == "table.from_structured"
    assert MakeTableNode.operator_version == 1
    assert MakeTableNode.title == "Make table"
    assert (
        MakeTableNode.__doc__
        == "Turns extracted data into a table, one row for each item in a list you pick."
    )
    inputs = MakeTableNode.input_contract.ports
    assert inputs["data"].title == "Data"
    assert inputs["data"].required
    assert inputs["json_schema"].title == "Answer format"
    assert inputs["json_schema"].required
    assert MakeTableNode.output_contract.ports["table"].title == "Table"
    for model in (MakeTableConfig, MakeTableInput, MakeTableOutput):
        for name, field in model.model_fields.items():
            text = f"{field.title or ''} {field.description or ''}".lower()
            for word in _BANNED:
                assert word not in text, f"{model.__name__}.{name} says {word!r}"
    hints = MakeTableConfig.model_json_schema()["properties"]
    assert hints["explode_field"]["x-grafy-schema-field-from-port"] == {
        "port": "json_schema",
        "kind": "array",
        "noneLabel": "Document",
    }
    assert hints["repeat_fields"]["x-grafy-schema-field-from-port"] == {
        "port": "json_schema",
        "kind": "repeatable",
    }
    assert hints["flatten_records"]["x-grafy-widget"] == "switch"
    assert hints["keep_empty_rows"]["x-grafy-widget"] == "switch"
    for name in ("repeat_fields", "keep_empty_rows"):
        assert hints[name]["x-grafy-visible-when"] == {
            "field": "explode_field",
            "truthy": True,
        }


async def test_two_lists_over_one_object() -> None:
    entities, entities_context = await _run(
        SAMPLE,
        SAMPLE_SCHEMA,
        explode_field="entities",
        repeat_fields=["metadata"],
    )
    events, events_context = await _run(
        SAMPLE,
        SAMPLE_SCHEMA,
        explode_field="events",
        repeat_fields=["metadata"],
    )

    assert _shape(entities) == [
        ("metadata.signature", "metadata.signature", TableValueType.TEXT),
        ("metadata.year", "metadata.year", TableValueType.INTEGER),
        ("name", "name", TableValueType.TEXT),
        ("kind", "kind", TableValueType.TEXT),
    ]
    assert entities.rows == [
        {
            "metadata.signature": "A-17",
            "metadata.year": 1820,
            "name": "Jan",
            "kind": "person",
        },
        {
            "metadata.signature": "A-17",
            "metadata.year": 1820,
            "name": "Krakow",
            "kind": "place",
        },
    ]
    assert type(entities.rows[0]["metadata.year"]) is int
    assert _shape(events) == [
        ("metadata.signature", "metadata.signature", TableValueType.TEXT),
        ("metadata.year", "metadata.year", TableValueType.INTEGER),
        ("name", "name", TableValueType.TEXT),
        ("year", "year", TableValueType.INTEGER),
    ]
    assert events.rows == [
        {
            "metadata.signature": "A-17",
            "metadata.year": 1820,
            "name": "Sale",
            "year": 1821,
        }
    ]
    assert entities_context.output_lineage == {}
    assert events_context.output_lineage == {}
    assert [column.id for column in entities.columns] == [
        "metadata.signature",
        "metadata.year",
        "name",
        "kind",
    ]


async def test_one_row_for_the_whole_object_ignores_repeat_fields() -> None:
    table, _context = await _run(
        SAMPLE,
        SAMPLE_SCHEMA,
        repeat_fields=["not-a-field", "not-a-field"],
    )

    assert _shape(table) == [
        ("metadata.signature", "metadata.signature", TableValueType.TEXT),
        ("metadata.year", "metadata.year", TableValueType.INTEGER),
        ("entities", "entities", TableValueType.JSON),
        ("events", "events", TableValueType.JSON),
    ]
    assert table.rows == [
        {
            "metadata.signature": "A-17",
            "metadata.year": 1820,
            "entities": SAMPLE["entities"],
            "events": SAMPLE["events"],
        }
    ]


async def test_repeated_columns_follow_the_format_order() -> None:
    document = {
        "type": "object",
        "properties": {
            "signature": {"type": "string"},
            "year": {"type": "integer"},
            "entries": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string"}},
                },
            },
        },
    }
    table, _context = await _run(
        {
            "signature": "A-17",
            "year": 1820,
            "entries": [{"name": "Jan"}],
        },
        document,
        explode_field="entries",
        repeat_fields=["year", "signature"],
    )

    assert _shape(table) == [
        ("signature", "signature", TableValueType.TEXT),
        ("year", "year", TableValueType.INTEGER),
        ("name", "name", TableValueType.TEXT),
    ]
    assert table.rows == [{"signature": "A-17", "year": 1820, "name": "Jan"}]


async def test_an_item_column_keeps_a_shared_name() -> None:
    document = {
        "type": "object",
        "properties": {
            "year": {"type": "integer"},
            "entries": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "year": {"type": "integer"},
                        "name": {"type": "string"},
                    },
                },
            },
        },
    }
    table, _context = await _run(
        {"year": 1820, "entries": [{"year": 1821, "name": "Sale"}]},
        document,
        explode_field="entries",
        repeat_fields=["year"],
    )

    assert _shape(table) == [
        ("source_year", "source_year", TableValueType.INTEGER),
        ("year", "year", TableValueType.INTEGER),
        ("name", "name", TableValueType.TEXT),
    ]
    assert table.rows == [{"source_year": 1820, "year": 1821, "name": "Sale"}]
    assert type(table.rows[0]["source_year"]) is int
    assert type(table.rows[0]["year"]) is int


async def test_two_columns_cannot_share_a_name() -> None:
    clash = _dotted_clash()
    item_document = {
        "type": "object",
        "properties": {
            "entries": {
                "type": "array",
                "items": {"type": "object", "properties": clash},
            }
        },
    }
    whole_document = {"type": "object", "properties": clash}
    repeated_document = {
        "type": "object",
        "properties": {
            **clash,
            "entries": {"type": "array", "items": {"type": "string"}},
        },
    }

    attempts = (
        _run(
            {"entries": [{"a.b": "one", "a": {"b": "two"}}]},
            item_document,
            explode_field="entries",
        ),
        _run({"a.b": "one", "a": {"b": "two"}}, whole_document),
        _run(
            {"a.b": "one", "a": {"b": "two"}, "entries": ["x"]},
            repeated_document,
            explode_field="entries",
            repeat_fields=["a.b", "a"],
        ),
    )
    for attempt in attempts:
        with pytest.raises(UserFacingNodeError) as raised:
            await attempt
        message = str(raised.value)
        assert "'a.b'" in message
        assert "'a' . 'b'" in message
        assert "would both be called 'a.b'" in message


async def test_a_dotted_name_is_one_field() -> None:
    nested = {
        "type": "object",
        "properties": {
            "a": {
                "type": "object",
                "properties": {
                    "b": {"type": "array", "items": {"type": "string"}},
                },
            }
        },
    }
    with pytest.raises(UserFacingNodeError, match="'a.b' is not a list"):
        await _run({"a": {"b": ["x"]}}, nested, explode_field="a.b")

    literal = {
        "type": "object",
        "properties": {
            "a.b": {"type": "array", "items": {"type": "string"}},
        },
    }
    table, _context = await _run(
        {"a.b": ["Jan", "Krakow"]},
        literal,
        explode_field="a.b",
    )
    assert _shape(table) == [("a.b", "a.b", TableValueType.TEXT)]
    assert table.rows == [{"a.b": "Jan"}, {"a.b": "Krakow"}]


async def test_a_missing_record_empties_its_columns() -> None:
    document = {
        "type": "object",
        "properties": {
            "metadata": {
                "type": ["object", "null"],
                "properties": {
                    "signature": {"type": "string"},
                    "year": {"type": "integer"},
                },
            },
            "entities": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "address": {
                            "type": ["object", "null"],
                            "properties": {
                                "city": {"type": "string"},
                                "country": {"type": "string"},
                            },
                        },
                    },
                },
            },
        },
    }
    present = {
        "metadata": {"signature": "A-17", "year": 1820},
        "entities": [
            {"name": "Jan", "address": {"city": "Krakow", "country": "Galicia"}},
            {"name": "Krakow"},
            {"name": "Lviv", "address": None},
        ],
    }
    missing_metadata = {
        "entities": present["entities"],
    }
    null_metadata = {
        "metadata": None,
        "entities": present["entities"],
    }

    filled, _context = await _run(
        present,
        document,
        explode_field="entities",
        repeat_fields=["metadata"],
    )
    without, _context = await _run(
        missing_metadata,
        document,
        explode_field="entities",
        repeat_fields=["metadata"],
    )
    empty, _context = await _run(
        null_metadata,
        document,
        explode_field="entities",
        repeat_fields=["metadata"],
    )

    assert filled.rows[0] == {
        "metadata.signature": "A-17",
        "metadata.year": 1820,
        "name": "Jan",
        "address.city": "Krakow",
        "address.country": "Galicia",
    }
    assert filled.rows[1] == {
        "metadata.signature": "A-17",
        "metadata.year": 1820,
        "name": "Krakow",
        "address.city": None,
        "address.country": None,
    }
    assert filled.rows[2] == filled.rows[1] | {"name": "Lviv"}
    assert without.rows == empty.rows
    assert without.rows[0]["metadata.signature"] is None
    assert without.rows[0]["metadata.year"] is None
    assert without.rows[0]["name"] == "Jan"
    assert without.rows[1]["address.city"] is None
    assert without.rows[1]["address.country"] is None


async def test_false_zero_blank_and_empty_list_stay_values() -> None:
    document = {
        "type": "object",
        "properties": {
            "flag": {"type": "boolean"},
            "count": {"type": "integer"},
            "label": {"type": "string"},
            "tags": {"type": "array", "items": {"type": "string"}},
        },
    }
    table, _context = await _run(
        {"flag": False, "count": 0, "label": "", "tags": []},
        document,
    )

    assert _shape(table) == [
        ("flag", "flag", TableValueType.BOOLEAN),
        ("count", "count", TableValueType.INTEGER),
        ("label", "label", TableValueType.TEXT),
        ("tags", "tags", TableValueType.JSON),
    ]
    row = table.rows[0]
    assert row["flag"] is False
    assert type(row["flag"]) is bool
    assert row["count"] == 0
    assert type(row["count"]) is int
    assert row["label"] == ""
    assert type(row["label"]) is str
    assert row["tags"] == []
    assert type(row["tags"]) is list


@pytest.mark.parametrize("entities", ["missing", None, []])
async def test_an_empty_list_keeps_a_row_only_when_asked(entities: object) -> None:
    document = {
        "type": "object",
        "properties": {
            "signature": {"type": "string"},
            "entities": {
                "type": ["array", "null"],
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string"}},
                },
            },
        },
    }
    value: dict[str, object] = {"signature": "A-17"}
    if entities != "missing":
        value["entities"] = entities
    dropped, _context = await _run(
        value,
        document,
        explode_field="entities",
        repeat_fields=["signature"],
    )
    kept, _context = await _run(
        value,
        document,
        explode_field="entities",
        repeat_fields=["signature"],
        keep_empty_rows=True,
    )

    assert dropped.rows == []
    assert _shape(kept) == [
        ("signature", "signature", TableValueType.TEXT),
        ("name", "name", TableValueType.TEXT),
    ]
    assert kept.rows == [{"signature": "A-17", "name": None}]


async def test_a_nullable_record_is_still_split() -> None:
    document = {
        "type": "object",
        "properties": {
            "metadata": {
                "type": ["object", "null"],
                "properties": {"year": {"type": "integer"}},
            }
        },
    }
    present, _context = await _run({"metadata": {"year": 1820}}, document)
    absent, _context = await _run({"metadata": None}, document)

    assert _shape(present) == [
        ("metadata.year", "metadata.year", TableValueType.INTEGER)
    ]
    assert present.rows == [{"metadata.year": 1820}]
    assert type(present.rows[0]["metadata.year"]) is int
    assert absent.rows == [{"metadata.year": None}]


async def test_ambiguous_formats_stay_one_cell() -> None:
    document = {
        "type": "object",
        "properties": {
            "open": {"type": "object"},
            "referred": {"$ref": "#/$defs/Thing"},
            "choice": {"anyOf": [{"type": "string"}, {"type": "integer"}]},
            "bag": {
                "type": "object",
                "additionalProperties": {"type": "string"},
            },
        },
        "$defs": {
            "Thing": {
                "type": "object",
                "properties": {"secret": {"type": "string"}},
                "required": ["secret"],
            }
        },
    }
    table, _context = await _run(
        {
            "open": {"guess": 1},
            "referred": {"secret": "hidden"},
            "choice": "left",
            "bag": {"k": "v"},
        },
        document,
    )

    assert _shape(table) == [
        ("open", "open", TableValueType.JSON),
        ("referred.secret", "referred.secret", TableValueType.TEXT),
        ("choice", "choice", TableValueType.MIXED),
        ("bag", "bag", TableValueType.JSON),
    ]
    assert table.rows == [
        {
            "open": {"guess": 1},
            "referred.secret": "hidden",
            "choice": "left",
            "bag": {"k": "v"},
        }
    ]


async def test_enum_strings_are_text() -> None:
    document = {
        "type": "object",
        "properties": {
            "kind": {"type": "string", "enum": ["person", "place"]},
        },
    }
    table, _context = await _run({"kind": "person"}, document)
    assert _shape(table) == [("kind", "kind", TableValueType.TEXT)]
    assert table.rows == [{"kind": "person"}]


async def test_records_stay_whole_when_split_is_off() -> None:
    document = {
        "type": "object",
        "properties": {
            "metadata": {
                "type": "object",
                "properties": {
                    "signature": {"type": "string"},
                    "year": {"type": "integer"},
                },
            },
            "entities": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "name": {"type": "string"},
                        "address": {
                            "type": "object",
                            "properties": {"city": {"type": "string"}},
                        },
                    },
                },
            },
            "events": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string"}},
                },
            },
        },
    }
    value = {
        "metadata": {"signature": "A-17", "year": 1820},
        "entities": [{"name": "Jan", "address": {"city": "Krakow"}}],
        "events": [{"name": "Sale"}],
    }
    whole, _context = await _run(value, document, flatten_records=False)
    items, _context = await _run(
        value,
        document,
        explode_field="entities",
        repeat_fields=["metadata"],
        flatten_records=False,
    )

    assert _shape(whole) == [
        ("metadata", "metadata", TableValueType.JSON),
        ("entities", "entities", TableValueType.JSON),
        ("events", "events", TableValueType.JSON),
    ]
    assert whole.rows == [
        {
            "metadata": value["metadata"],
            "entities": value["entities"],
            "events": value["events"],
        }
    ]
    assert _shape(items) == [
        ("metadata", "metadata", TableValueType.JSON),
        ("name", "name", TableValueType.TEXT),
        ("address", "address", TableValueType.JSON),
    ]
    assert items.rows == [
        {
            "metadata": {"signature": "A-17", "year": 1820},
            "name": "Jan",
            "address": {"city": "Krakow"},
        }
    ]


async def test_repeat_rejects_unknown_duplicate_and_list() -> None:
    with pytest.raises(UserFacingNodeError, match="'nope' is not a field"):
        await _run(
            SAMPLE, SAMPLE_SCHEMA, explode_field="entities", repeat_fields=["nope"]
        )
    with pytest.raises(
        UserFacingNodeError, match="'metadata' is listed more than once"
    ):
        await _run(
            SAMPLE,
            SAMPLE_SCHEMA,
            explode_field="entities",
            repeat_fields=["metadata", "metadata"],
        )
    with pytest.raises(UserFacingNodeError, match="'entities' is a list"):
        await _run(
            SAMPLE,
            SAMPLE_SCHEMA,
            explode_field="events",
            repeat_fields=["entities"],
        )


async def test_data_that_does_not_match_the_format_is_rejected() -> None:
    broken = dict(SAMPLE)
    broken["metadata"] = "nope"
    with pytest.raises(
        UserFacingNodeError, match="The data does not match the answer format."
    ):
        await _run(broken, SAMPLE_SCHEMA, explode_field="not-a-list")


async def test_field_selectors_preserve_exact_property_names() -> None:
    document: dict[str, object] = {
        "type": "object",
        "properties": {
            "things": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string"}},
                },
            },
            " things ": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"name": {"type": "string"}},
                },
            },
            "note": {"type": "string"},
            " note ": {"type": "string"},
        },
    }
    value: dict[str, object] = {
        "things": [{"name": "clean"}],
        " things ": [{"name": "padded"}],
        "note": "plain",
        " note ": "padded-note",
    }

    padded, _context = await _run(value, document, explode_field=" things ")
    assert padded.rows == [{"name": "padded"}]

    with pytest.raises(
        UserFacingNodeError, match=r"Column ' note ' is not a valid table column id\."
    ):
        await _run(
            value,
            document,
            explode_field="things",
            repeat_fields=[" note "],
        )

    with pytest.raises(
        UserFacingNodeError, match=r"'   ' is not a list in the answer format\."
    ):
        await _run(value, document, explode_field="   ")


async def test_fixed_string_values_without_explicit_type_become_text() -> None:
    document: dict[str, object] = {
        "type": "object",
        "properties": {
            "tag": {"const": "archive"},
            "kind": {"enum": ["person", "place"]},
            "nullable_kind": {"enum": ["person", "place", None]},
            "optional_choice": {
                "anyOf": [{"enum": ["a", "b"]}, {"type": "null"}],
            },
            "mixed_enum": {"enum": ["a", 1]},
            "fixed_number": {"const": 7},
        },
    }
    value: dict[str, object] = {
        "tag": "archive",
        "kind": "place",
        "nullable_kind": None,
        "optional_choice": "b",
        "mixed_enum": 1,
        "fixed_number": 7,
    }
    table, _context = await _run(value, document)

    assert _shape(table) == [
        ("tag", "tag", TableValueType.TEXT),
        ("kind", "kind", TableValueType.TEXT),
        ("nullable_kind", "nullable_kind", TableValueType.TEXT),
        ("optional_choice", "optional_choice", TableValueType.TEXT),
        ("mixed_enum", "mixed_enum", TableValueType.MIXED),
        ("fixed_number", "fixed_number", TableValueType.MIXED),
    ]
    assert table.rows == [value]


async def test_oversized_projection_fails_with_user_facing_error() -> None:
    properties: dict[str, object] = {
        f"c{index}": {"type": "string"} for index in range(10_001)
    }
    document: dict[str, object] = {"type": "object", "properties": properties}
    with pytest.raises(
        UserFacingNodeError,
        match=r"10001 columns, which exceeds the limit of 10000\.",
    ):
        await _run({}, document)


async def test_nullable_escaped_references_flatten_until_a_recursive_edge() -> None:
    ref = {"$ref": "#/definitions/A~1B~0"}
    document = {
        "type": "object",
        "definitions": {
            "A/B~": {
                "type": "object",
                "properties": {"name": {"type": "string"}, "child": ref},
            }
        },
        "properties": {"node": {"anyOf": [ref, {"type": "null"}]}, "other": ref},
    }
    value = {"node": {"name": "A", "child": {"name": "B"}}, "other": {"name": "C"}}

    table, _ = await _run(value, document)

    assert table.rows == [
        {
            "node.name": "A",
            "node.child": {"name": "B"},
            "other.name": "C",
            "other.child": None,
        }
    ]


async def test_ref_sibling_properties_extend_the_referenced_record() -> None:
    document = {
        "type": "object",
        "$defs": {
            "IdOnly": {
                "type": "object",
                "properties": {"id": {"type": "integer"}},
                "required": ["id"],
            }
        },
        "properties": {
            "row": {
                "$ref": "#/$defs/IdOnly",
                "properties": {"name": {"type": "string"}},
                "required": ["name"],
            }
        },
    }

    table, _ = await _run({"row": {"id": 7, "name": "sample"}}, document)

    assert table.rows == [{"row.id": 7, "row.name": "sample"}]
    assert [c.value_type for c in table.columns] == [
        TableValueType.INTEGER,
        TableValueType.TEXT,
    ]


async def test_root_ref_includes_referenced_and_local_properties() -> None:
    document = {
        "type": "object",
        "$defs": {
            "Base": {"properties": {"id": {"type": "integer"}}},
            "Row": {
                "$ref": "#/$defs/Base",
                "type": "object",
                "properties": {"name": {"type": "string"}},
            },
        },
        "$ref": "#/$defs/Row",
        "properties": {"active": {"type": "boolean"}},
    }
    value = {"id": 7, "name": "sample", "active": True}

    table, _ = await _run(value, document)

    assert table.rows == [value]
    assert [c.id for c in table.columns] == ["id", "name", "active"]


async def test_ref_sibling_item_declarations_extend_exploded_rows() -> None:
    document = {
        "type": "object",
        "$defs": {
            "Rows": {
                "type": "array",
                "items": {"type": "object", "properties": {"id": {"type": "integer"}}},
            },
        },
        "properties": {
            "rows": {
                "$ref": "#/$defs/Rows",
                "items": {"properties": {"name": {"type": "string"}}},
            },
        },
    }
    value = {"rows": [{"id": 7, "name": "sample"}]}

    table, _ = await _run(value, document, explode_field="rows")

    assert table.rows == value["rows"]


async def test_root_ref_recursion_keeps_the_child_as_one_cell() -> None:
    document = {
        "type": "object",
        "$ref": "#/$defs/Row",
        "$defs": {
            "Row": {
                "type": "object",
                "properties": {
                    "id": {"type": "integer"},
                    "child": {"$ref": "#/$defs/Row"},
                },
            }
        },
    }
    value = {"id": 7, "child": {"id": 8}}

    table, _ = await _run(value, document)

    assert table.rows == [value]


@pytest.mark.parametrize("keyword", ["allOf", "oneOf", "anyOf"])
async def test_unsupported_root_compositions_do_not_discard_columns(
    keyword: str,
) -> None:
    document = {
        "type": "object",
        "$ref": "#/$defs/Base",
        "$defs": {"Base": {"properties": {"id": {"type": "integer"}}}},
        keyword: [
            {"properties": {"name": {"type": "string"}}, "required": ["name"]},
            {"properties": {"count": {"type": "integer"}}, "required": ["count"]},
        ],
    }
    value = {"id": 7, "name": "sample"}
    if keyword == "allOf":
        value["count"] = 2

    with pytest.raises(UserFacingNodeError, match=keyword):
        await _run(value, document)
