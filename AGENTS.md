## Agent skills

### Issue tracker

Two GitHub trackers, both via `gh`: work lives on `artpods56/grafY`, and in-app reports
arrive on the private `artpods56/grafY-feedback`. See `docs/agents/issue-tracker.md`.

Every pull request body names the issue it finishes with a closing keyword on its own
line: `Closes #431`, or `Closes artpods56/grafY-feedback#52` for a report — the
`owner/repo` prefix is what closes across the two trackers. Nothing may sit between the
keyword and the number: `Fixes the report tracked in artpods56/grafY-feedback#52` reads as
prose and closes nothing, which is how 28 fixed reports stayed open. A comment, a commit
message, or a bare `#52` closes nothing either. Use `Closes` only when the issue is fully
done and verified, `Refs` when the change only advances it.

### Triage labels

Custom vocabulary: `triage`, `question`, `4agent`, `4human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` at the repo root, ADRs in `docs/adr/`. See `docs/agents/domain.md`.

### Node development

Creating or editing operators, builtin families, or plugins: read `docs/agents/node-development.md` (and the scoped `plugins/AGENTS.md` / `libs/workbench/AGENTS.md`).

## The ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or kill a PID you
   found by matching a name, path, or worktree string. This machine runs several
   dev servers at once and your own agent process carries this worktree's path
   in its argv. Kill only a process whose PID you captured at spawn.
2. **The shared `.env`.** `.env` is gitignored and holds live local secrets
   (encryption and HMAC keys, OIDC settings). The Justfile sets `dotenv-load`,
   so every `just` recipe reads it; a worktree without one silently falls back
   to built-in defaults. Never print it or commit it. `.env.example` is the
   only shareable copy.
3. **Production paths from a dev box.** `just prod` and `just deploy` run Docker Compose against `/etc/grafy/grafy.env`
   and the `/etc/grafy/storage.override.yaml` override; `just minio` drives
   `/opt/minio/compose.yaml`. Those are the live host's files, not sandbox
   state.
4. **Hand-editing generated API types.**
   `apps/web/src/lib/api/generated/grafy.ts` is regenerated from the FastAPI
   schema by `bun --bun run generate:api` in `apps/web`. Check for drift with
   `bun run --cwd apps/web --bun check:api`. Change the route or model and
   regenerate, don't edit.
5. **A second API owner.** Collaboration assumes one API process. By default
   (`require_single_api_owner: true` in `libs/shared`) the API holds an
   exclusive workspace lock at startup (`apps/api/src/grafy_api/bootstrap/single_owner.py`).
   A second `just api` over the same workspace root fails by design; don't kill
   your way around it.

## Hit every surface

The commonest defect is a change that works where you tested and is missing
elsewhere. Walk this list and say which entries applied:

- **Contract.** An API route change also changes the web client: regenerate
  with `bun --bun run generate:api` in `apps/web`. `check:api` fails when the
  committed file lags the schema.
- **Builtin families vs Plugins.** A node or artifact behavior may live in
  app-owned builtin families under `libs/workbench` and in one of `plugins/*` (gis,
  map_toponyms, and ai, which holds llm, litellm_ocr, mistral and reducto).
  Provider-shaped features need a decision per host, even if the decision is
  "not here".
- **Tenancy and capabilities.** Every graph belongs to exactly one Workspace;
  effective permission is role ∩ PAT scope ∩ capability (`CONTEXT.md`). A new
  route needs a Workspace scoping and a capability decision, not just an id
  lookup.
- **Reverse states.** Every way in needs the way out and the way to see it.
  Membership grant needs revoke. Graph archive needs unarchive. `just
  db-upgrade` has `just db-downgrade`. A one-way door is a bug.
- **Issue closure.** A finished issue that stays open is a defect in the workflow, not a
  tidy backlog: the PR body carried no `Closes` line. Same for the private report —
  `Closes artpods56/grafY-feedback#N`, written when the PR opens, not later.
- **Docs.** `CONTEXT.md` vocabulary, the relevant `docs/design/*.md`, and
  `docs/adr/*` go stale when a decision changes, not when code compiles.
- **Web traps.** Frontend work follows `apps/web/AGENTS.md`; read it before
  touching `apps/web`, it holds the web-specific hazards.

