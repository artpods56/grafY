from grafy_plugin_ai.reducto import ocr
from grafy_plugin_ai.reducto.declaration import REDUCTO as DECLARED

REDUCTO = DECLARED.with_operators(ocr)

__all__ = ["REDUCTO"]
