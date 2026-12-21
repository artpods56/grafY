from grafy_workbench.schema import nodes, import_schema
from grafy_workbench.schema.declaration import SCHEMAS

# Importing the node modules registers the schema operators.
_ = (nodes, import_schema)

__all__ = ["SCHEMAS"]
