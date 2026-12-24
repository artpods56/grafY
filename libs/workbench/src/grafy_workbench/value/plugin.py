from grafy_workbench.value import nodes
from grafy_workbench.value.declaration import VALUE as DECLARED


VALUE = DECLARED.with_operators(nodes)

__all__ = ["VALUE"]
