"""Assemble the table operators only when loading the full family."""

from grafy_workbench.table import (
    aggregate_rows,
    concat,
    decisions,
    filter_rows,
    from_structured,
    import_file,
    join_tables,
    markdown_tables,
    merge_by_key,
    expand_abbreviations,
    split_records,
)
from grafy_workbench.table.declaration import TABLES as DECLARED


TABLES = DECLARED.with_operators(
    aggregate_rows,
    concat,
    decisions,
    filter_rows,
    from_structured,
    import_file,
    join_tables,
    markdown_tables,
    merge_by_key,
    expand_abbreviations,
    split_records,
)

__all__ = ["TABLES"]
