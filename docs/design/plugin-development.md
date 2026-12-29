# Node family development

A family under `plugins/` is application code loaded into the API process under
[ADR 0017](../adr/0017-plugins-are-application-code-in-process.md) and
[ADR 0025](../adr/0025-packs-and-ocr-provider-architecture.md). It shares the
workspace `grafy-core` dependency and the deployment image with families in
`libs/workbench`. There is no separate runtime publication step.

## Three plugin kinds and directory conventions

`plugins/` is strictly a backend packaging and dependency boundary — users browse
**Packs**, never raw Python plugin slugs. Every package under `plugins/` falls
into one of three kinds:

1. **Vendor / gateway provider plugins** (`plugins/ai`): one distribution with a
   subpackage and a `Plugin` per vendor or shared model gateway (`llm`, `mistral`,
   `reducto`, `litellm_ocr`), so SDKs, egress contracts, credential verifiers, and
   clients live in one place. Providers never import each other, and each one's
   third-party dependencies go in the extra named after its subpackage (ADR 0020). Each Provider node implements one
   `@service_contract` from `grafy_core.contracts` in v1.
2. **Heavy native-dependency domain plugins** (`plugins/gis`): broadly reusable
   domains whose native dependencies stay out of `grafy-workbench`. A light
   dependency of a builtin family (`pillow`, `openpyxl`) is a `grafy-workbench`
   extra instead.
3. **Experimental / project-specific vertical plugins** (such as
   `plugins/map_toponyms`): specialized research pipelines whose nodes work
   primarily together or target project-specific endpoints (such as Visual
   Jev). Keeping them in their own plugin package and opt-in Pack
   avoids polluting `grafy-workbench` builtins or forcing premature generic
   abstractions.

`libs/workbench` holds only broadly reusable, dependency-light, vendor-neutral
builtins and consumer nodes. Shared pooled HTTP helpers (`grafy_core.providers`)
live in Core so both `grafy_api` shutdown hooks and multiple plugins can share
them without cross-plugin imports.

Every family has the same shape, whether it is a package of its own (`gis`,
`map_toponyms`) or a subpackage of a shared one (`grafy_plugin_ai.<provider>`,
`grafy_workbench.<family>`):

```text
<family>/
├── __init__.py       # empty, in every subpackage too
├── declaration.py    # Plugin(slug=..., title=...), owned artifacts, dependencies
├── <use case>/*.py   # operators, one per module where practical, and their helpers
└── plugin.py         # the manifest: DECLARED.with_operators(...)
```

```python
# plugin.py
from grafy_plugin_gis.declaration import GIS as DECLARED
from grafy_plugin_gis.features import from_table, to_table

GIS = DECLARED.with_operators(to_table, from_table)
```

A decorator registers each node on the declared `Plugin` when its module is
imported. `with_operators` then checks that the listed modules are exactly the
ones that registered nodes, so a forgotten or stale import fails at load.

The shape keeps results from going stale for no reason. A node's implementation
identity hashes every module it can reach by import inside its top-level package
(ADR 0020), so:

- Operators import `declaration.py`, never `plugin.py`. An operator that reached
  the manifest would reach all its siblings, and editing one would invalidate all.
- `__init__.py` stays empty, because importing a submodule imports its parents.
- Code two operators share goes in a module that registers no node. Importing a
  helper from a sibling operator ties the two identities together. In `gis` and
  `map_toponyms`, a module that two subpackages share sits at the package root.
- A plugin never imports `grafy_workbench`. The hash stops at the top-level package,
  so a change there would leave the plugin's cached results in place. Arithmetic
  both sides need goes in `grafy_core.contracts`, under the epoch rule for Core.
- Load a family from `<family>.plugin`. The object in `declaration.py` has no
  operators until something imports them.
- Third-party versions count too. In a distribution that holds several families,
  each family's dependencies go in an extra named after its subpackage, with `_`
  written as `-` (`litellm_ocr` -> `litellm-ocr`). A node is charged for the base
  dependencies and the extras of the subpackages it reaches, and nothing else.

`tests/architecture/test_import_boundaries.py` checks that initializers are empty, that no
operator reaches its manifest or another operator, that plugins do not import the
Workbench or cross their own subpackages, and that each AI provider's imports are
covered by its extra.

## Dependency and registration boundaries

