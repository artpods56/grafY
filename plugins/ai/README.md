# Grafy AI provider families

One distribution, `grafy-plugin-ai`, holds four node families. Each has its own `Plugin`
declaration and slug, and `apps/api/src/grafy_api/bootstrap/families.py` registers each one
in-process.

- One provider subpackage never imports another.
- A provider's third-party dependencies go in the extra named after its subpackage, with `_`
  written as `-`. The names matter: implementation identity reads them, so that upgrading one
  provider's SDK does not make another provider's results stale (ADR 0020).

Run the tests from the repository root with
`uv run pytest -c pytest.ini plugins/ai/tests`.

## LLM

Slug `llm`. OpenAI-compatible chat completion: Document OCR, crop reading and
structured extraction providers.

## Mistral

Slug `mistral`. The Mistral OCR API through the official `mistralai` 3.1 client.

### Using OCR

`mistral.ocr.provider@1` (Mistral OCR) provides the engine for Document OCR
(`ocr.read_document@1`). Set the provider's write-only `api_key` secret and
connect a raster image or PDF to Document OCR. Mistral sends the image or PDF as a data URL to
`https://api.mistral.ai/v1/ocr` using model `mistral-ocr-latest`.

The six settings are:

- `table_format`: `markdown`, `html`, or unset. Extracted tables are inserted into
  page Markdown in place of their table links.
- `extract_header`: move headers out of page Markdown, default false.
- `extract_footer`: move footers out of page Markdown, default false.
- `confidence_scores_granularity`: `block`, `page`, or unset. Scores populate the
  matching columns in `blocks`; unavailable scores are null.
- `timeout_ms`: request timeout, 1,000–900,000 milliseconds, default 120,000.
- `max_retries`: additional attempts, 0–5, default 0. Enabling retries can repeat
  a billable request. Retries cover connection failures, timeouts, and HTTP 408,
  429, 500, 502, 503, and 504. Redirects are disabled; cancellation propagates.

With this engine, Document OCR can produce three single-value outputs:

- `markdown`, `text.markdown@1`: page Markdown joined in order with blank lines.
  Table placeholders are replaced with table content; image links stay intact.
- `blocks`, `table.data@1`: one row per returned block. Columns are `page`,
  `index`, `kind`, `x0`, `y0`, `x1`, `y1`, `text`, `ref`, `confidence`,
  `min_confidence`, and `page_confidence`. Coordinates are page pixels, clamped
  to non-negative and ordered top-left, matching `regions`; block indexes start
  at zero within each page. Pages without blocks contribute no rows.
- `regions`, `image.regions@1`: one region set covering every page. `pages`
  declares each page's index and pixel dimensions; each box carries its `page`,
  kind, and label. Missing pixel dimensions fail the request with page context.

The request includes content blocks and sets `include_image_base64=false`.
Annotations are not supported in this release. Removed settings in older saved configs are ignored;
other unknown settings are rejected.

### Drawing boxes

For one image, connect OCR `regions` directly to Image → Draw regions and
connect the source raster to its `image` input. Set `page` for a document page;
boxes scale from that page's dimensions to the raster. No node produces PDF
page rasters yet.

For figures, connect the source raster and OCR `regions` to Image → Crop regions
with `kinds=image`. Crop regions returns a sequence and cannot itself be mapped.

### Upgrading the SDK

When upgrading the SDK, verify serialized requests through its HTTP transport
and conversion of responses into the three outputs. The SDK distinguishes omitted
fields from null. Chat, embeddings, uploads, and other endpoints are outside this
release.

## Reducto

Slug `reducto`. The Reducto Parse API through the official `reductoai` 0.26 async
client.

### Using OCR

`reducto.ocr.provider@1` (Reducto) provides the engine for Document OCR
(`ocr.read_document@1`). Set the provider's write-only `api_key` secret and
connect a raster image or PDF to Document OCR. Reducto uploads the file and calls `POST /parse`. It accepts PDF, BMP, JPEG,
PNG, TIFF, and WebP files up to 50,000,000 bytes.

Settings: `model` (`r-1` or `r-1-mini`), `page_start`, `page_end`, `table_format`
(`md` or `html`), and `timeout_s` (10–900, default 300). Requests are never retried,
because a retry can bill a document twice.

With this engine, Document OCR can produce:

- `markdown`, `text.markdown@1`: chunk content joined with a blank line.
- `blocks`, `table.data@1`: one row per block, with columns `index`, `page`,
  `original_page`, `kind`, `text`, `confidence`, `parse_confidence`, `left`, `top`,
  `width`, `height`. Coordinates are Reducto's page-normalized values, unclamped.

Reducto provides Markdown and blocks. Its result has no page pixel dimensions for region boxes.

### What the provider keeps

This node does not delete uploads or jobs. Reducto removes them under its retention
policy: its documentation states 12 hours, with one page stating 24 hours for
Growth tier and above. Confirm the window for your account before sending documents
that must not stay there.

### Egress

Every request this node makes goes through the pinned egress guard with redirects
off. Large results arrive as a presigned URL on Reducto's storage, so the node
declares dynamic destinations and downloads them over HTTPS, without the API key,
up to 64,000,000 bytes.

## LiteLLM OCR

Slug `litellm_ocr`. CRAFT, MapText and YOLO26-Text word detection and PaddleOCR Cyrillic
recognition through the LiteLLM gateway. Connect the providers to nodes that
accept a text detector or crop text reader. All providers use the `litellm`
credential kind.

Connect **MapText text detector** (`ocr.maptext_provider@1`) to **Detect text**
using a LiteLLM credential scoped to `POST /v1/ocr/maptext/detect`. The IHPAN
service runs MapTextPipeline ViTAEv2-S with Rumsey weights for non-commercial
research. It returns scored polygons in the input window's pixel coordinates.
Recognition is a separate step. The service and `maptext.py` pin the same
weights digest and inference revision.

The defaults are a 0.4 minimum score, a 1536 px long edge and 2% histogram
clipping for detection only. Turn off Auto contrast to evaluate a raster's
own preprocessing. Use **Single crop** to reproduce a 1000 × 1000 window,
or **Automatic** for large TIFFs. Each request accepts a single PNG up to
4 MiB, 4096 px per side and 4,194,304 pixels total.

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
