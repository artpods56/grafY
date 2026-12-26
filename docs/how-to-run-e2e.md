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
| `mcp-presence.e2e.ts` | Observe a token-backed edit and follow the agent on the canvas. |
| `mcp-views.e2e.ts` | Follow selection changes, take over locally and close the session. |
| `mcp-renders.e2e.ts` | Compare server-rendered images with Workbench state. |
| `mcp-reviews.e2e.ts` | Read 50 distinct crops from a synthetic sheet, file proposals, reopen a crop after session close, then accept, correct, reject and hand back records. |
| `canvas-graphs.e2e.ts` | Name a Graph around a step, check that a new step stays loose, isolate, fold, run, move and rename the frame, add a second Graph, then delete one with its steps and undo. |
| `project-view-route.e2e.ts` | Open a Project View from the canvas and from a direct Use link; neither address names a Graph. |
| `view-use.e2e.ts` | Pick a related candidate in Edit, approve another record in Use, then revoke the reviewer's grant. Both saves check the submitted evidence against the queue. |
| `view-reconnect.e2e.ts` | Run one Graph, replace a View's producer, save a decision in Use and rerun it after an ordinal change and a change to the reviewed text. |
| `core-flow.e2e.ts` | Sign in through the SSO button, create and save a Project, add a Text input, run after a live edit, open Review of the output. |
| `projects-lifecycle.e2e.ts` | Rename, file into a folder, star, duplicate, archive and restore, and move a Project to Trash and restore it on the Projects page. |
| `team-members.e2e.ts` | Create a Team, invite a second person, cancel, invite again, accept as viewer, promote to editor, remove; the server's answer is checked after each state. |
| `table-pipeline.e2e.ts` | Upload a CSV, read it as a table, run, read the Table in Review, download it as CSV. |
| `answer-format.e2e.ts` | Pull a wire from the empty Answer format input of Extract structured data, pick a new format, name its first field, and check the wire follows the saved card. |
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

## Accessibility scans

`bun run --cwd apps/web test:a11y` runs Playwright with `@axe-core/playwright`
against its own disposable stack, built like the pilot's (free ports, temporary
SQLite database, fresh keys, dev login, no `.env`). It needs the same setup as
the pilot plus Playwright's Chromium (`bunx playwright install chromium` in
`apps/web`). Run one invocation at a time; arguments after the script go to
`playwright test` (for example `-g keyboard`). `bun scripts/run-a11y.mjs --serve`
starts the stack and waits, to iterate on a spec by hand with `E2E_STACK_ORIGIN`.

- `tests/sandbox.a11y.playwright.ts`: the `/sandbox` UI kit and credentials spikes.
- `tests/screens.a11y.playwright.ts`: the Projects list, the workbench (empty
  canvas, Add step picker, a canvas with a step) and the Stage, in light and dark.
- `tests/keyboard.a11y.playwright.ts`: open a Project, add a step and open two
  dialogs with the keyboard alone, asserting focus returns to its source on Esc.

Scans run axe with the WCAG 2.0/2.1 A and AA tags. A violation fails the test
unless `tests/fixtures/a11y-exceptions.ts` lists it with a rule, a selector and a
reason. Keep that list short and dated by cause: delete an entry when its cause
is fixed. A TIFF scan needs the tiler and MinIO, which this stack does not start.


## Run the historian workflow

```sh
bun run --cwd apps/web test:e2e tests/mcp-presence.e2e.ts tests/mcp-views.e2e.ts tests/mcp-renders.e2e.ts tests/mcp-reviews.e2e.ts
```

The client uses a disposable token. The known labels and coordinates test
image transport, provenance and human review. They do not measure OCR accuracy
or the quality of a model's historical identifications.