The family's `plugin.py` exports one `Plugin` containing node declarations, artifact contracts,
and the `Artifact` declarations that load and store those types. The API
composition owns the finite registration tuple (`apps/api/src/grafy_api/bootstrap/families.py`).
An absent family has no catalog entry or execution route. The builtin Code
family derives ports from Python annotations without loading the submitted
module. Only a connected provider of `code.python_execution@1` may execute
the source in isolation. There is no in-process fallback or SQL family.

The Docker provider is disabled by default. The operator supplies a local image
allowlist and resource ceilings through `GRAFY_CODE_EXECUTION_ENVIRONMENTS`.
Only slugs and titles reach the field picker. The API and Docker daemon must
see the same staged input files. Each invocation mounts those files read-only
and returns a bounded, uncompressed tar stream over stdout. The host treats
the stream and every result as untrusted. Prints share the bounded stderr log,
which becomes artifact metadata, so code should avoid printing sensitive input.

The host stages each distinct input once and limits their combined size to
1 GiB. The environment's output limit bounds the archive. Values that the host
materializes from JSON also have a 32 MiB per-item and 64 MiB combined limit.
All Table outputs together may contain up to 100,000 rows and 2,000,000 cells,
including sequence members. Use a file output for larger datasets. JSON and
GeoJSON files have a 1 MiB limit per token. The host checks every output and
resolves HTML sources in the caller's Workspace before saving any file or raster.
Only the exclusive API owner sweeps deployment containers at startup. During
normal operation cleanup retries target individual failed removals, since other
containers may still belong to active Runs. Cleanup stops when a container is
gone or after ten failed attempts, at which point the host logs its identifier.

Planning resolves each selected local image to its OCI ID and the container
runs that exact ID even if the tag moves while the Run is queued. The image
and deployment limits enter the provider fingerprint. Python steps follow the
refresh generation by default. Enabling `deterministic_cache` allows reuse on
refresh, so it is appropriate only for functions determined by their inputs,
source and runtime image.

Registration rules enforced in `Plugin.node`:
- Every node class must define its own non-empty `__doc__`
  (`node_class.__dict__.get("__doc__")`), so `ABC.__doc__` can never leak into
  the catalog.
- A node with a service output has zero input ports, exactly one service output
  port, and implements one service contract in v1.
- Optional consumer outputs that depend on a provider capability declare
  `RequiresServiceFeature(input_port, feature)`; the runner validates agreement
  generically using the provider's registration title.
- Contracts whose consumers use `ProviderCache` expose an instance method
  `cache_identity() -> ServiceCacheIdentity(deployment, revision, options)`;
  a `None` revision bypasses caching.

Families import core contracts and ports. They never import `grafy_api`, HTTP
routers, sibling plugins, or concrete storage implementations. Factories receive
the active Workspace storage and unit of work through `PluginRuntimeContext`.
Secrets come from declared `NodeSecretInput` slots, never from config fields or
environment variables containing provider credentials.

### Choices for a config field

A config field can offer suggestions without the platform learning what they are
of. The field declares `field_ui(dynamic_options=True)`, the node registers
`field_options={"model": provider}` where the provider is a
`grafy_core.nodes.field_options.NodeFieldOptionsProvider`, and the Workbench asks
`GET …/projects/{project_id}/nodes/{node_id}/fields/{field_name}/options` when
someone reaches for the picker. Provider models, feature server
layers and bucket names all fit that one shape.

- The provider gets the node's validated config, the node's *configured* secrets
  keyed by slot name, and one `httpx.AsyncClient`. It does not choose that
  client: the Workbench hands it the same egress-pinned client a credential check
  uses, and an unconfigured slot is simply absent, which is the provider's
  `unconfigured` answer rather than an exception.
- Registration rejects a `field_options` key that is not a config field, so a
  renamed field cannot leave a picker quietly dead.
- Suggestions never constrain the value. A person can always type an identifier
  no provider listed, and a field whose family offers nothing draws its plain
  control.
- A sibling enum can declare `field_ui(enum_from_option=("model", fallback))`.
  Each model option may carry `DependentChoices` naming that enum, its explicit
  overrides and a label for its default. Missing metadata uses the fallback.
  An empty set permits only the schema default. Reuse the complete listing for
  the current credential so the editor can resolve a local selection before
  the saved head catches up, even when the picker shows a curated subset.
  Only an explicit change of the source field can reset an incompatible
  override. Loading a saved graph or losing discovery must preserve it.
