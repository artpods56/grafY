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

New graphs connect Select area to Detect text directly, or map detection over
the splitter's ordered windows. Detection still writes the existing TIFF text
regions schema, so recognition and evaluation need no migration. The three
legacy operators remain executable by version. Discovery offers the new
contracts, and an unpinned reference with multiple versions requires exactly
one visible candidate.
