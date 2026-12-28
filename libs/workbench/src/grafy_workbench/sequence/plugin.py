from grafy_workbench.sequence import nodes, corrections, to_table
from grafy_workbench.sequence.declaration import SEQUENCES as DECLARED


SEQUENCES = DECLARED.with_operators(nodes, corrections, to_table)

__all__ = ["SEQUENCES"]