- What comes back is not trusted: the Workbench drops any option or message that
  carries one of the secrets it just handed over, because an upstream echoes
  request context into what it returns.

For a field that names a column of a wired `table.data@1` input port, declare
`field_ui(column_from_port="<port>", column_types=(...))` instead of writing a
custom options provider. The schema emits `x-grafy-column-from-port` (validated
by `tests/architecture/test_config_ui_contracts.py` against the node's
actual `table.data@1` input ports and `TableValueType` values), and the
Workbench populates a searchable column combobox in both Canvas and View from
the upstream table's stored schema (`GET …/artifacts/{id}/table/schema`), storing
the exact `column.id` while still accepting typed names before the upstream step
has run. Only annotate fields that pick an *existing* input column — leave new
output-column names unannotated.

For a field that names a list in a wired `json.schema@1` input, declare
`field_ui(schema_field_from_port="<port>", schema_field_kind="array")`. For a
list of names of sibling fields that are not lists, use
`schema_field_kind="repeatable"`. When naming no list has a meaning of its
own, say what it is with `schema_field_none_label="Document"`: the picker
offers it beside the lists. The schema emits
`x-grafy-schema-field-from-port`. `array` fits a string field, and
`repeatable` fits an array of strings. The same contract test checks that the
port accepts `json.schema@1` and that the field's JSON type fits the kind.

Adding a new plugin family touches four places. A new provider in `plugins/ai` needs
only its extra in place of the first, and no entry in the third.

1. Add the workspace member, sources and type-check paths in the root
   `pyproject.toml`. Declare the direct dependency in `apps/api/pyproject.toml`
   and update `uv.lock` with `uv lock`.
2. `apps/api/src/grafy_api/bootstrap/families.py` (`APPLICATION_FAMILIES`).
3. `tests/architecture/test_import_boundaries.py` (`PUBLISHED_PLUGIN_FAMILIES`).
4. Task assignment in `apps/api/src/grafy_api/features/catalog/definitions.py`: a provider
   joins automatically when an existing Task lists its Service contract in
   `engines`; an operator goes into a Task's `operators`, or a new Task in a
   Pack. Composition fails while a listed node is in no Task.

An artifact type has one owner. Consumers declare an exact dependency on its
contract rather than defining a second type id for the same payload. Differing
artifact contracts fail registry validation. Upload extensions belong to
file-format contracts. Interpretation stays a visible decode or import node.

## In-process safety constraints

Every URL named in graph configuration must dial through `grafy_core.providers.egress`.
The guard resolves and validates the destination, and the connection must use
that validated address. Only deployment configuration can grant access to a
private destination. Graph authors and Workspaces cannot widen that grant.

Native parsers and converters run through bounded subprocess helpers. They must
have concurrency, wall-time, CPU and address-space limits, and a scrubbed
environment. Cancellation must finish native work before its temporary directory
is removed.

Deterministic nodes may declare `NodeCachePolicy.EXACT`. The fingerprint that
addresses a stored result combines config, input references, artifact bindings,
opaque secret revisions and the node's implementation identity. Mutable remote
reads use `NodeCachePolicy.NEVER`. A deployment invalidates only the nodes whose
identity it changed, and moving or renaming an operator's module changes it.
`grafy_core` is outside the identity, so a Core change that alters node outputs
must bump the artifact's schema version or the execution epoch.

## Stored-data compatibility

A family slug such as `gis` is a catalog name. Saved documents record the operator id
and version, and secret bindings record the node, so neither depends on the slug. An
operator id and version name one contract forever: change the contract by adding a
version, and delete an old one only through a decision such as
[ADR 0038](../adr/0038-clean-break-compatibility-purge.md). A stored artifact whose type
is no longer registered keeps its original JSON for inspection.

Nothing here publishes, freezes, or isolates a family: ADR 0017 removed publication, the
Docker sandbox, the guest protocol, the egress broker, and the archived notes SDK wheel
with its `just sdk-wheel` recipe and pinned digest. A family reaches a deployment only
through the workspace dependency that installs its package and the static registration in
`apps/api/src/grafy_api/bootstrap/families.py`.
