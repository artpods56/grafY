# 0036. TIFF windows are artifacts

Accepted

A scan area can be selected once, split, and reused by several detectors.
Storing it in detector configuration made each detector repeat the selection.
Passing a text result with an empty region list made an unscanned area
indistinguishable from a scan that found no text.

The builtin image family owns `image.tiff_window@1`. Its inline descriptor
references the root TIFF and, when applicable, the virtual raster that supplies
the pixels. Both share the root page's coordinate system. Selection and
splitting preserve these references and never copy the pixels. Consumers
reject a mismatched root or an out-of-bounds rectangle. Read limits belong
to the operation that reads the pixels.

Select area accepts a TIFF, a virtual raster or a window. A window fixes the
page and bounds of the next selection. Whole area preserves that rectangle.
A smaller selection uses absolute page coordinates and must fit inside it.
This lets a Graph pick a split window and refine it without losing the root
TIFF or changing the coordinate system.

Split TIFF into windows and Detect text v2 accept a window or use the entire
first page of a TIFF or virtual raster. Select area chooses another page or
a smaller rectangle. Detection can map over the splitter's ordered windows.
The TIFF text regions schema stays the same, so recognition and evaluation
need no migration.

The three legacy operators remain executable by version. Cards for operators
hidden from the catalog show a Legacy badge. Discovery offers the new contracts.
An unpinned reference with multiple versions requires exactly one visible
candidate.