## Where to make a change

API paths below are relative to `apps/api/src/grafy_api/`. See
[ADR 0034](docs/adr/0034-diagonal-architecture.md) for the ownership rules.

| I want to change | Open first |
| --- | --- |
| A route, its payload or error response | `features/<feature>/{router,schemas,http_errors}.py` and `apps/api/tests/features/<feature>/` |
| The Python REST SDK, wire types or a test actor | `libs/client/src/grafy_client/{client,transport}.py`, `scripts/generate_sdk.py`, `libs/testkit/src/grafy_testkit/api/sdk.py` and [ADR 0035](docs/adr/0035-typed-sdk-client-and-testkit.md) |
| Authentication, PAT scope or Project access | `features/auth/`, `shared/auth_dependencies.py`, `shared/project_scope.py` |
| Review evidence and acceptance | `features/reviews/`, `features/artifacts/mutations.py`, `libs/core/src/grafy_core/application/collaboration/review.py` |
| Run admission, cancellation or Agent turns | `features/runs/` or `features/agents/`, then the owner's `_engine/` |
| Room state, backpressure or post-commit delivery | `realtime/` and `features/collaboration/` |
| What a trace exports, or where it goes | `libs/telemetry/src/grafy_telemetry/{redaction,export}.py`, `bootstrap/tracing.py` and [ADR 0039](docs/adr/0039-observability-opentelemetry-tracing.md) |
| Adapters, router registration or startup | `ports/`, `adapters/`, `bootstrap/` |
| MCP tool registration and tool behavior | `adapters/mcp/server.py`, then `adapters/mcp/tools/{canvas,views}/__init__.py` and the named tool module |
| Image windows, masks, map rendering or source previews | `features/artifacts/{images,geo,source}/` and its service composition |
| Resolve and draw a preview | `features/renders/resolution/service.py` and `features/renders/draw/composition.py` |
| Credential records, verification, node binding or runtime selection | `features/credentials/{records,verification,workflow}.py` and `features/node_secrets/{binding,selection,resolution}.py` |
| Bind inputs or execute a mapped Run | `features/runs/_engine/{contract,incoming_edges,service_inputs,node_execution,map_sequences}.py` |
| Remove a Library item or register a stored object | `features/library/delete_artifact.py`, `features/artifacts/mutations.py`, `features/uploads/register_stored.py` |
| A domain policy, SQL implementation or file store | `libs/core/`, `libs/persistence/`, `libs/storage/` |
| Node behavior or implementation identity | `libs/workbench/src/grafy_workbench/<family>/`, `plugins/{gis,map_toponyms}/` or `plugins/ai/src/grafy_plugin_ai/<provider>/`, then `bootstrap/families.py` |
| A test helper used across packages | `libs/testkit/src/grafy_testkit/`, with API fixtures under `api/` |

Core paths below are relative to `libs/core/src/grafy_core/`. Each application
package exposes its service in `__init__.py`.

| I want to change | Open first |
| --- | --- |
| Commands, denials, replay or room lifecycle | `application/collaboration/{commands,guard,receipts,rooms,checkpoints}.py` |
| Workspace rights, invitations, PAT or provisioning | `application/identity/{authorization,memberships,invitations,tokens,provisioning,administration}.py` |
| Project browser, folders, archive or favorites | `application/projects/{queries,folders,archive,user_state}.py` |
| Artifact collections, file access or conversions | `artifacts/{collections,files,conversions}.py` |
| Artifact files, stored models and lineage | `artifacts/{documents,stored_models,lineage,conversion_types}.py` |
| The artifact type a Python value class stands for | `artifacts/declared_values.py` |
| Node definitions, execution context or ports | `nodes/{__init__,context,ports,progress,derivation,config_ports}.py` |
| Shared payloads and service contracts | `contracts/{artifacts,files,metrics,schema,services,table,eval,extract,ocr}.py` |
| Raster encoding, masks and transforms | `raster/{codec,masks,transforms}.py` |
| Map metadata, styles or storage | `spatial/{maps,metadata,styles,storage}.py`, with shared declarations in `spatial/contracts.py` |
| Node configuration or provider connection pools | `nodes/{config_ui,config_predicates,config_extensions,field_options}.py`, `providers/{clients,cache,http,egress,verification}.py` |
| SQL locks, filing, run results or history | `libs/persistence/src/grafy_persistence/adapters/repositories/{collaboration,workspace_memberships,project_filing,project_browser,results,result_pointers}.py` |

