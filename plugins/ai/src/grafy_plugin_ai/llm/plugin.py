# Importing a module registers its node, so this order is the catalog's order.
from grafy_plugin_ai.llm import ocr, crop_reader, structured_extractor
from grafy_plugin_ai.llm.declaration import LLM as DECLARED

LLM = DECLARED.with_operators(ocr, crop_reader, structured_extractor)

__all__ = ["LLM"]
