from grafy_plugin_ai.litellm_ocr import (
    craft,
    paddle_recognizer,
    yolo_text,
)
from grafy_plugin_ai.litellm_ocr.declaration import LITELLM_OCR

# Importing the node modules registers their operators.
_ = (
    craft,
    paddle_recognizer,
    yolo_text,
)

__all__ = ["LITELLM_OCR"]
