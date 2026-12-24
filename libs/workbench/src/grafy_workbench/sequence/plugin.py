from grafy_workbench.sequence import nodes, corrections
from grafy_workbench.sequence.declaration import SEQUENCES as DECLARED


SEQUENCES = DECLARED.with_operators(nodes, corrections)

__all__ = ["SEQUENCES"]
