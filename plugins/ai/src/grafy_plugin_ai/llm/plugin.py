from grafy_plugin_ai.llm import crop_reader, ocr, structured_extractor
from grafy_plugin_ai.llm.declaration import LLM as DECLARED

LLM = DECLARED.with_operators(crop_reader, ocr, structured_extractor)

__all__ = ["LLM"]
