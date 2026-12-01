# LiteLLM OCR

This family provides CRAFT and YOLO26-Text word detection and PaddleOCR Cyrillic
recognition through the LiteLLM gateway. Connect the providers to nodes that
accept a text detector or crop text reader. All providers use the `litellm`
credential kind.

The detector services and their gateway routes belong to the gateway host
(`/opt/llm-stack` on `ai-test-ihpan`), not to this repository. The YOLO26-Text
node pins the service's model revision in `yolo_text.py`; a redeploy that changes
weights or the Ultralytics version has to change both. Current pin:
`yolo26m-text-aligned-silver` (fine-tuned medium silver checkpoint). Ultralytics is AGPL-3.0 and
runs only in that service: this package calls it over HTTP and does not import it.

Optional **Inference passes** on the node (default upright only) can add a 90°
CCW pass and a +45° CCW pass on a neutral-padded canvas. Extra passes map boxes
back to the original window before the TIFF scanner applies offsets, then
score-rank duplicates. The 45° pass sends a service-legal `scale` that keeps the
upright effective inference resolution.
