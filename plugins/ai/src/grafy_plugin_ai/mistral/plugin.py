from grafy_plugin_ai.mistral import ocr
from grafy_plugin_ai.mistral.declaration import MISTRAL as DECLARED

MISTRAL = DECLARED.with_operators(ocr)

__all__ = ["MISTRAL"]
