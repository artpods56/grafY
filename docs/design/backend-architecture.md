# Backend architecture reference

This reference describes current source ownership. Product vocabulary lives in
[CONTEXT.md](../../CONTEXT.md), and architectural decisions live in
[docs/adr](../adr/). In particular, [ADR 0007](../adr/0007-builtin-families-are-application-code.md)
supersedes the historical host-eligible Plugin execution model.
[ADR 0034](../adr/0034-diagonal-architecture.md) defines feature ownership and transaction boundaries.

## Packages and dependency direction

| Owner | Responsibility |
| --- | --- |
| `apps/api/src/grafy_api` | HTTP and room transport, application composition, Runs, and the catalog of operators this build registers. |
| `libs/core/src/grafy_core` | Domain models, application workflows, ports, node runtime, artifact contracts, portable cache and storage readers. |
| `libs/persistence/src/grafy_persistence` | SQL repositories, transaction adapters, table metadata, database setup, and baseline persistence operations. |
| `libs/storage/src/grafy_storage` | Local and S3 object-store adapters. |
| `libs/workbench/src/grafy_workbench` | Application-owned builtin families and implementation digests. |
| `plugins/*` | Node families with their own packages and provider dependencies, installed into the API process and registered by `apps/api/src/grafy_api/bootstrap/families.py`. |
| `libs/client/src/grafy_client` | Python HTTP client contracts and operations. |

Core defines domain ports. Persistence and storage implement them. Core does not import
those concrete adapters, API, FastAPI, SQLAlchemy, or published Plugin packages.
API composition constructs the adapters. Published Plugins do not import each
other or host application implementations.

```mermaid
flowchart LR
    API[API composition and workflows] --> Core[Core domain and ports]
    API --> Persistence[SQL persistence]
    API --> Storage[Object storage]
    Persistence --> Core
    Storage --> Core
    Plugins[Published Plugin code] --> Core
```

These arrows denote imports, not the order of runtime calls. A core workflow can
call a port implemented by persistence without importing persistence.

## Composition and lifecycle

`grafy_api.main.create_app` assembles the FastAPI application. The composition
root in `grafy_api.bootstrap` registers routes and error handlers, builds the
family registry, selects storage, and injects adapters. `workbench.py` assembles
the Workbench services. `resources.py` owns concrete resources. Request
dependencies use the interfaces in `shared/app_state.py`.

The lifespan holds the single-owner lease across startup, MCP serving, cleanup
and database disposal. Agent turns close while the room can still carry their
endings. The hubs and checkpointer stop before Runs and outbound clients.
In-memory room coordination requires a single API owner.

## HTTP, authentication, and collaboration

Each feature owns its router, schemas, dependencies and workflows. Common HTTP
failure handling lives in `shared/http_errors.py`. Feature registrations handle
special status codes, headers and response bodies. The adapter in
`adapters/oidc.py` handles discovery and token validation. `features/auth` owns
login, sessions, tokens, abuse control and audit. Login transaction consumption
commits before token exchange so a failed exchange cannot replay the callback.

Core identity policy and transaction-local workspace authorization live in
`grafy_core.application.identity`.
Graph workflows authorize through that shared policy, including ordered checks
for cross-workspace copies.

Core `ProjectService` owns Project metadata, folders, organization and per-user state.
Core `CollaborationService` owns Project creation, head command batches, checkpoints,
restore, copy and delete; `application/project_creation.py` stages the Project, its
first checkpoint and head. A Project belongs to exactly one Workspace.

`grafy_api.realtime` owns the Project room hub, post-commit publishing and Run/instance-state fan-out. The publisher
receives its dependencies instead of finding request resources. HTTP/WebSocket
adapters remain under collaboration routes.

`features/projects/contracts.py` owns the shared Project contract. `ProjectHeadResponse` is the one head shape: collaboration metadata (room epoch, collaboration sequence, checkpoint sequence and checkpoint revision) paired with the canonical `ProjectDocument`. The head, command and checkpoint responses and the room frames in `grafy_api.realtime.protocol` all carry it, so no client normalisation step sits between the server and the canvas. Shared layout and edge-conversion rules live beside the canonical models.

## MCP

`grafy_api.adapters.mcp` is a FastMCP server at `/mcp` (stateless Streamable HTTP) for a
Workspace PAT only (ADR 0023). Its tools hold no application logic: each one calls the
REST routes in process through `grafy_client` (`grafy_api.adapters.mcp.context.grafy`), so
authorization, tenancy, command-batch validation and room publication are the routes'
own. Tools are grouped by Workbench area under `grafy_api.adapters.mcp.tools`, each module
exporting `TOOLS`. Authoring goes through `GraphBuilder` before the batch is sent; a
canvas edit goes through `GraphBuilder.from_document` and leaves as the fine-grained
commands `grafy_client.graph_commands` derives, never as a document swap.

## Node families and the catalog

