"""Typed column predicates shared by saved panes and table queries."""

from typing import Annotated, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    model_validator,
)

MAX_VALUE_FILTERS = 8

type FilterScalar = (
    Annotated[StrictStr, Field(max_length=1024)] | StrictInt | StrictFloat | StrictBool
)


class ArtifactValueFilter(BaseModel):
    """One typed comparison on a stored column or feature property."""

    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)
    column: StrictStr = Field(min_length=1, max_length=255)
    op: Literal[
        "eq",
        "ne",
        "contains",
        "lt",
        "lte",
        "gt",
        "gte",
        "in",
        "not_in",
        "is_empty",
        "is_not_empty",
    ]
    value: (
        FilterScalar
        | Annotated[tuple[FilterScalar, ...], Field(min_length=1, max_length=64)]
        | None
    ) = None

    @model_validator(mode="after")
    def check_operand(self) -> Self:
        if self.op in {"is_empty", "is_not_empty"}:
            if self.value is not None:
                raise ValueError("Emptiness checks take no value")
            return self
        if self.value is None:
            raise ValueError("A comparison needs a value")
        if (self.op in {"in", "not_in"}) != isinstance(self.value, tuple):
            raise ValueError("Only 'in' and 'not_in' take a list of values")
        if self.op == "contains" and not isinstance(self.value, str):
            raise ValueError("'contains' needs a string")
        if self.op in {"lt", "lte", "gt", "gte"} and isinstance(self.value, bool):
            raise ValueError("Ordering needs a number or a string")
        return self


def matches_value(actual: object, predicate: ArtifactValueFilter) -> bool:
    expected = predicate.value
    if predicate.op in {"is_empty", "is_not_empty"}:
        empty = actual is None or (isinstance(actual, str) and not actual.strip())
        return empty if predicate.op == "is_empty" else not empty
    assert expected is not None
    if isinstance(expected, tuple):
        # Like ne, not_in includes null: a null equals no permitted operand.
        found = any(_scalar_equal(actual, candidate) for candidate in expected)
        return found if predicate.op == "in" else not found
    if predicate.op == "eq":
        return _scalar_equal(actual, expected)
    if predicate.op == "ne":
        return not _scalar_equal(actual, expected)
    if predicate.op == "contains":
        return (
            isinstance(actual, str) and isinstance(expected, str) and expected in actual
        )
    if isinstance(actual, bool) or isinstance(expected, bool):
        return False
    if isinstance(actual, str) and isinstance(expected, str):
        less = actual < expected
    elif isinstance(actual, int | float) and isinstance(expected, int | float):
        less = actual < expected
    else:
        return False
    if predicate.op == "lt":
        return less
    if predicate.op == "lte":
        return less or actual == expected
    if predicate.op == "gt":
        return not less and actual != expected
    return not less


def _scalar_equal(actual: object, expected: str | int | float | bool) -> bool:
    # JSON numbers compare across 3 and 3.0, but a checkbox never matches 1.
    return isinstance(actual, bool) == isinstance(expected, bool) and actual == expected
