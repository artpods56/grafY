# Analyze the web bundle

Use this when a route feels heavy or after adding a dependency to `apps/web`.

```sh
just web-analyze          # next build --webpack with ANALYZE=true
open apps/web/.next/analyze/client.html
just web-bundle-budget    # initial JS per route against the budget
```

`just web-analyze` is a full production build, so it takes a few minutes. The
reports (`client.html`, `nodejs.html`, `edge.html`) land in `apps/web/.next/analyze/`,
which is gitignored with the rest of `.next`. `client.html` is the one that shows
what a browser downloads.

## The budget

`apps/web/bundle-budget.json` holds a ceiling per route, in KB of gzip. The check
(`apps/web/scripts/check-bundle-size.mjs`) sums every `.js` chunk the route loads
before any `next/dynamic` or `import()` boundary: the framework files from
`build-manifest.json` plus the chunks in the route's
`page_client-reference-manifest.js`. It reads a finished build, so run a build first.
It is not part of `just check` or CI: it needs the build that `just build` already
makes, but a hard gate on bundle size is a decision for the team, not a default.

- A route over its ceiling fails the check. Open `client.html`, find the module
  that arrived in an initial chunk, and move it behind `next/dynamic` (a React
  component) or `import()` (a library used from an event handler).
- If the weight is intended, raise the ceiling in the same change and say why.
- When a change makes a route lighter, lower its ceiling so the gain stays.
- Every route sits under the same root layout, so the shared framework chunks count
  towards each number. A 10 KB move in a shared chunk moves all of them.

## What is deliberately lazy

The Workspace rail uses the Workbench panel registry for icons and titles.
Keep panel bodies behind their own imports so opening Projects never pulls in
the Library tree, node catalog, graph outline and run history. The settings
dialog also loads its sections on first use.

The Stage session stays mounted to handle navigation, view links, presence
and unsaved edits. Its pane renderers load when a view opens. Import pane
state from `stage-pane-context` and labels from `stage-pane-title` or
`stage-lineage-labels` so the canvas does not load a review editor to name
a pane. A collapsed collection likewise needs only the card until it opens.

MapLibre (`GeoMapPreview`, loaded by `geo-map-artifact-renderer.tsx` through
`next/dynamic` with `ssr: false`), OpenSeadragon (`import("openseadragon")` in
`TiffArtifactView`) and `modern-screenshot` (`import()` in feedback capture). A
static `import maplibregl from "maplibre-gl"` anywhere on the workbench path
pulls MapLibre back into the Project routes' initial JS. Files that need only the
types use `import type`.

MapLibre's worker is served from `public/maplibre-gl-csp-worker.js` (copied by the
`postinstall` script `scripts/copy-maplibre-worker.mjs`). `GeoMapPreview` assigns
`maplibregl.workerUrl` at module scope, so the URL is set when the lazy chunk loads
and before the first `new maplibregl.Map(...)`.