Every operator in this build is application code loaded in-process (ADR 0017). A family
is either a builtin under `libs/workbench` or a package under `plugins/`; both are
installed into the API environment and registered into one static
`grafy_core.plugins.PluginRegistry`, and a node identifies by family slug plus the
deployment build digest. There is no release pin, no installation, no selection and no
revocation to consult: a family that is not in `bootstrap/families.py` has no nodes, no
artifact types and no catalog entry.

The publication and isolated-hosting modules that used to sit under
`apps/api/src/grafy_api/plugins`, the guest protocol under `grafy_core.runtime`, and the
standalone egress broker are removed. Nothing reads a retired shape: a stored
document is parsed at its own schema version only, and a node whose stored `kind` is
neither `builtin` nor `call` fails validation instead of being rewritten.

`grafy_api.features.catalog.snapshot.CatalogSnapshot` owns catalog assembly from the installed family
declarations. An entry is what this build registered,
so it carries no release identity and no readiness decision: a family that was
not installed has no entry at all. The upload extension table is built from the
same artifact declarations and refuses two owners for one extension.
`PluginRegistry` retains immutable family declarations and lookup indexes.
Canonical artifact conversions remain deployment-owned in core.

## Runs

`grafy_api.features.runs` owns HTTP, queries, admission and cancellation.
Its private engine keeps one runtime per Workspace and Project. See the
[Runs ownership reference](../../apps/api/src/grafy_api/features/runs/README.md) and
[ADR 0020](../adr/0020-projects-hold-graphs-and-results-belong-to-nodes.md).

Results belong to node instances, addressed by fingerprint. The kernel in
`grafy_core.kernel` expands a Graph (call nodes inlined), fingerprints every instance,
plans the stale part of a Run's upstream closure and schedules computations with one
concurrency budget per Project, single-flight per fingerprint. The node computation
runner reads upstream results from the result store and runs one node in-process through
core `NodeRuntime`. Any number of Runs are active in a Project; cancelling one withdraws
its demand only. In-flight state lives in the single API owner, and startup marks
unfinished Runs interrupted while stored results stay fresh.

```mermaid
flowchart LR
    Request[Start Run] --> Plan[Expand, fingerprint, plan]
    Plan --> Scheduler[Kernel scheduler]
    Scheduler --> Runner[Node computation runner]
    Runner --> Builtin[Builtin family in the API process]
    Runner --> Plugin[Plugin package in the API process]
    Scheduler --> Store[(Result store)]
```

Edge projection reads artifact rows through the core artifact unit-of-work port, then
preserves exact-reference checks, projection, conversion order and provenance.

Answers already given to a provider are reused below the node, not in the result
store: `grafy_core.providers.cache` keys one request by Workspace, operation identity
and request digest, and a binding wraps the callable it chose. Freshness, statuses
and Run planning never read it. See
[provider-operation cache](provider-operation-cache.md) for what a key must contain
and what it promises across processes.

## Artifacts, Library and Review

`features/artifacts` owns artifact reads, authoring, availability and row
mutations. Availability checks batch file presence and load fresh state for
each operation. Cache integrity requires a separate content check. GIS reads
use the WMS and tiler ports wired by bootstrap.

`features/library` owns folder placement. Deletion stages the placement and
artifact changes in one transaction, then removes the released object after
commit. Review prepares the new table before staging its row with the Project
head and command receipt. Collaboration records a denial only after rollback.
Room publication follows acceptance, with replay receipts scoped to the caller.

Core owns producer-neutral stored contracts, including spatial payloads, styles,
map references, and feature metadata. GIS public aliases reuse those contracts.
API models retain explicit compatibility differences where required response
fields or historical reader acceptance differ from producer validation. Provider
calls remain in GIS; a georeferenced TIFF enters a map as the stored
`file.tiff@1` and the tiler renders its tiles on demand.

Core `spatial_storage` shares feature-page reconstruction and canonical byte/hash
validation. `stored_models` shares typed stored-model reads. Format-specific table
and collection readers retain their own manifest/chunk semantics.

`features/node_secrets` and `features/uploads` own their application workflows.
Storage adapters only implement object IO. Sensitive capabilities and secret
resolution must remain explicit at those workflow boundaries.

## Persistence and deployment

`grafy_persistence.adapters.repositories` and `grafy_persistence.schema` are
packages grouped into identity, projects, runs and results, artifacts, uploads, and library.
`schema/base.py` owns shared metadata; the schema package loads the tables, and
`orm.py` maps them. `column_types.py` owns shared Pydantic/enum SQL conversion.
Alembic revisions under `infra/db/migrations` govern deployed schema changes. The
history is one baseline revision for the current schema and its downgrade drops
that schema.

Transaction adapters open task-local sessions and expose the repositories required
by each port. Writes commit explicitly. Context exit rolls back on error and
closes the session; it does not implicitly commit success. Core in-memory runtime
adapters preserve task isolation, cloning, and rollback for supported local use.

