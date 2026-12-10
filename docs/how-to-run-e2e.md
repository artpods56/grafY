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

The single test signs in through the API's dev login, creates and saves a
Project with a Graph, adds a builtin Text input, runs it, and checks its
successful execution status. No model, provider login, API key, or agent step is
configured.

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

This pilot covers only the basic flow;
responsive layouts, gestures, artifact management, and agent interactions need
manual checks. Unit, backend, lint, type, and API contract checks remain separate.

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
