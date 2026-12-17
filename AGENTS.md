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
   schema by `bun --bun run generate:api` in `apps/web`. Nothing catches drift
   for you: run `bun run --cwd apps/web --bun check:api` as part of the same
   change. Change the route or model and regenerate, don't edit.
5. **A second API owner.** Collaboration assumes one API process. By default
   (`require_single_api_owner: true` in `libs/shared`) the API holds an
   exclusive workspace lock at startup (`apps/api/src/grafy_api/single_owner.py`).
   A second `just api` over the same workspace root fails by design; don't kill
   your way around it.

## Hit every surface

The commonest defect is a change that works where you tested and is missing
elsewhere. Walk this list and say which entries applied:

- **Contract.** An API route change also changes the web client: regenerate
  with `bun --bun run generate:api` in `apps/web`. `check:api` fails when the
  committed file lags the schema, and you are the only thing that runs it.
- **Builtin families vs Plugins.** A node or artifact behavior may live in
  app-owned builtin families under `apps/api` and in one of `plugins/*` (gis,
  image, llm, litellm_ocr, map_toponyms, mistral, reducto, table).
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

## Local development

Use `just dev` to start the native stack when its ports are free. Ctrl-C stops
it. Local sign-in uses `GRAFY_AUTH_DEV_LOGIN`. For local scripts, `just dev-pat`
issues a scoped PAT after the `dev` user signs in once. See
[local development](docs/how-to-run-local.md) for setup and token revocation.

## Verifying

- **There is no CI, by decision.** No workflow is tracked; the only check GitHub
  runs on a pull request is GitGuardian. The gate was removed deliberately — it
  held every push for minutes to fail on assertions nobody could read — so the
  author is the gate: run the checks this change can actually break, and name in
  the PR what you did not run. Put that in `## Verification`, not "CI will catch
  the rest". Bring a gate back as a decision, not as a helper nobody asked for.
- Smallest proof first: `uv run pytest tests/unit/<area>/test_<thing>.py`, or
  `bun run --cwd apps/web --bun test <file>` for the web suite. Architecture
  changes run `tests/unit/architecture/` locally.
- **`apps/tiler` is a second uv project** (Python 3.13, own lock, excluded from
  the root workspace, which targets Python 3.14). Verify it with `just test-tiler`, `just lint-tiler`, and
  `just typecheck-tiler`, which run in `apps/tiler/.venv` and are the only thing
  that reaches it. Root `uv run pytest` and root `basedpyright` do not reach it at
  all — `apps/tiler` is outside the root `testpaths` and the root pyright
  `include` — so nothing else you run locally notices a broken tiler. Its
  `container`-marked tests need Docker and `GRAFY_TEST_TILER_IMAGE`.
- Do not run repo-wide suites as a first move; `just check` is slow and tells you
  nothing a targeted run would not. It is still yours to run before you call a
  change done, because there is no later stage that will tell you.
- Persistence tests that need PostgreSQL silently skip unless
  `GRAFY_TEST_POSTGRES_URL` points at an empty disposable database, and nothing
  supplies one automatically any more. If your change touches the relational path,
  point that variable at a scratch database or say in the PR that the path is
  unverified — a green local run has not exercised it.
- Plugin-runtime tests (`tests/integration/executions/`, e.g.
  `test_workspace_plugin_docker.py`) need Docker.
- Wait on events, never sleeps. The suite drives async and collaboration flows
  with `asyncio.Event` and explicit waits (see
  `tests/unit/core/test_callable_nodes.py`). A test that needs a timeout to
  pass is wrong.

## Taste

- Boundaries are enforced by tests, not review comments:
  `tests/unit/architecture/test_import_boundaries.py` fails when the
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
