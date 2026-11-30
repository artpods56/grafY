# LiteLLM OCR

This family provides CRAFT and YOLO26-Text word detection and PaddleOCR Cyrillic
recognition through the LiteLLM gateway. Connect the providers to nodes that
accept a text detector or crop text reader. All providers use the `litellm`
credential kind.

The detector services and their gateway routes belong to the gateway host
(`/opt/llm-stack` on `ai-test-ihpan`), not to this repository. The YOLO26-Text
node pins the service's model revision in `yolo_text.py`; a redeploy that changes
weights or the Ultralytics version has to change both. Ultralytics is AGPL-3.0 and
runs only in that service: this package calls it over HTTP and does not import it.
