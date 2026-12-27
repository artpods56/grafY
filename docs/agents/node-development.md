# Node development

Tactical rules for adding or editing operators, builtin families, and plugins.
For architecture rationale and ADR history, read
[plugin-development.md](../design/plugin-development.md) and
[ADR 0020](../adr/0020-projects-hold-graphs-and-results-belong-to-nodes.md).

## 1. Where a new node belongs

Do not create a new 1-operator plugin package or split one family across two
packages. Put the node in the package that owns its dependencies and domain:

| Target | Put here when | Dependencies |
| --- | --- | --- |
| `libs/workbench/src/grafy_workbench/<family>/` | Broadly reusable, vendor-neutral builtin or consumer (`value`, `text`, `schema`, `table`, `image`, `extract`, `ocr`, `eval`, `sequence`, `file`, `code`) | `grafy-core` + `pydantic`, or a light family extra (`[image]` -> `pillow`, `[table]` -> `openpyxl`) |
| `plugins/ai/src/grafy_plugin_ai/<provider>/` | Vendor or model-gateway Service provider (`llm`, `mistral`, `reducto`, `litellm_ocr`, or a new provider subpackage) | Declared in `[project.optional-dependencies]` under the provider's extra (`_` -> `-`) |
| `plugins/gis/src/grafy_plugin_gis/` | General-purpose GIS (vectors, maps, layers, masks, joins, WFS, gazetteers, geo eval) | `pyproj`, `shapely`, `pillow`, `httpx` |
| `plugins/map_toponyms/src/grafy_plugin_map_toponyms/` | Historical map OCR and toponymy vertical pipeline | `pyproj`, `shapely`, `pillow`, `httpx` |

User-facing discovery is controlled by **Packs and Tasks** in
`apps/api/src/grafy_api/features/catalog/definitions.py`, not by Python package
names.

## 2. Data and port modeling

Choose the right abstraction before writing a new artifact type:

- **Use a Value Object ("lazy recipe")** when multiple nodes layer deferred
  modifiers onto one heavy underlying resource without copying bytes (e.g.,
  `VirtualRaster` = `TiffFile` + filters + polygon masks + pixel window;
  `GeoMapLayer` = source + style + visibility/zoom).
- **Use narrow domain classes + union ports / variadic `Plugs` / edge
  conversions** across distinct domain nouns (`Table`, `GeoFeatureCollection`,
  `VirtualRaster`, `TiffTextRegions`, `TiffRecognizedText`). Do not collapse
  unrelated domains into one generic "bag of optional fields" artifact: it
  breaks canvas suggestions ("Connect a node"), preview kinds, Review lineage,
  and cache granularity.
- **One owner per artifact contract.** Shared stored models live in
  `grafy_core` (`contracts/`, `raster/`, `spatial/`). Never duplicate stored
  payload validators in `apps/api/`; keep API DTOs strictly for HTTP/OpenAPI
  responses and validate stored artifacts with the Core models.
- **Core value classes are noted where defined**
  (`grafy_core.artifacts.declared_values.note_declaration`). Never add
  `_ = ...` side-effect imports to force registration.

## 3. Module layout and import isolation

Every family follows one layout:

```text
<family>/
├── __init__.py          # MUST be empty (and in every subpackage)
├── declaration.py       # Plugin(...), owned X.register(...), dependencies; NO operator imports
├── <shared_leaf>.py     # root non-operator helpers shared by multiple subpackages
├── <feature>/
│   ├── __init__.py      # MUST be empty
│   ├── <operator>.py    # one operator per module where practical
│   └── <helper>.py      # feature-local non-operator helper
└── plugin.py            # manifest only: FAMILY = DECLARED.with_operators(...)
```

Hard rules enforced by `tests/architecture/test_import_boundaries.py`:

1. **Empty `__init__.py` everywhere** in every family and subpackage.
2. **Manifest registration only:** export the loaded family from `plugin.py`
   via `DECLARED.with_operators(mod_a, mod_b, ...)`. Callers import loaded
   families from `<family>.plugin`, never package roots.
3. **Never import `plugin.py` from an operator** (not even lazily inside a
   function). Operators import `declaration.py`.
4. **Zero operator-to-operator imports:** no operator's `import_closure` may
   contain another registered operator's implementation module. Extract shared
   code (auth slots, output models, helpers) into a registration-free module.
5. **Zero cross-subpackage imports** inside `plugins/gis`,
   `plugins/map_toponyms`, and `plugins/ai`. Helpers shared across subpackages
   in `gis` or `map_toponyms` go at the package root (`coordinates.py`,
   `table_types.py`, `place_names.py`). Stored models that the API or another
   family also reads go in `grafy_core.contracts.*`, such as `TiffTextRegions`
   and `TiffRecognizedText` in `grafy_core.contracts.ocr`. Providers in
   `plugins/ai` never import each other.