Before moving an operator or changing its imports, compare registry digests.
`grafy_workbench.implementation_identity` hashes module names and exact source
bytes throughout each implementation's import closure. For a function node the
adapter identifies the decorated function's module. Runs use the raw registry digest
directly. Record affected operators when structural changes invalidate cached
results (ADR 0020).

Keep a change in its feature until a second owner needs a stable contract.
Promote only the shared types, events or errors. Inject the implementation
through bootstrap and keep the feature graph acyclic. Keep portable domain
rules in Core and reusable HTTP mechanics in `shared/`. A simple read may stay
in a router. The owner of a transaction commits, and borrowed helpers only
stage writes. Check storage boundaries with `GuardedStorage`.

## Local development

Use `just dev` to start the native stack when its ports are free. Ctrl-C stops
it. Local sign-in uses `GRAFY_AUTH_DEV_LOGIN`. For local scripts, `just dev-pat`
issues a scoped PAT after the `dev` user signs in once. See
[local development](docs/how-to-run-local.md) for setup and token revocation.

## Verifying

- **Use Prepare–Act–Assert in tests.** Prepare the actors, inputs and initial
  state, perform the operation under test, then assert its observable effects.
  Separate the phases with blank lines. Give the result a name and keep HTTP
  calls and state changes out of `assert` expressions.
- Give each test one behavior. Split independent scenarios and parametrize
  variations of the same rule. Keep dependent steps such as granting and
  revoking access together when the transition is the behavior under test.
  Give each step its own Act and Assert when an intermediate outcome matters.
- Keep the inputs that explain the expected result and the operation under
  test visible together. Construct Pydantic models and SDK requests directly
  in the test, even when a few lines repeat. Reuse a local value for repeated
  calls in the same scenario. Do not wrap a constructor or a single SDK call
  just to shorten it. Check the call sites when extracting setup. Readers
  should still see the relevant defaults, inputs and assertions there.
  Never normalize a value in setup when testing the application's normalization.
- Share setup that has its own lifecycle or several steps, such as signing
  in, opening a room or seeding an existing Project. If the test checks
  Project creation, call `create_project` directly. A reader should be able
  to explain the expected result without opening a helper.
- Write API setup and successful REST calls with the typed `GrafyClient`.
  Use `asgi_client(app, session=...)` or `asgi_client(app, token=...)` from
  `grafy_testkit.api.sdk` for async actors and call `client.endpoints.<domain>`.
  For blocking tests use `builtin_sdk` or `TestSDK(browser)` and call `api.<domain>`.
  For custom dependencies use `sdk_with_overrides` from `grafy_testkit.api.app`.
  Build requests with `grafy_client.wire`. Use `api.browser` for WebSockets and
  portal calls. The `project_room` fixture shares its browser with `project_room.api`.
- **Default to typed assertions for application behavior.** Read `result.data`
  attributes directly. Compare IDs as UUIDs (`folder.parent_id == parent.id`)
  and timestamps as datetimes (`folder.created_at.utcoffset() == timedelta(0)`).
  Check `result.status_code` for HTTP status.
- **Check the HTTP contract on the same response.** Use `result.response.json()`
  for exact keys, missing fields versus explicit nulls or empty lists, and
  literal formats such as `result.response.json()["created_at"].endswith("Z")`.
  Check `secret not in result.text` for leaks anywhere in the response body.
  Never reconstruct the server's JSON with `result.data.model_dump()` or
  `model_dump_json()`. SDK validation can discard extra fields, fill defaults
  and normalize timestamps. Test application-specific serialization policies
  such as PAT redaction separately on the owning model.
- Use `.raw` for invalid payloads and expected HTTP errors, with `error_body`
  from `grafy_client.errors` for the common envelope. A successful typed call
  already exposes the original HTTP response.
