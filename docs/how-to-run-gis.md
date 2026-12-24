# View an uploaded TIFF on a map

1. Start Grafy with the tiler enabled. For native development, follow
   [the local setup](how-to-run-local.md).
2. Upload a georeferenced TIFF to the Library in your Workspace.
3. Open the TIFF and select **Show map**. Confirm the map frames the raster and
   the tile requests succeed. The tiler renders from the uploaded file.
4. To use the TIFF in a Graph, connect the `file.tiff` artifact to **Compose
   map**. Run the Graph and open the resulting map. To set its opacity, zoom
   range or title, put a **Raster map layer** in between.
5. To join several sheets, connect them to **Raster mosaic layer** in
   bottom-to-top order. Sheets can be TIFFs or masked or preprocessed rasters.
   Check the overlap and transparent edges.
6. To draw points, lines or areas over the scan, turn a table with a WKT column,
   or with longitude and latitude columns, into features with **Table to geo
   features**. Connect them to **Compose map** after the raster: layers are drawn
   bottom to top. To style them, put a **Vector map layer** in between. Run it, and
   click a feature to see its properties. The map fetches each collection whole
   as GeoJSON, so one larger than 16 MiB is refused with 413.

The retired **Import raster scan** operator produces no artifact any more, so a
saved Graph that used it fails with an unknown operator until its raster is
reconnected: wire the uploaded `file.tiff` straight into the layer that consumed
the scan. Artifacts a past run produced stay in the Library and download
normally; opening one as a map does not work, because its stored tile pyramid is
no longer read.

Run `uv run pytest -c pytest.ini plugins/gis/tests/unit/test_gis_plugin.py` to check the GIS
artifact and node contracts.
