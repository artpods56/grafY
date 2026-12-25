# 0038. Clean break from old documents, operators and URLs

Accepted. Amends ADR [0017](0017-plugins-are-application-code-in-process.md),
[0030](0030-unified-tiling-stage-and-pane-shell.md),
[0032](0032-live-invocation-from-views.md) and
[0036](0036-tiff-windows-are-artifacts.md). Amended by
ADR [0040](0040-graph-ports-are-derived.md), which removes `graph.input` and
`graph.output` and adds `0015_derived_graph_ports` as a third one-time rewrite.

Every deployment runs one API and one web client, released together. Code that
read older documents, accepted older clients or kept older addresses alive had no
remaining user outside our own stored data, and each path was a second behaviour
to test. We migrate the stored data once and delete the readers.

## What goes

- **Operators.** `ocr.detect_tiff_text@1`, `ocr.split_tiff_windows@1`,
  `ocr.detect_tiff_text_in_windows@1` and `gis.map.compose@1`. A saved Graph that
  uses one opens with an unsupported node and must be rewired to the `@2`
  operator. The Legacy badge and the write-back from a scan card to detector
  settings go with them.
- **Artifact readers.** `geo.place_candidates@1`, `table.data@1` stored inline,
  and table manifests in the `notarius.table.chunked-json.v1` format.
- **Document inference.** A named graph holds the cards in `member_ids` and
  nothing else. A schema field accepts null only when `nullable` is true. An LLM
  node's endpoint comes from its credential, never from a saved `base_url`. A
  presentation replacement must send `views`.
- **Old Project exports.** An export now carries `format_version` 3, and import
  refuses versions 1 and 2. Version 1 files hold documents from before this ADR
  and version 2 files hold `presentation.viewers`. No migration reaches either.
  Export the Project again after the upgrade.
- **Errors.** The web client and the SDK read the flat Problem Details body of
  ADR 0037. A failed Run without a code reads as `internal`; its raw message is
  shown only under Technical details.
- **Addresses.** `/graphs`, `/admin/feedback`, `/workspaces/{slug}/settings`,
  `/workspaces/{slug}/library` and `?focus=` no longer resolve.
- **Names.** The `external.` prefix leaves the slugs `gis`, `map_toponyms`, `llm`,
  `mistral`, `reducto` and `litellm_ocr`. No table or document stores a family
  slug, so this needs no migration. `LegacyNodeFunction` is `PureNodeFunction`,
  because a node function without a context is a current contract. The deprecated
  API type aliases, the geo style DTOs that copied Core's styles, the loose
  `TiffPixelWindow`, the single-card drag type and the callback fallbacks in Stage
  and the table column picker are deleted.
- **Configuration.** `GRAFY_CATALOG_CONFIG` rejects every identifier the catalog
  does not hold, including a disabled `label_studio`.

## Checkpoints are rewritten once

Checkpoints are append-only. Three migrations make a one-time exception and
rewrite `project_heads.document` and `project_checkpoints.document` in place.

Dropping the restore points would lose people's history, and keeping them as they
were would keep the old readers. No rewrite adds a revision.
`0013_explicit_document_fields` writes the nullability that an unset field stood for and
removes the ignored `base_url`. A section without a member list becomes an empty
named graph (`member_ids: []`) in its old place, because the migration does not
guess members from positions. People add the cards back in the Graphs panel.

Downgrading 0013 rewrites the same two columns once more. The previous models refuse a
member list on anything but a section, even an empty one, so the downgrade removes
`member_ids` from every other annotation. Sections keep theirs, and the explicit
`nullable` values and the missing `base_url` stay, because the previous models
accept them. The downgrade makes the documents readable to the previous release.
Only the backup restores the original checkpoints. These exceptions set no
precedent for editing checkpoints in place.

`0014_presentation_cards` stores canvas cards in `presentation.cards`. Links
address a `target_card_id` and bindings also carry a `source_card_id`. The
migration assigns ID prefixes by record type (`card-`, `card-link-` and
`card-binding-`) because the suffix of a card ID can look like a link ID.
It updates references in origins, Agent context, named graph membership and
saved View panes. The only card ID outside a Project document lives in
`feedback_reports.element.canvas_item_id`, which changes with the picked card.
If a renamed ID is already taken in the same Graph, the migration stops with an
error that names the Project, the Graph and the ID.

