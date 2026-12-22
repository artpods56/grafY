# 0036. TIFF windows are artifacts

Accepted

A scan area can be selected once, split, and reused by several detectors.
Storing it in detector configuration made each detector repeat the selection.
Passing a text result with an empty region list made an unscanned area
indistinguishable from a scan that found no text.

The builtin image family owns one lazy raster contract, `image.virtual_raster@1`.
It stores a root TIFF reference, ordered pixel filters, spatial mask references
and an optional native pixel window. An absent or null window leaves the page
open to the consumer. Older full-page descriptors remain valid. A window
does not crop the stored image or change the page coordinate system.

A window’s picture shows its frame, the intersection with the visible page
extent. Coordinates stay in native page pixels. Three canvas rules follow.
A settled output shows the crop with a locator. Visible cards may read the
descriptor and page info without mounting a viewer. In the editor, dragging
inside moves the area, dragging outside draws another, and dragging inside
with all edges off screen pans the scan.

Preprocess image and Mask raster append their operation while retaining the
window. Select area fixes a page and rectangle. A second selection uses the
parent page and must fit inside the parent rectangle. Whole area preserves
the parent. Split TIFF into windows returns an ordered sequence of virtual
rasters with the same root, filters and masks. Pick one can feed any of these
steps. Map layers retain the raster reference and georeferencing.

Split and Detect text v2 default to page zero for an unbounded input. Read
limits belong to the consumer. Detection records the native rectangle in
the existing text regions schema. Only filters or masks warrant a separate
raster reference there, so selecting pixels alone never offers a redundant
preprocessed recognition source. Stored results with unregistered artifact
types retain their original JSON for inspection.

Only three retired OCR versions carry the Legacy badge on their cards.
They are `ocr.detect_tiff_text@1`, `ocr.split_tiff_windows@1` and
`ocr.detect_tiff_text_in_windows@1`. Saved Graphs can still run them.
Catalog visibility is independent of retirement. Review creates unlisted
correction steps, and Workspace pack settings can hide current operators.
Discovery offers the new contracts. An unpinned reference with multiple
versions requires exactly one visible candidate.
