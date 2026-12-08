# PDF page previews

A stored `file.pdf@1` artifact renders on its canvas card as a sequence of page
rasters. The stored row is read, never retyped (ADR 0024); PDF previews are a
read-only rendering, the document analog of the TIFF tile proxy
(`docs/design/tiff-on-demand-tiles.md`).

This document records where the rendering happens and the constraints the
routes and the card viewer must keep.

## Why the API renders, not the tiler

The tiler exists for geo rasters: rasterio, GDAL, deep-zoom pyramids, a tile
cache, and its own container image. A PDF is not a geo raster. Rasterizing a
page is one `pypdfium2` call on bytes the API already reads, so the work stays
in the API process and no tiler image rebuild is part of a PDF preview.

The TIFF doc's URL rule still holds here: these URLs are the contract, the
backend behind them may change. If a PDF ever needs deep-zoom, the page routes
can move behind the tiler the way TIFF tiles did, without a web change.

## Shape

1. The browser calls
   `/v1/workspaces/{ws}/artifacts/{id}/pdf/{info,pages/{page}}` on the API.
   `info` answers `{page_count}`; `pages/{n}` answers one PNG raster of that
   page. Pages are 0-based, the same convention as the TIFF `page` parameter.
2. Both routes require `VIEW_ARTIFACTS` and scope the artifact to the
   Workspace. The stored row is loaded through the unit of work; the bytes
   come from object storage. Nothing is written.
3. The ETag derives from the artifact's sha256, byte size, page, operation,
   and `PDF_PREVIEW_RENDERER_VERSION`. The renderer version must change when
   rendering configuration changes the output; old pages then stop matching.
4. A conditional request whose `If-None-Match` matches answers 304 without
   reading the source bytes.
5. Limits mirror the TIFF routes: at most 1024 pages, sources over 64 MiB are
   refused with 413, and the raster renders at 2.0 scale (144 dpi) capped at a
   2400 px long edge.

## The card reuses the raster sequence viewer

`file.pdf@1` declares the `pdf` preview kind, so a dropped PDF renders its
first page through `ImageCardPreview` (auto-fitting the page aspect ratio and
using the zoom/pan viewport in focus view). The card plate and the stacked
backs show thumbnails of the pages (`docs/design/artifact-thumbnails.md`); the
focus view loads the full page rasters from the routes above. When `/pdf/info`
reports more than one page, the card presents the remaining pages through the
same stacked backs
(`ArtifactStackBacks`) and in-place spread (`CellArtifactSequenceSpread`) used
for sequences of raster artifacts, and the focus view adds page stepping beside
its zoom controls.

Because pages are a read-only projection of a single artifact rather than an
`ArtifactRefSequence`, the card keeps single-artifact actions (download, save
to Library) and disables sequence-mutating gestures (reorder, extract, remove,
ungroup, external card insertion). A failed `/pdf/info` load shows a readable
message with a retry control rather than an empty plate.

A PDF page is not an `image.raster@1` artifact: no conversion runs, nothing is
persisted, and OCR still takes the `file.pdf@1` artifact through its
`RasterImage | PdfFile` port. Only the display rasterizes.
