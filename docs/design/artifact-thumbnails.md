# Artifact thumbnails

Anything that shows a picture smaller than the stored file asks for a
thumbnail: a card plate, the fanned backs of a sequence, a spread slot, a
Library row and the Library preview tile. The route is
`GET /v1/workspaces/{ws}/artifacts/{id}/thumbnail?edge=128|256|512|1024&page=N`
and the longest side of the result is at most `edge`.

## What renders what

The route selects a renderer from the artifact type and stored content type.

- PNG, JPEG, WebP, GIF and BMP are decoded and resized in the API process
  (`features/artifacts/thumbnails/service.py`). SVG is deliberately absent: the browser
  already scales it, and the web client keeps painting its stored bytes.
- A PDF page is rasterized by the same pdfium call as the PDF previews, at the
  scale that fits `edge`, then encoded.
- A TIFF is handed to the tiler, which already reads it window by window. The
  viewer uses `/image/thumbnail` for the whole page, including its transparent
  margins. For a masked virtual raster without a window, `/thumbnail` fits the kept geometry.
  The API reads intersecting pyramid tiles, applies the normal display transforms
  and mask, then encodes one WebP.
- A virtual raster with a window has one logical preview page (`page=0`). Its descriptor supplies
  the actual TIFF page. The API scales the native rectangle onto the bounded
  whole-page overview and highlights it in WebP. It preserves transparent
  margins because fitting the mask would shift the rectangle. Server renders
  retain the source page dimensions alongside the small picture.

Anything else is 415. A raster image has only page 0.

## Cost control

- The ETag derives from the stored sha256, byte size, page, edge and
  `THUMBNAIL_RENDERER_VERSION`. A matching `If-None-Match` answers 304 before
  the source is read. Bump the renderer version when the output changes for the
  same source.
- Responses are `private, max-age=300`, not `immutable`. An inline editor
  rewrites an artifact's `sha256` under the same id, so a long max-age would
  show a stale picture; revalidation by ETag is cheap and always right.
- A process-local LRU holds rendered bytes up to a fixed budget, keyed by ETag.
  It is keyed by digest rather than workspace, which leaks nothing: the artifact
  is looked up in the caller's own workspace first, so only someone who may read
  those bytes can hit the entry. It assumes one API process
  (`require_single_api_owner`); a second process would only have a cold cache.
- Masked cards share the same cache budget. Their keys include the Workspace,
  derived raster digest, page, edge and renderer versions. The whole-page
  thumbnail has a separate ETag so it cannot substitute for a cropped card.
- TIFF window keys include the Workspace, virtual raster digest including the rectangle, derived
  raster digest, underlying page, edge, tiler renderer version and window
  renderer version. The route requires `VIEW_ARTIFACTS` and resolves the
  referenced artifacts in that Workspace before consulting the cache.
- Concurrent requests for one picture share one render, and the render finishes
  even if the request that started it disconnects. At most two sources decode at
  once.
- Sources over 64 MiB or 89 million pixels are refused with 413 rather than
  decoded.

## What stays full size

The focus view zooms and pans, so it loads the stored picture:
`plateImageUrl` in `CellArtifactCard.tsx` swaps the thumbnail for the content
URL (or the PDF page raster) for a single artifact. A sequence's focused pages
use `ArtifactStackItem.imageUrl`, the stored picture, while its spread slots use
`thumbnailUrl`. A card's size is derived from the image's aspect ratio only, so
sizing does not depend on which of the two it measured.

`GET .../content` now answers with the stored digest as an ETag and
`Cache-Control: private, no-cache`, so a repeat load is a 304. It only does so
when the response is the stored bytes; table and GeoJSON-collection content is
derived from them and carries no validator.

## Not here

Thumbnails are not persisted. If decode cost shows up, the next step is to write
the rendered WebP next to the source in object storage, keyed by the same
digest; that adds a lifecycle (deletion, export, backfill) the in-process cache
avoids.
