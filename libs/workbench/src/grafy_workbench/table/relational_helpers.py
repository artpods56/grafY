"""Shared numeric, canonicalization, and error helpers for relational operators.

Registration-free module: import from operator modules, never register here.

Numeric strategy:
- With numeric text matching enabled, keys use `Decimal(str(float))` for floats
  and exact `Decimal(int)` for ints, normalized through `Fraction` for exact
  cross-type equality (`1 == 1.0 == "1"`, `2**53 != 2**53 + 1`).
- Sum/mean use `fractions.Fraction` (exact IEEE-754 for floats, arbitrary
  precision for ints) so `[1e308, -1e308]` sums to exactly `0` and
  `[10**30 + 1, -10**30]` sums to exactly `1`.
- Numeric strings with extreme exponents (`abs(adjusted()) > 310`) or extreme
  length (> 1024 chars) are rejected before any Decimal arithmetic to prevent
  `decimal.Overflow` and huge memory allocation.
- Non-finite floats never match literal strings like `"inf"` / `"nan"`.
"""

import json
import math
from collections.abc import Iterable, Sequence
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from reprlib import Repr
from typing import Annotated, Any

from pydantic import StringConstraints

from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableColumnLookupError,
    TableValue,
    resolve_table_column,
)
from grafy_core.nodes import UserFacingNodeError
from grafy_core.nodes.context import MAX_NODE_ERROR_MESSAGE_LENGTH

MAX_COLUMN_ID_LENGTH = 255
_COLUMN_REPR = Repr(maxstring=260)


type ColumnReference = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1_024)
]

# Bound numeric strings to prevent decimal.Overflow and huge allocations.
# 310 covers the full float64 range (~1e308) with headroom; anything beyond
# is treated as non-numeric for keys or rejected for numeric operations.
MAX_NUMERIC_EXPONENT = 310
MAX_NUMERIC_STRING_LENGTH = 1024


def parse_finite_decimal(text: str, *, strip: bool = True) -> Decimal | None:
    """Parse a finite Decimal from text within safe exponent/length bounds.

    Returns None when invalid, non-finite, too long, or when the Decimal's
    internal exponent magnitude exceeds MAX_NUMERIC_EXPONENT. The exponent
    check (not `adjusted()`) targets scientific-notation attacks like
    `"1e99999999"` while still accepting large integers written in full
    (e.g. `str(10**400)` has exponent 0).

    When `strip=False`, surrounding whitespace causes rejection (the
    `Decimal` constructor strips whitespace internally, so we check
    explicitly). This ensures `" 1 "` is non-numeric when
    `trim_whitespace=False` in canonical key construction.
    """
    source = text.strip() if strip else text
    if not strip and source != source.strip():
        return None
    if len(source) > MAX_NUMERIC_STRING_LENGTH:
        return None
    try:
        value = Decimal(source)
    except (InvalidOperation, ValueError):
        return None
    if not value.is_finite():
        return None
    exponent = value.as_tuple().exponent
    if isinstance(exponent, int) and abs(exponent) > MAX_NUMERIC_EXPONENT:
        return None
    return value


def cell_to_decimal(cell: TableValue) -> Decimal | None:
    """Convert a cell to a finite Decimal within safe bounds.

    Rejects bools, None, non-finite floats, and non-numeric strings.
    Integers of any magnitude are preserved exactly (no float conversion).
    Floats use `Decimal(str(x))` so `0.1` produces exactly `Decimal("0.1")`.
    """
    if cell is None or isinstance(cell, bool):
        return None
    if isinstance(cell, int):
        return Decimal(cell)
    if isinstance(cell, float):
        if not math.isfinite(cell):
            return None
        return Decimal(str(cell))
    if isinstance(cell, str):
        return parse_finite_decimal(cell)
    return None


def cell_to_fraction(cell: TableValue) -> Fraction | None:
    """Convert a cell to an exact Fraction for sum/mean aggregation.

    - `int` → `Fraction(int)` (arbitrary precision, exact)
    - finite `float` → `Fraction(float)` (exact IEEE-754 binary value, so
      `Fraction(1e308) + Fraction(-1e308) == Fraction(0)`)
    - numeric `str` → `Fraction(Decimal(s))` with exponent bounds enforced
    - bool, None, non-finite float, non-numeric → None
    """
    if cell is None or isinstance(cell, bool):
        return None
    if isinstance(cell, int):
        return Fraction(cell)
    if isinstance(cell, float):
        if not math.isfinite(cell):
            return None
        return Fraction(cell)
    if isinstance(cell, str):
        d = parse_finite_decimal(cell)
        if d is None:
            return None
        return Fraction(d)
    return None