Downgrading 0014 reverses these renames in Project documents. A feedback report
does not record what kind of item it points at, so the downgrade also renames a
picked node whose own ID starts with `card-`.

The matching client sends `move_cards` with a `card_id` for each position. The
Project room protocol is version 2, so a tab from the previous release stops and
asks for a reload. A bookmarked Stage address (`?pane=card:<id>`) with a card ID
from before 0014 no longer resolves, because no migration reaches a URL.

`0015_derived_graph_ports` removes the `graph.input` and `graph.output` boundary
nodes that declared a callable Graph's interface by hand (ADR 0040) and rewrites
every reference to their public names to the derived name of the inner port that
replaces it. The naming rule is frozen in the migration, which works on raw JSON
and imports no live model. Where no inner port replaces a public name — a
pass-through, an output also read inside, a partly fed list — the reference is
kept under `name@boundary-node-id`; that node no longer exists, so the name
matches no real port and the call site reports it instead of reading another
port. Downgrading changes nothing in the documents: a document without boundary
nodes is valid in the previous release, though its callable Graphs have no ports
there. Only the backup restores the originals.

## What stays

These look like compatibility code and are not removed:

- **Vault credential AAD** (`scope="shared"`, `owner_user_id=None`). It is
  authenticated data. Changing it makes every sealed credential unreadable.
- **The cross-Workspace object reference guard.** It is an access check.
- **`sequence.apply_corrections` and `value.apply_correction`.** They are
  `listed=False` because Review creates them, not because they are retired.
- **`raster_scan` and `GeoFeatureCollectionPayload`.** The first names the source
  of a raster map layer in stored `geo.map_layer` payloads. The second is the base
  that current feature collections are read through.
- **`graph.input` and `graph.output`.** Removed by ADR 0040: a Graph's ports are
  the ports its steps leave open, and `0015_derived_graph_ports` rewrites stored
  documents once.
- **`@2` operator versions.** They are never renumbered to `@1`: a version names
  one contract forever, and saved Graphs and results already record it.
- **`SHARED_COLUMNS`.** A View session shares candidates as plain rows without a
  table schema, so the pane needs fixed columns for them.
- **Origins without `source_card_ids`, named-result rebinding and upload-key
  sanitization.** They handle states that current documents and uploads reach.

## Consequences

Results are keyed by implementation identity (ADR 0020). Removing four operators
and editing shared modules changes the digests of 40 plugin operators (8 AI, 15
GIS, 17 map toponyms) and 15 workbench operators (`eval`, `extract`, `ocr`,
`schema`, `table.extract_from_markdown` and `text.input`). Their results go stale
once and are recomputed on the next Run, including paid provider calls that
ProviderCache does not hold. The other 19 keep their results.

Old code cannot read the new documents safely and new code cannot read the old
ones, so the release is not rolling:

1. Remove retired entries such as `label_studio` from `GRAFY_CATALOG_CONFIG`.
2. While the previous release still runs, look for tables only it can read: rows
   stored inline and `notarius.*` manifests.

   ```sql
   SELECT workspace_id, id
   FROM artifact_objects
   WHERE artifact_type = 'table.data' AND schema_version = 1
     AND (object_key IS NULL
          OR metadata ->> 'storage_format'
             IS DISTINCT FROM 'grafy.table.chunked-json.v1');
   ```

   No rows means nothing is lost. Otherwise download the tables worth keeping
   as CSV first, because no migration converts them.
3. Stop the API.
4. Back up PostgreSQL. The backup is the only way back to the original
   checkpoints.
5. Run `just db-upgrade`.
6. Start the API and the web client of the same release.
7. Ask people to reload open tabs. A tab from the previous release stops
   synchronizing and shows the banner that asks for a reload.

`deploy-production.sh` does steps 3 to 6 in this order.
