import pytest
from pydantic import ValidationError

from grafy_core.contracts.value_filters import ArtifactValueFilter, matches_value


@pytest.mark.parametrize(
    "op", ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "in", "not_in"]
)
def test_comparison_requires_a_value(op: str) -> None:
    raw = {"column": "name", "op": op}

    with pytest.raises(ValidationError, match="needs a value"):
        ArtifactValueFilter.model_validate(raw)


@pytest.mark.parametrize(
    "actual,empty",
    [
        (None, True),
        ("", True),
        (" \t\n", True),
        (" a ", False),
        (0, False),
        (False, False),
    ],
)
def test_empty_conditions_are_complements(actual: object, empty: bool) -> None:
    blank = ArtifactValueFilter(column="value", op="is_empty")
    present = ArtifactValueFilter(column="value", op="is_not_empty")

    is_empty = matches_value(actual, blank)
    is_present = matches_value(actual, present)

    assert is_empty is empty
    assert is_present is not empty