def fraction_to_float_checked(value: Fraction, *, context: str) -> float:
    """Convert a Fraction to a finite float or raise a bounded UserFacingNodeError."""
    try:
        result = float(value)
    except (OverflowError, ValueError) as exc:
        raise UserFacingNodeError(
            f"Numeric result too large to represent as a float for {context}."
        ) from exc
    if not math.isfinite(result):
        raise UserFacingNodeError(f"Numeric result is not finite for {context}.")
    return result


def decimal_to_float_checked(value: Decimal, *, context: str) -> float:
    """Convert a Decimal to a finite float or raise a bounded UserFacingNodeError."""
    try:
        result = float(value)
    except (OverflowError, ValueError) as exc:
        raise UserFacingNodeError(
            f"Numeric result too large to represent as a float for {context}."
        ) from exc
    if not math.isfinite(result):
        raise UserFacingNodeError(f"Numeric result is not finite for {context}.")
    return result


def _canonical_structural_key(value: TableValue) -> tuple[str, Any]:
    """Recursive canonical key for nested dict/list values.

    Dict keys are sorted; non-finite floats are tagged so nested non-finite
    JSON like `{"a": float("nan"), "b": 1}` and `{"b": 1, "a": float("nan")}`
    produce the exact same key without ever matching `"nan"` / `"inf"` strings.
    """
    if value is None:
        return ("null", None)
    if isinstance(value, bool):
        return ("bool", value)
    if isinstance(value, int):
        return ("num", Fraction(value))
    if isinstance(value, float):
        if math.isfinite(value):
            return ("num", Fraction(Decimal(str(value))))
        if math.isnan(value):
            return ("nonfinite", "nan")
        return ("nonfinite", "inf" if value > 0 else "-inf")
    if isinstance(value, str):
        return ("str", value)
    if isinstance(value, list):
        return ("list", tuple(_canonical_structural_key(v) for v in value))
    # After the above checks, TableValue narrows to dict[str, TableValue].
    items = tuple((k, _canonical_structural_key(v)) for k, v in sorted(value.items()))
    return ("dict", items)


def canonical_json_dumps(value: TableValue) -> str:
    """Canonical JSON string for list/dict values.

    Uses sorted keys and compact separators so `{"a": 1, "b": 2}` and
    `{"b": 2, "a": 1}` produce identical output. Non-finite floats inside
    containers fall back to repr (which distinguishes them from strings).
    """
    try:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (ValueError, TypeError):
        return repr(value)


def canonical_scalar_key(
    cell: TableValue,
    *,
    trim_whitespace: bool = False,
    case_insensitive: bool = False,
    strict_text: bool,
) -> tuple[str, Any]:
    """Canonical hashable key for a scalar cell, used by join and group-by.

    - `None` → `("null", None)`
    - `bool` → `("bool", value)` (distinct from int)
    - `int` → `("num", Fraction(int))` (exact, arbitrary precision)
    - finite `float` → `("num", Fraction(Decimal(str(x))))` (so `1.0` matches `1`)
    - non-finite `float` → `("nonfinite", "nan"|"inf"|"-inf")` (never matches
      strings)
    - `str` → numeric Fraction when parseable within bounds and not in
      strict text mode, else `("str", text)`
      (when `trim_whitespace=False`, surrounding spaces are NOT stripped before
      the numeric check, so `" 1 "` does NOT match `"1"`)
    - `list`/`dict` → recursive structural key (sorted dict keys, tagged
      non-finite floats)
    """
    if cell is None:
        return ("null", None)
    if isinstance(cell, bool):
        return ("bool", cell)
    if isinstance(cell, int):
        return ("num", Fraction(cell))
    if isinstance(cell, float):
        if math.isfinite(cell):
            return ("num", Fraction(Decimal(str(cell))))
        if math.isnan(cell):
            return ("nonfinite", "nan")
        return ("nonfinite", "inf" if cell > 0 else "-inf")
    if isinstance(cell, str):
        if trim_whitespace:
            text = cell.strip()
        else:
            text = cell
        if case_insensitive:
            text = text.casefold()
        if strict_text:
            return ("str", text)
        # When trim_whitespace=False, check numeric on the RAW string (no
        # stripping) so `" 1 "` does not match `"1"`.
        num = parse_finite_decimal(cell, strip=trim_whitespace)
        if num is not None:
            return ("num", Fraction(num))
        return ("str", text)
    return _canonical_structural_key(cell)