One adapter deliberately breaks that pattern: `SqlProviderOperationStore` takes a
session *factory* and opens a transaction of its own per call. It cannot be a
repository on the unit of work, because the unit of work of a node computation
stays open while a provider is being waited on, and a cache write has to commit the
moment the answer arrives rather than whenever the enclosing transaction does.

Docker definitions under `infra/docker` compose the gateway, API, web, and optional
PostgreSQL services. Local and S3 object stores are
alternative adapters.

## Enforcement and verification

`tests/architecture/test_import_boundaries.py` checks declared workspace
dependencies, feature ownership, private engines and adapter construction.
`test_capability_declarations.py` follows router dependencies and handler calls
to authorization checks. These tests inspect static Python imports and calls.

Feature tests mirror their owner under `apps/api/tests/features`. Libraries,
plugins, scripts and infrastructure own their tests. `tests/e2e` exercises
cross-package scenarios. The development dependency `grafy_testkit` keeps
the API harness separate from lightweight fakes, factories and kernel helpers.
Check OpenAPI and generated client consistency with
`bun run --cwd apps/web --bun check:api`.

## Agents

Agents are Graph document values alongside nodes and presentation. Their add,
configure and remove commands use the same validated Project command batches as
other canvas edits. Agent setup survives checkpoints and Project copies; keys
are excluded from the document contract. Expansion and fingerprints read nodes,
edges and origins and ignore Agents.

### What a conversation stores, and where the sequence is decided

`agent_conversations` holds one row per thread — Workspace, Project, Graph, Agent id,
the author who started it, and `next_sequence` — and `agent_conversation_events` holds
the history, keyed by `(workspace_id, conversation_id, sequence)`. Appending is the only
write: the adapter moves `next_sequence` with an `UPDATE` conditioned on the sequence the
event claims, and inserts the event only if that update landed. That condition, not a
service-side mutex, is what "one turn at a time per conversation" rests on; a losing
append is an error, never a second row at the same sequence. Events are never updated,
deleted, or reordered, and a fork copies a prefix into a new conversation that records
the source id and the sequence it stopped at. `author_user_id` is a bare id like a
command receipt's actor: a conversation is shared with everyone who can read the Project,
so it outlives the account that started it instead of vanishing with it.

Only starting a thread checks that the Agent is on the Graph. An append does not, so an
Agent removed mid-turn still records the reply it was writing.

### Keys and models

An Agent's own credential is one row of `agent_keys`, sealed with
`GRAFY_CREDENTIAL_ENCRYPTION_KEY` under the same AES-GCM and deployment-key-id discipline
as a node secret (`grafy_api.shared.credential_keys`), and authenticated against the Workspace,
Project, Graph and Agent id it belongs to — a row copied beside another Agent does not
open. It is write-only: the configuration surface answers `configured: true|false` and
nothing else, and the single read path is the in-process model resolver. Unlike a node
secret it needs `edit_project`, not `manage_secrets`, because configuring an Agent is a
canvas edit (ADR 0021).

`AgentModelResolver` turns a document choice into something dialable: the deployment
default (`GRAFY_AGENT_DEFAULT_BASE_URL`, `_MODEL`, `_API_KEY`) for an Agent that asks for
none, or the Agent's saved endpoint, model and key for one that carries its own. Both
return the same value carrying key and transport rule together, and both dial through
`PinnedPublicAddressTransport` with the deployment's egress policy — so an operator's
private model server works because it is a trusted destination, and an Agent's own
endpoint is refused if its name resolves to a private address the operator did not grant.
Falling back to the deployment key for an Agent with its own endpoint is refused rather
than quietly taken.
### Provider credential vault

The API seals Workspace credentials using the deployment encryption key and
authenticates the record ID, provider kind, and Workspace identity as AAD. Its
version 1 AAD retains the original shared-scope fields for compatibility.
Where a provider declares a configurable endpoint, the encrypted payload
carries the approved endpoint. Node resolution requires the saved node
configuration to match before releasing the key. A Graph editor can select a
Workspace credential without being able to redirect it. Verification callbacks
receive a pinned HTTP client that enforces deployment egress policy and refuses
redirects.

A node family can opt a provider kind into credential-level curation by naming
which of its registered field-options callbacks can list choices using only
the saved credential and its bound configuration. Workspace members who can
manage secrets can load that catalog. Curated suggestions are stored separately
from the sealed payload and verification state. A node bound to the credential
offers the curated values by default and can request the live catalog through
its own callback. An explicitly empty curated list offers nothing; only
removing the curation restores the live catalog as its default.

The node secret resolver follows the Graph's binding to a Workspace credential
or an explicitly selected deployment default. An unbound slot cannot resolve a
key. Bindings stay outside the collaborative document. Deleting a credential
leaves its Graph binding visibly unresolved.
