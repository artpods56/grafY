# Grafy GIS family

Installed application family for GIS imports, layers, and map documents. Its
stable identifier is `external.gis`.

Install the Python workspace with `uv sync`. The GIS family uses stored TIFFs
directly in map layers. The tiler renders their map tiles on demand.

Run `uv run pytest tests/unit/plugins/test_gis_plugin.py` from the repository
root to check the raster and vector contracts.
See [the GIS smoke procedure](../../docs/how-to-run-gis.md) for the application
and artifact-viewing checks.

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
