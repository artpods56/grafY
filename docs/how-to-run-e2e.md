# Run the e2e pilot

Use Bun 1.4.4, Node.js 24.8 or newer for the e2e CLI, Python 3.14, and uv.
Stop this checkout's web dev server first. Run one invocation at a time.

```sh
uv sync --locked
bun install --cwd apps/web --frozen-lockfile
bun run --cwd apps/web test:e2e
```

The web engine downloads Chromium on its first run. On Linux, install browser
system libraries with `cd apps/web && bun --bun run e2e-web install chromium --with-deps`.

The flows under `apps/web/tests/*.e2e.ts` run on one disposable stack. None
configures a model, a provider login, an API key, or an agent step:

| File | What it covers |
| --- | --- |
| `core-flow.e2e.ts` | Sign in through the SSO button, create and save a Project, add a Text input, run after a live edit, open Review of the output. |
| `projects-lifecycle.e2e.ts` | Rename, file into a folder, star, duplicate, archive and restore, and delete a Project on the Projects page. |
| `team-members.e2e.ts` | Create a Team, invite a second person, cancel, invite again, accept as viewer, promote to editor, remove; the server's answer is checked after each state. |
| `table-pipeline.e2e.ts` | Upload a CSV, read it as a table, run, read the Table in Review, download it as CSV. |
| `version-history.e2e.ts` | Cut two versions, open Version history, download one, restore the oldest, and check history only grew. |
| `core-flow-phone.e2e.ts` | The core flow at 390×844 (`test:e2e:phone`, its own config). |

Each flow signs in as its own dev-login user (`/api/v1/auth/oidc/login?as=<name>`),
so flows share a stack without sharing data and run in any order.
`tests/support/stack.ts` holds that sign-in and `apiAs`, a second person's API
session for the other side of a membership. `tests/support/workbench.ts` holds
the Project steps every flow repeats. Neither file ends in `.e2e.ts`, so the
runner does not collect it as a test.

Everything after `test:e2e` goes to `e2e run`, so one file or one title runs
on a fresh stack:

```sh
bun run --cwd apps/web test:e2e tests/table-pipeline.e2e.ts
bun run --cwd apps/web test:e2e --grep "restore an earlier version"
```

The launcher creates free ports, a temporary SQLite database and workspace, and
fresh application keys. It starts FastAPI with `GRAFY_AUTH_DEV_LOGIN` and Next,
waits for readiness, runs e2e, and removes its own services and data.
It ignores inherited Grafy configuration and never loads the repository `.env`.
Reports remain under `apps/web/.e2e/`; traces and video are disabled because
recordings can contain session cookies. Do not upload runtime data or keys.

```sh
# Watch the same flow:
bun run --cwd apps/web test:e2e --headed
# Five independent runs, each with a new stack, stopping on the first failure:
for run in 1 2 3 4 5; do
  bun run --cwd apps/web test:e2e || exit 1
done
```

These flows cover the paths a person takes on a bare stack. Gestures and touch
(`tests/sheets.playwright.ts`), the sandbox spikes (`tests/canvas.playwright.ts`),
TIFF and tile rendering, the geo map, agent interactions, and anything that
needs a provider need other checks. Unit, backend, lint, type, and API contract
checks remain separate.

A Project's first dev-server page load compiles the route, so a cold stack
spends minutes before the first assertion; a flow takes one to two minutes on
top of that.

Framework docs ship in `apps/web/node_modules/e2e/docs`. Run
`cd apps/web && bun run e2e guide` for the installed version's guide.

## TIFF canvas verification

The TIFF test uses a running **local test** stack: the API with
`GRAFY_AUTH_DEV_LOGIN=true`, Next, MinIO and the internal tiler. Do not point it
at production: it uploads four artifacts and leaves a saved
`TIFF archive demonstration` Project for inspection. Configure the API and
read-only tiler account using the deployment guide's “Add the tiler” procedure,
with local ports and a separate bucket/account. Keep generated keys in ignored
local files. The test does not stop the stack.

Generate synthetic archival scans with the tiler's GDAL environment:

```sh
cd apps/tiler
uv run python scripts/create_canvas_fixtures.py ../../artifacts/e2e-tiff/fixtures
cd ../..
E2E_STACK_ORIGIN=http://127.0.0.1:3000 \
TIFF_FIXTURE_DIR="$PWD/artifacts/e2e-tiff/fixtures" \
bun run --cwd apps/web --bun test:e2e:tiff
```

The fixtures are a 12032 × 8192 RGB register, 16-bit grayscale, three pages,
and alpha. They contain invented records, not historical personal data.
The browser defaults to installed Chrome; set `TIFF_BROWSER_CHANNEL=chromium`
and install Playwright Chromium if needed. Tests sign in through dev login,
upload through the public upload API, save direct canvas cards and a checkpoint,
then exercise zoom, pointer pan and page navigation. Network URLs and phase counts
are retained in `artifacts/e2e-tiff/requests.json`, with canvas and zoom PNGs.
Wrong-Workspace reads must return 403/404. Recording is off so session cookies
are not included. A passing source/type check does not substitute for this run.