def cell_to_string(cell: TableValue) -> str | None:
    """Convert a scalar cell to its string form for string predicates.

    Returns None for None, non-finite floats, and containers (list/dict),
    so non-finite floats never match literal strings like `"inf"`.
    """
    if cell is None:
        return None
    if isinstance(cell, bool):
        return "true" if cell else "false"
    if isinstance(cell, str):
        return cell
    if isinstance(cell, int):
        return str(cell)
    if isinstance(cell, float):
        if not math.isfinite(cell):
            return None
        return str(cell)
    return None


def format_missing_columns_error(missing: Iterable[str]) -> str:
    """Build a bounded missing-columns error message.

    Truncates individual column names and caps the displayed count so the
    message stays well below MAX_NODE_ERROR_MESSAGE_LENGTH even with many
    maximum-length (255-char) column IDs.
    """
    sorted_names = sorted(missing)
    max_name_len = 40
    max_displayed = 5
    displayed: list[str] = []
    for name in sorted_names[:max_displayed]:
        if len(name) > max_name_len:
            displayed.append(name[: max_name_len - 1] + "…")
        else:
            displayed.append(name)
    message = f"Missing columns: {', '.join(displayed)}"
    remaining = len(sorted_names) - max_displayed
    if remaining > 0:
        message += f" (and {remaining} more)"
    message += "."
    # Final safety cap well below the hard limit.
    safe_cap = MAX_NODE_ERROR_MESSAGE_LENGTH - 200
    if len(message) > safe_cap:
        message = message[: safe_cap - 1] + "…"
    return message


def require_columns_bounded(table: Table, names: Iterable[str]) -> None:
    """Like record_columns.require_columns but with a bounded error message."""
    missing = set(names).difference(column.id for column in table.columns)
    if missing:
        raise UserFacingNodeError(format_missing_columns_error(missing))


def resolve_column_ids(
    columns: Sequence[TableColumn],
    references: Iterable[str],
    *,
    source: str = "Input table",
) -> dict[str, str]:
    """Resolve each configured ID or title once, before reading any rows."""
    resolved: dict[str, str] = {}
    missing: list[str] = []
    cause: TableColumnLookupError | None = None
    for reference in dict.fromkeys(references):
        try:
            resolved[reference] = resolve_table_column(columns, reference)
        except TableColumnLookupError as exc:
            candidates = [c.id for c in columns if c.title == reference]
            if len(candidates) > 1:
                options = " or ".join(_COLUMN_REPR.repr(key) for key in candidates[:2])
                raise UserFacingNodeError(
                    f"{source} column title {_COLUMN_REPR.repr(reference)} is ambiguous. "
                    f"Use a column ID such as {options}."
                ) from exc
            missing.append(reference)
            cause = exc
    if missing:
        raise UserFacingNodeError(
            f"{source}: {format_missing_columns_error(missing)}"
        ) from cause
    return resolved


def safe_column_id(base: str, prefix: str, taken: set[str]) -> str:
    """Generate a unique column ID of at most 255 chars.

    When `base` collides with a taken ID, applies `prefix` and truncates
    `base` to reserve space for the prefix and any numeric `_N` suffix.
    The truncated base is stripped of trailing whitespace (falling back to
    `"col"` if stripping empties it) so the result always passes
    `TableColumn` validation.
    """
    if base not in taken and len(base) <= MAX_COLUMN_ID_LENGTH:
        return base
    counter = 1
    while True:
        suffix = "" if counter == 1 else f"_{counter}"
        budget = MAX_COLUMN_ID_LENGTH - len(prefix) - len(suffix)
        if budget < 1:
            raise UserFacingNodeError(
                f"Column prefix {prefix!r} is too long to disambiguate columns."
            )
        truncated = base[:budget] if len(base) > budget else base
        # Strip trailing whitespace after truncation; fall back to "col".
        truncated = truncated.rstrip()
        if not truncated:
            truncated = "col"
        candidate = f"{prefix}{truncated}{suffix}"
        if candidate not in taken and len(candidate) <= MAX_COLUMN_ID_LENGTH:
            return candidate
        counter += 1
