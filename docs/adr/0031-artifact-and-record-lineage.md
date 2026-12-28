# ADR 0031: Artifact and Record Lineage for Composable Stage Views

- **Status:** Accepted
- **Related:** [ADR 0020](0020-projects-hold-graphs-and-results-belong-to-nodes.md)
  (results belong to nodes), [ADR 0028](0028-corrections-are-a-step.md)
  (corrections are a step), [ADR 0030](0030-unified-tiling-stage-and-pane-shell.md)
  (unified tiling Stage and PaneShell), `CONTEXT.md` (Artifact, Selection link,
  Record lineage, Stage), `libs/core/src/grafy_core/artifacts/lineage.py`,
  `apps/api/src/grafy_api/artifacts/lineage.py`

## Context

`ArtifactValues.write` already records artifact-level provenance in
`artifact.metadata["provenance"]` (`input_name -> [{artifact_id, artifact_type,
schema_version, projection_path, conversion_keys}]`). That answers which input
artifacts produced an output artifact, but not which **individual items** (table
rows, map features, OCR text regions) came from which upstream items.

Without backend record lineage, Stage faces two structural failures on real
production graphs (for example, matching a 150-row historical register against
7,569 OCR map labels, applying human decisions, converting to geo features, and
composing a map):

1. **Fragile frontend linking.** Manual selection links require drawing dashed
   wires on Canvas and break whenever display names collide (such as multiple
   settlements named `Городище`). Frontend graph-topology heuristics that link
   only a direct `gis.table.to_features` step by raw row index break as soon as
   any intermediate transform (`table.match_places`, `table.apply_decisions`,
   `table.concat`, filtering, sorting, or extraction) sits between the table and
   the map — and cannot trace back from a match to its source register row or
   OCR region.
2. **Blind Split window.** Clicking Split in Stage opens the next arbitrary
   unopened output from a flat list of every step in the graph, rather than
   offering the artifacts and tools genuinely related to the active pane.

## Decision

1. **Record lineage is an immutable, content-addressed sidecar blob.**
   Record-level lineage never mutates user data (no hidden columns in
   `table.data@1`, no synthetic properties in `geo.feature_collection@1`) and
   requires no relational schema migration.

   When an operator produces an artifact whose items derive from input items,
   it registers port-relative lineage on `NodeExecutionContext` via
   `context.record_lineage(output_port=..., output_kind=..., mappings=...)`.
   Operators name only input port names and item locators — never artifact UUIDs
   or storage paths.

   During persistence (`OutputPersister` and `ArtifactValues.write`), the
   runtime resolves each `(input_port, input_index)` against
   `MaterializationProvenance.refs_by_input`, builds a validated
   `RecordLineageDocument`, writes it content-addressed to `FileStoragePort`
   under `workspaces/{workspace_id}/artifacts/lineage/{sha256}.json`, and stores
   a small descriptor in `artifact.metadata["record_lineage"]`:

   - `format`: `"grafy.record-lineage.v1"`
   - `bucket`, `object_key`, `byte_size`, `sha256`
   - `output_kind`: `"row" | "feature" | "region" | "page" | "item"`
   - `source_artifact_ids`: deduplicated list of upstream artifact UUID strings

2. **Compact structural + explicit mappings.**
   `RecordLineageDocument` supports two mapping forms so large 1:1 transforms
   stay O(1) in size while arbitrary joins, filters, groups, and explosions stay
   exact:

   - `identity`: maps `count` contiguous output indices `[output_offset .. output_offset + count)`
     1:1 to `source[source_index]` indices `[source_offset .. source_offset + count)`.
     A 100,000-row `gis.table.to_features` or `table.concat` slice takes ~150 bytes.
   - `explicit`: lists exact `(output_locator, source_index, source_locator)`
     triples (each locator an `int` index or `str` id) with an optional semantic
     `role` (e.g., `"reference"`, `"candidate"`, `"decision"`), supporting 1:1,
     N:1, 1:N, and M:N derivations (`table.match_places`, `table.apply_decisions`,
     `extract.from_table`, `ocr.places_table`, `ocr.collect_map_places`).

