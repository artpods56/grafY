from grafy_workbench.ocr import nodes
from grafy_workbench.ocr.declaration import OCR as DECLARED


OCR = DECLARED.with_operators(nodes)

__all__ = ["OCR"]
