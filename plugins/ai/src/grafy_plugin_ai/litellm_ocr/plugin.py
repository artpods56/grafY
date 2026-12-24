from grafy_plugin_ai.litellm_ocr import craft, paddle_recognizer, yolo_text
from grafy_plugin_ai.litellm_ocr.declaration import LITELLM_OCR as DECLARED

LITELLM_OCR = DECLARED.with_operators(craft, paddle_recognizer, yolo_text)

__all__ = ["LITELLM_OCR"]