3. **Workspace-scoped Lineage Query Service and API.**
   `ArtifactLineageService` (`apps/api/src/grafy_api/features/artifacts/lineage/service.py`)
   exposes two workspace-scoped endpoints gated by `VIEW_ARTIFACTS`:

   - `POST /workspaces/{workspace_id}/artifacts/lineage/resolve`: given a source
     artifact, selected item locators, target artifact ids, and the graph's
     current artifact ids (bounding downstream discovery to the active graph),
     builds the in-memory artifact lineage DAG (unpacking `geo.map_document` and
     `geo.map_layer` into their vector/raster source artifacts) and propagates
     selected items across multiple hops upstream, downstream, and across
     shared ancestors (siblings) and through declared record links.
     Targets without record lineage
     report `status: "artifact_only"` or `"unrelated"` honestly — never
     guessing by label or position.
   - `POST /workspaces/{workspace_id}/artifacts/lineage/related`: given an active
     artifact and candidate graph artifact ids, returns related artifacts ranked
     by hop distance, relationship (`downstream`, `upstream`, `sibling`, `linked`), whether
     record-level lineage exists, and semantic roles.

   A shared result only allows traversal from one input to another when
   the producing operator registers `relation=True` on its record lineage.
   The optional flag lives in the sidecar. Its absence keeps the original
   behavior for every existing artifact. An ordinary join, aggregate or
   Python program cannot create that shortcut by labeling a mapping's role.
   This prevents a group total from making every contributor a match for
   every other contributor.

   Crossing a pair table uses two hops. The resolver combines matches from
   equal-length routes and bounds chains by the request's hop limit. A complete
   directed derivation takes priority. Between routes through a common ancestor
   and through record links, the shorter complete route wins, with explicit
   links taking precedence on a tie. A link can fill an artifact-only gap.
   Callers must include pair tables among the graph or candidate artifact IDs,
   since closing the two inputs over their ancestors cannot discover a child.

4. **Stage builds on backend lineage, not frontend topology guesses.**
   - **Brushing and linking** across Stage panes resolves selections through
     `/artifacts/lineage/resolve`. Manual `SelectionLink` bindings remain for
     unrelated datasets that share no execution lineage and override automatic
     lineage links when explicitly configured.
   - **Contextual Split** opens an ephemeral chooser pane (`kind: "chooser"`)
     populated from `/artifacts/lineage/related` (related maps, source tables,
     OCR tables, scans) alongside matching tools and a searchable catalog of all
     graph outputs, cards, and steps.
   - **Per-pane sync controls** (`follow`, `filter`, `pinned`, `off`) live in
     session state only and never enter the shared graph document.
   - **Linked selection colour.** In tables and pane chrome, the record in hand
     (selected row, followed row, chosen candidate row, and driving sync icon)
     uses monochrome charcoal ink (`tokens.colorLinked` / `tokens.colorLinkedSoft`).
     On the map, where charcoal would blend into historical map ink, the active
     pin, move line, and chosen candidate use archival indigo
     (`tokens.colorMapLinked` for DOM legend chrome and `LINKED_SELECTION_HEX`
     in `geo-map/style-constants.ts` for MapLibre); change those two together.

5. **Clean separation of tool parameters from generic viewer chrome.**
   Spatial search parameters (such as a radius circle in km) belong to the
   search/lookup tool that uses them, not as unlabeled controls permanently
   attached to every map header. Live calls over `/nodes/{node_id}/call` remain
   the execution primitive, surfaced with clear contextual action titles rather
   than opaque `"Run on selection"` labels.

## Consequences

- Multi-hop production pipelines (`register + OCR -> match_places -> apply_decisions
  -> to_features -> vector_layer -> compose_map`) gain exact, collision-proof
  item linking in both directions without polluting user schemas or drawing
  manual selection wires.
- Older artifacts stored before this change degrade gracefully to
  `artifact_only` provenance in `/lineage/related` and never produce false
  record matches.
- Any new operator that transforms or joins addressable items opts into lineage
  with one `context.record_lineage(...)` call.
