from grafy_workbench.eval import nodes, scorers
from grafy_workbench.eval.declaration import EVAL as DECLARED


EVAL = DECLARED.with_operators(nodes, scorers)

__all__ = ["EVAL"]
