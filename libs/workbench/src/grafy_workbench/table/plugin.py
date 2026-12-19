"""Assemble the table operators only when loading the full family."""

from grafy_workbench.table import concat, decisions, from_structured, markdown_tables
from grafy_workbench.table.declaration import TABLES

_ = (concat, decisions, from_structured, markdown_tables)

__all__ = ["TABLES"]
