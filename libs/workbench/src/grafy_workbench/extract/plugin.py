from grafy_workbench.extract import nodes, sequence
from grafy_workbench.extract.declaration import EXTRACT as DECLARED


EXTRACT = DECLARED.with_operators(nodes, sequence)

__all__ = ["EXTRACT"]
