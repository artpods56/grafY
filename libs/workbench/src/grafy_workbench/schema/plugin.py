from grafy_workbench.schema import nodes, import_schema
from grafy_workbench.schema.declaration import SCHEMAS as DECLARED


SCHEMAS = DECLARED.with_operators(nodes, import_schema)

__all__ = ["SCHEMAS"]
