# Grafy GIS family

Installed application family for GIS imports, layers, and map documents. Its
stable identifier is `external.gis`.

Install the Python workspace with `uv sync`. The GIS family uses stored TIFFs
directly in map layers. The tiler renders their map tiles on demand.

Run `uv run pytest tests/unit/plugins/test_gis_plugin.py` from the repository
root to check the raster and vector contracts.
See [the GIS smoke procedure](../../docs/how-to-run-gis.md) for the application
and artifact-viewing checks.

## Spatial join

`gis.spatial_join@1` takes reference points and a candidate table in WGS84
decimal degrees. The default `radius` mode joins two point tables.
Select longitude and latitude for each input. For GeoNames results use
`lon` and `lat`, and for georeferenced OCR use `longitude` and `latitude`.
Each reference row produces all candidate pairs within the inclusive radius
(default 5 km), sorted by geodesic distance and then candidate input order.
The join retains reference columns, adds `join_distance_km` and prefixes
candidate columns with `candidate_`. Change the prefix or distance column ID
to resolve name collisions. Row lineage links each pair to both input rows.

In `point_in_polygon` mode, connect the output of `gis.features.to_table`
to candidates and select the WGS84 WKT column (default `geometry_wkt`).
Split polygons crossing the antimeridian before joining. The planar test
includes polygon boundaries and excludes hole interiors. Shared borders
and overlaps return every covering row in input order. Null geometries
are skipped. Invalid, empty or non-polygon geometries fail the run.
This mode omits the distance column and retains prefixed candidate fields.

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
