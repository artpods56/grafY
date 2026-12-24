# Grafy GIS family

Installed application family for GIS imports, layers, and map documents. Its
stable identifier is `external.gis`.

Install the Python workspace with `uv sync`. The GIS family uses stored TIFFs
directly in map layers. The tiler renders their map tiles on demand.

Run `uv run pytest -c pytest.ini plugins/gis/tests` from the repository root to
check the family.
See [the GIS smoke procedure](../../docs/how-to-run-gis.md) for the application
and artifact-viewing checks.

## Where things are

Paths are relative to `src/grafy_plugin_gis/`.

| Module | Operators |
| --- | --- |
| `features/` | `gis.table.to_features`, `gis.features.to_table`, `gis.geojson.parse`, `gis.wfs.import` |
| `maps/` | `gis.map.vector_layer`, `gis.map.raster_layer`, `gis.map.raster_mosaic`, `gis.map.wms_layer`, `gis.map.compose` |
| `raster/` | `gis.raster.mask` and the mask compiler |
| `join/` | `gis.spatial_join` |
| `lookup/` | `gis.geonames.lookup`, `gis.sgkp.lookup` |
| `evaluation/` | `eval.geo_points`, `eval.scorer.geo_distance` |

`declaration.py` owns the `Plugin` and its artifact types, and `plugin.py` lists the
operator modules. See
[node family development](../../docs/design/plugin-development.md) for the rules.

## Table to geo features

`gis.table.to_features@1` makes one feature per row. **Geometry mode** says where the
geometry comes from:

- `wkt` (default): one WKT text column. The source CRS is required.
- `lon_lat`: two numeric columns, `longitude` and `latitude` unless you pick others. An
  empty CRS means `EPSG:4326`. With a projected CRS they hold easting and northing. Both
  columns stay in the feature properties.

A row without a geometry, or missing either coordinate, becomes a feature with a null
geometry. A malformed value, or a result outside WGS84, fails the run.

## Maps

`gis.map.compose@2` takes its layers on ordered plugs and draws them bottom to top. A plug
accepts a map layer, a feature collection, a georeferenced TIFF, a virtual raster, or an
ordered list of one of these. Anything but a map layer is drawn with the default style, so
add a layer node only to change the style. Connecting one artifact twice fails the run, and
a raster without georeferencing fails the whole map.

Version 1 takes a single ordered list of map layers. It is unlisted and stays registered
for saved Graphs.

`gis.map.raster_mosaic@1` stacks up to 64 georeferenced TIFFs or virtual rasters into one
layer. Masked-out areas are transparent and show the sheets below; the mask's fill color is
not drawn.

## Spatial join

`gis.spatial_join@1` takes a table of reference points in WGS84 decimal degrees and joins
it to candidates, either a table or a feature collection. The default `radius` mode joins
points to points, so feature candidates must be Points.
For tables, select longitude and latitude for each input. For GeoNames results use
`lon` and `lat`, and for georeferenced OCR use `longitude` and `latitude`.
Each reference row produces all candidate pairs within the inclusive radius
(default 5 km), sorted by geodesic distance and then candidate input order.
The join retains reference columns, adds `join_distance_km` and prefixes
candidate columns with `candidate_`. Change the prefix or distance column ID
to resolve name collisions. Row lineage links each pair to both input rows.

In `point_in_polygon` mode, connect Polygon or MultiPolygon features to candidates,
or a table such as the output of `gis.features.to_table`, and select its WGS84 WKT
column (default `geometry_wkt`).
Split polygons crossing the antimeridian before joining. The planar test
includes polygon boundaries and excludes hole interiors. Shared borders
and overlaps return every covering row in input order. Null geometries
are skipped. Invalid, empty or non-polygon geometries fail the run.
This mode omits the distance column and retains prefixed candidate fields.
**Boundary tolerance** (0–100 m, default 0) also accepts a point that lies outside a
polygon but within that distance of its boundary.

Feature properties become the candidate columns, and features with a null geometry are
skipped. The radius is at most 1,000 km. A join that would exceed **Maximum output rows**
(default 100,000, at most 1,000,000) fails instead of truncating.

A missing coordinate cannot match. By default an unmatched reference produces
one row with null distance and candidate fields. Disable **Keep unmatched
reference rows** for an inner join. Malformed coordinates fail the run.
A nearby text label can refer to another settlement. Check the original map
before treating distance as evidence of identity.

## Look up place in GeoNames

`gis.geonames.lookup@1` asks GeoNames which places match a name.

Inputs are `name` (`scalar.text@1`) and an optional `near` point
(`geo.point@1`). The output is a `table.data@1` with one row per place, so
`table.*` and GIS steps can take it. Its columns, in order:

| Column | Type | Value |
| --- | --- | --- |
| `id` | text | `geonames:<GeoNames id>` |
| `label` | text | Place name |
| `lon`, `lat` | number | WGS84 coordinates |
| `distance_km` | number | Distance from `near`; empty without it |
| `matched_by` | text | `name`, `near` or `both` |
| `detail` | text | One readable line about the place |
| `source` | text | `GeoNames` |
| `country_code`, `admin1` | text | Country and first-order region |
| `feature_class`, `feature_code` | text | GeoNames feature classification |
| `population` | integer | As GeoNames reports it |

Stored `geo.place_candidates@1` artifacts from earlier lookups stay readable.

It calls `https://secure.geonames.org` only:

- `searchJSON` with the name. With `near`, the search is limited to a box around
  the point that reaches `radius_km` each way, because GeoNames search takes no
  centre and radius. The box stops at the antimeridian instead of wrapping.
- With `near`, also `findNearbyPlaceNameJSON`, which returns the populated places
  within `radius_km` of the point whatever they are called.

The two answers are merged by GeoNames id. Places found by both come first,
then other name matches, then places only the point found.

The node needs a GeoNames username as its `username` secret. The account is free,
and web services must be enabled in the account settings.

GeoNames counts credits against the account: `searchJSON` costs 1 per call and
`findNearbyPlaceNameJSON` costs 3, so a lookup with a point costs 4. Results are
cached for the same inputs and settings.
