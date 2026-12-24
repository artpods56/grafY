# Node family development

A family under `plugins/` is application code loaded into the API process under
[ADR 0017](../adr/0017-plugins-are-application-code-in-process.md) and
[ADR 0025](../adr/0025-packs-and-ocr-provider-architecture.md). It shares the
workspace `grafy-core` dependency and deployment build identity with families in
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
   primarily together or target project-specific endpoints (such as Visual Jev
   or Label Studio). Keeping them in their own plugin package and opt-in Pack
   avoids polluting `grafy-workbench` builtins or forcing premature generic
   abstractions.

Standard internal layout for a vendor/provider plugin:

```text
plugins/<name>/
├── pyproject.toml              # depends on grafy-core (+ grafy-workbench if needed) + vendor/native deps
├── README.md                   # contracts implemented, credentials, egress hosts
├── src/grafy_plugin_<name>/
│   ├── __init__.py             # re-exports the Plugin instance
│   ├── plugin.py               # Plugin(slug=..., title=...) + registrations
│   ├── auth.py                 # NodeSecretInput(s) + credential verifier(s)
│   ├── client.py               # SDK/HTTP transport + egress guard wrapper
│   ├── providers/              # Provider nodes implementing grafy_core contracts
│   └── nodes/                  # (optional) non-provider operators
└── tests/
```

`libs/workbench` holds only broadly reusable, dependency-light, vendor-neutral
builtins and consumer nodes. Shared pooled HTTP helpers (`provider_http.py`) live
in `grafy_core` so both `grafy_api` shutdown hooks and multiple plugins can share
them without cross-plugin imports.

## Dependency and registration boundaries

The family exports one `Plugin` containing node declarations, artifact contracts,
and the `Artifact` declarations that load and store those types. The API
composition owns the finite registration tuple (`apps/api/src/grafy_api/bootstrap/families.py`).
An absent family has no catalog entry or execution route. Python execution and
its presets are retired, and there is no SQL family.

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
`GET …/graphs/{graph_id}/nodes/{node_id}/fields/{field_name}/options` when
someone reaches for the picker. Provider models, Label Studio projects, feature
server layers and bucket names all fit that one shape.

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

Adding a new plugin family touches four places.

1. Add the workspace member, sources and type-check paths in the root
   `pyproject.toml`. Declare the direct dependency in `apps/api/pyproject.toml`
   and update `uv.lock` with `uv lock`.
2. `apps/api/src/grafy_api/bootstrap/families.py` (`APPLICATION_FAMILIES`).
3. `tests/architecture/test_import_boundaries.py` (`PUBLISHED_PLUGIN_FAMILIES`).
4. Task assignment in `apps/api/src/grafy_api/features/catalog/packs.py`: a provider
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

Deterministic nodes may declare `NodeCachePolicy.EXACT`. The runtime combines
config, input references, artifact bindings, opaque secret revisions and the
implementation build digest in the cache key. Mutable remote reads use
`NodeCachePolicy.NEVER`. A deployment invalidates earlier node implementations,
including expensive GIS and provider work.

Every artifact an execution writes records that digest in its metadata, including
each item of a sequence port, because that record is how a later read tells
whether the current build produced an output. A development process has no image
to bake a digest into, so it derives one from its working tree: HEAD plus the
content of every path that differs from it. Restarting an unchanged tree therefore
keeps materialized outputs and cached invocations, and any edit to source moves
the digest. Outside a readable repository it falls back to a per-process digest,
which matches nothing.

## Stored-data compatibility

Family slugs such as `external.gis` remain stable because saved documents and
secret bindings already contain them. Keep artifact readers compatible
with historical artifact metadata even when the producing operator is unavailable.

Nothing here publishes, freezes, or isolates a family: ADR 0017 removed publication, the
Docker sandbox, the guest protocol, the egress broker, and the archived notes SDK wheel
with its `just sdk-wheel` recipe and pinned digest. A family reaches a deployment only
through the workspace dependency that installs its package and the static registration in
`apps/api/src/grafy_api/bootstrap/families.py`.