6. **Zero `plugins/*/src` imports of `grafy_workbench`:** `implementation_identity`
   stops at the top-level package, so a plugin importing workbench creates an
   untracked digest gap. Pure cross-cutting math/metrics (like
   `levenshtein_distance` and `compute_pr_metrics`) belong in
   `grafy_core.contracts.*` (under Core's execution-epoch rule).
7. **Per-subpackage extras in multi-family packages** (`plugins/ai`,
   `libs/workbench`): put third-party dependencies in the subpackage's extra so
   unrelated upgrades do not invalidate sibling operators.
8. **No dead ceremony:** use `@FAMILY.node` or `@FAMILY.function_node`
   (`callable_node` is deleted). Use bare `NodeInput` for no-input nodes; do
   not create empty `FooInput(NodeInput)` classes. Do not import private
   `_helper` symbols across modules.

## 4. Config, ports, catalog, and compatibility

- **Validate config at parse time, not run time:** check invariants in Pydantic
  validators (`validated_bounds`, `min_zoom <= max_zoom`, distinct column ids,
  mode-required fields) so invalid configs fail cleanly before execution.
- **Annotate config UI hints cleanly:** use `field_ui(...)` (`column_from_port`,
  `visible_when`, `when_port_artifact_type`, `dynamic_options`). Remember
  `tests/architecture/test_config_ui_contracts.py` validates hints against
  actual ports and `TableValueType`s.
- **Instance-defined ports:** set `dynamic_ports_config_field` to the config
  field holding the `DynamicPortManifest`. Keep fixed ports on the operator.
  Cover changes to Graph interface derivation in the shared
  `graph_interfaces.json` fixture ([ADR 0042](../adr/0042-instance-defined-ports-and-isolated-python-execution.md)).
- **Variadic ports (`Plugs`):** when using
  `Plugs(variadic=True, instance=True, spare=True)`, pair every `Ref[T]` in
  the union with `RefSequence[T]`, require `.ordered` on sequences, and store
  plain refs via `ArtifactRef.plain()`.
- **Non-breaking evolution:**
  - Additive config fields with backward-compatible defaults can stay on `@1`.
  - Changing port cardinality (e.g., scalar/sequence to variadic `Plugs`) or
    wire shape requires a new operator version (`@2`), keeping `@1` registered
    with `listed=False` so saved graphs keep compiling and running. Never leave
    two versions of the same operator `listed=True` in one Task.
  - `CatalogPolicy` (`apps/api/src/grafy_api/features/catalog/packs.py`) rejects
    every identifier in `GRAFY_CATALOG_CONFIG` that the catalog does not hold,
    even a disabled one. When you delete an operator or Pack, tell the operator to
    remove its entries before the deploy.
- **Catalog wiring:** every listed operator must appear in a Task in
  `apps/api/src/grafy_api/features/catalog/definitions.py` (providers join
  automatically via their Service contract in `engines`). Composition fails at
  startup if a listed node belongs to no Task.
- **Own docstring required:** every registered node class or function must
  define its own non-empty docstring (`__doc__`), written for users.

## 5. Runtime safety, errors, and performance

- **Errors users can read:** every expected input/domain error must subclass
  `UserFacingNodeError` (never raw `RuntimeError`).
  - Keep messages safely below `MAX_NODE_ERROR_MESSAGE_LENGTH` — centrally
    truncate user-supplied config fields (e.g., `type_name`, column names) so
    constructing the error can never raise `ValueError`.
  - Never echo secrets, full URLs with query strings, or untrusted upstream
    response bodies; show only host/resource names and preserve the cause with
    `from exc`.
  - Catch and wrap library exceptions (`_csv.Error`, Pydantic `ValidationError`,
    Shapely `GEOSException`, `httpx` errors).
- **Do not block the event loop:** grafY runs as a single API process. Offload
  CPU-heavy loops (spatial joins, geometry indexing, image/tile compositing,
  large file parsing) with `asyncio.to_thread(...)`.
- **Bounded async and safe egress:**
  - Use `asyncio.TaskGroup` (not bare `asyncio.gather`) when sibling work must
    cancel cleanly on failure.
  - Bound concurrency with a semaphore, enforce explicit deadlines and byte
    caps, and route every configured URL through `grafy_core.providers.egress`.
  - Bound output growth (row limits, feature limits) and raise
    `UserFacingNodeError` rather than silently truncating or OOMing.
- **Cache policy and lineage:**
  - Declare `NodeCachePolicy.EXACT` for deterministic operators and
    `NodeCachePolicy.NEVER` for mutable remote reads.
  - Record `PortIdentityLineage` or `PortExplicitLineage` with the exact
    `item_kind` (`"row"` for `Table`, `"feature"` for `GeoFeatureCollection`)
    so Review and Selection Links stay accurate.

## 6. Verification before opening a PR

Run these checks for any node or family change:

```bash
uv run ruff check <touched-paths>
uv run ruff format --check <touched-paths>
uv run basedpyright <touched-paths>
uv run pytest -c pytest.ini <family-tests> tests/architecture libs/workbench/tests/test_implementation_identity.py apps/api/tests/features/catalog
```

Also check when relevant:
- Dependencies or extras changed: `uv lock --check`.
- API routes, DTOs, or OpenAPI changed: `bun run --cwd apps/web --bun check:api`
  and `uv run python -m scripts.generate_sdk --check` (regenerate if needed).
- Spatial/raster tiles touched: verify whether `apps/tiler` is affected (`just
  test-tiler`, `just lint-tiler`, `just typecheck-tiler`).
- Structural moves or shared helper changes: note affected operators in the PR
  description because their `implementation_identity` digests will invalidate
  cached results once after deploy (ADR 0020). Any operator, import closure or
  locked dependency change moves digests in the committed snapshot; record them
  with `GRAFY_UPDATE_REGISTRY_DIGESTS=1 uv run pytest -c pytest.ini
  apps/api/tests/unit/test_registry_digests_golden.py`. Its diff is the list.
