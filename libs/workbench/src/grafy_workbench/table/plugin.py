"""Assemble the table operators only when loading the full family."""

from grafy_workbench.table import (
    concat,
    decisions,
    from_structured,
    import_file,
    markdown_tables,
    merge_by_key,
    expand_abbreviations,
    split_records,
)
from grafy_workbench.table.declaration import TABLES

_ = (
    concat,
    decisions,
    from_structured,
    import_file,
    markdown_tables,
    merge_by_key,
    expand_abbreviations,
    split_records,
)

__all__ = ["TABLES"]
