"""Validation tests for the table patch wire contract."""

from typing import Any

import pytest
from grafy_core.contracts.table import TableValueType
from grafy_api.features.artifacts.tables.patch_contracts import (
    AddTableColumnOp,
    PatchTableRequest,
    SetTableCellOp,
)
from pydantic import ValidationError


@pytest.mark.parametrize("row_index", [True, 1.0, "1", -1])
def test_row_index_is_a_nonnegative_json_integer(row_index: Any) -> None:
    with pytest.raises(ValidationError):
        SetTableCellOp(
            op="set_cell",
            row_index=row_index,
            column="name",
            value="value",
        )


@pytest.mark.parametrize(
    "value",
    [
        float("nan"),
        float("inf"),
        ["nested", float("nan")],
        {"nested": float("inf")},
        "\ud800",
        ["\ud800"],
    ],
)
def test_patch_values_refuse_non_finite_numbers_and_invalid_unicode(
    value: Any,
) -> None:
    with pytest.raises(ValidationError):
        PatchTableRequest.model_validate(
            {
                "ops": [
                    {
                        "op": "set_cell",
                        "row_index": 0,
                        "column": "name",
                        "value": value,
                    }
                ]
            }
        )


def test_patch_value_nesting_is_bounded_at_64_containers() -> None:
    accepted: object = "bottom"
    for _ in range(64):
        accepted = [accepted]
    rejected: object = [accepted]

    PatchTableRequest.model_validate(
        {
            "ops": [
                {
                    "op": "set_cell",
                    "row_index": 0,
                    "column": "name",
                    "value": accepted,
                }
            ]
        }
    )
    with pytest.raises(ValidationError):
        PatchTableRequest.model_validate(
            {
                "ops": [
                    {
                        "op": "set_cell",
                        "row_index": 0,
                        "column": "name",
                        "value": rejected,
                    }
                ]
            }
        )


def test_unknown_fields_and_missing_discriminator_are_rejected() -> None:
    with pytest.raises(ValidationError):
        PatchTableRequest.model_validate(
            {
                "ops": [
                    {
                        "op": "set_cell",
                        "row_index": 0,
                        "column": "name",
                        "value": "x",
                        "unknown": True,
                    }
                ]
            }
        )
    with pytest.raises(ValidationError):
        PatchTableRequest.model_validate({"ops": [{"row_index": 0}]})


def test_column_ids_cannot_be_padded() -> None:
    with pytest.raises(ValidationError):
        SetTableCellOp(
            op="set_cell",
            row_index=0,
            column=" name",
            value="x",
        )


@pytest.mark.parametrize("count", [0, 101])
def test_request_ops_have_one_to_one_hundred_entries(count: int) -> None:
    ops = [{"op": "delete_row", "row_index": 0} for _ in range(count)]

    with pytest.raises(ValidationError):
        PatchTableRequest.model_validate({"ops": ops})


def test_add_column_uses_the_public_type_field_and_null_default() -> None:
    operation = AddTableColumnOp(
        op="add_column", name="count", type=TableValueType.INTEGER
    )

    assert operation.type.value == "integer"
    assert operation.default is None
    assert "type" in AddTableColumnOp.model_fields
    assert "value_type" not in AddTableColumnOp.model_fields


def test_set_cell_value_is_required_but_explicit_null_is_allowed() -> None:
    with pytest.raises(ValidationError):
        SetTableCellOp.model_validate(
            {"op": "set_cell", "row_index": 0, "column": "name"}
        )

    operation = SetTableCellOp(op="set_cell", row_index=0, column="name", value=None)
    assert operation.value is None