- After regenerating the web contract run `uv run python -m scripts.generate_sdk`
  from the root and commit the regenerated Python files. Verify with
  `uv run python -m scripts.generate_sdk --check`. Keep server and testkit
  imports out of the SDK.

- Start with `uv run pytest -c pytest.ini apps/api/tests/features/<feature>`
  or `uv run pytest -c pytest.ini libs/<owner>/tests`. For a web change use
  `bun run --cwd apps/web --bun test <file>`. Run `tests/architecture/`
  locally for architecture changes. Root `tests/e2e/` covers cross-owner flows.
- **`apps/tiler` is a second uv project** (Python 3.13, own lock, excluded from
  the root workspace, which targets Python 3.14). Verify it with `just test-tiler`, `just lint-tiler`, and
  `just typecheck-tiler`, which run in `apps/tiler/.venv`.
  Root `uv run pytest` and root `basedpyright` do not reach it at all —
  `apps/tiler` is outside the root `testpaths` and the root pyright `include` —
  so nothing else you run locally notices a broken tiler. Its `container`-marked
  tests need Docker and `GRAFY_TEST_TILER_IMAGE`.
- Do not run repo-wide suites. Reserve `just check` for CI.
- Persistence tests that need PostgreSQL silently skip unless
  `GRAFY_TEST_POSTGRES_URL` points at an empty disposable database.
  Say explicitly when a local run omitted the PostgreSQL path.
- Upload gateway tests need a disposable object store and the local gateway.
- Wait on events, never sleeps. The suite drives async and collaboration flows
  with `asyncio.Event` and explicit waits (see
  `libs/core/tests/unit/kernel/test_scheduler.py`). A test that needs a timeout to
  pass is wrong.

## Taste

- Use absolute imports in every Python package, including tests and scripts.
  Ruff enforces this with `TID252`. Import directly from the owning module.

- Boundaries are enforced by tests, not review comments:
  `tests/architecture/test_import_boundaries.py` fails when the
  application owners it lists (realtime, uploads, node secrets, ...) import
  route modules, or when execution and plugin hosting import HTTP, and
  `apps/web/src/architecture.test.ts` fails on module cycles or a feature
  importing a route or a `/sandbox` spike. Keep them failing for the right
  reason, and extend them when you add a boundary.
- Shared configuration is a leaf package that builds nothing (ADR 0011).
  Builtin families are application code, not Plugin releases (ADR 0007).
- `CONTEXT.md` vocabulary is fixed: "Team" and "organization" both mean a
  shared Workspace; there is no second grouping aggregate and no per-graph
  ACL. Do not invent synonyms in code or docs.
- Durable things are append-only and digest-addressed: graph documents carry
  immutable checkpoints and a Plugin release is a digest-addressed freeze.
  Do not mutate them in place.
- Small helpers should read top to bottom. When one expression stacks a
  `None` check, a generator and string handling
  (`x is not None and any(... for ...)`), prefer a guard clause, a plain loop
  and a name that says what is compared (`_matches_current_etag`, not
  `_matches`). This is a tiebreak for new code, not a ban: a comprehension or
  `any()` that reads at a glance is fine, and working code is not rewritten
  just to apply it.

## Naming

- Unit-of-work context variables are named `uow`
  (`async with self._uow_factory() as uow:`). Use `uow` for other
  local unit-of-work variables too. Attributes are `self._uow` for an instance
  and `self._uow_factory` for a factory. Preserve parameter names for keyword-call
  compatibility; class, module, and type names are outside this rule.

## Docs and work artifacts

- `docs/design/` and `docs/adr/` hold decisions, cross-component constraints,
  and traps that are hard to discover from source. If reading the code answers
  the question, leave it out of the docs. When a documented decision changes,
  rewrite the affected text instead of appending a second account.
- `docs/how-to-*.md` are operating procedures (deploy, plugin publication).
  Keep them true to the Justfile and Compose files.
- Do not commit implementation plans, research notes, or agent scratch files.
  Keep working material outside the worktree.
- Track active work in the GitHub issue that owns it on `artpods56/grafY` via
  `gh` (`docs/agents/issue-tracker.md`). A merged PR is the implementation
  record; do not leave a second checklist behind in the repository.
