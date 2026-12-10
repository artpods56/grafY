/**
 * Compare the initial client JS of each route in `.next` with `bundle-budget.json`.
 *
 * "Initial JS" of a route is every `.js` chunk the browser loads before any
 * `next/dynamic` or `import()` boundary: the root main files and polyfills from
 * `build-manifest.json`, plus every chunk the route's
 * `page_client-reference-manifest.js` lists for its client modules (layouts
 * included). Lazy chunks are in neither list, which is the point: a heavy viewer
 * moved behind `next/dynamic` leaves the number, and a static import that pulls it
 * back in makes the number jump.
 *
 * Sizes are gzip bytes (what a browser downloads), measured by compressing the built
 * files here. The budget is a ceiling, not a target: lower the number when a change
 * makes a route smaller, and raise it in the same PR that adds weight on purpose.
 *
 * Needs a finished `next build --webpack`; `bun run analyze` also works.
 * Run with: bun run check:bundle   (add --json for machine-readable output)
 */
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { gzipSync } from "node:zlib";

const APP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const NEXT_DIR = path.join(APP_ROOT, ".next");
const BUDGET_FILE = path.join(APP_ROOT, "bundle-budget.json");

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function gzipBytes(chunk) {
  // Route-segment chunks are URL-encoded in the manifest: %5BworkspaceSlug%5D.
  return gzipSync(readFileSync(path.join(NEXT_DIR, decodeURIComponent(chunk))))
    .length;
}

/** Evaluates `globalThis.__RSC_MANIFEST["<route>"] = {...}` and returns the object. */
function readClientManifest(file) {
  const sandbox = { globalThis: { __RSC_MANIFEST: {} } };
  vm.runInNewContext(readFileSync(file, "utf8"), sandbox);
  return Object.values(sandbox.globalThis.__RSC_MANIFEST)[0];
}

/** `clientModules[*].chunks` alternates chunk id and file: ["2687", "static/chunks/2687-x.js"]. */
function routeChunks(manifest) {
  const chunks = new Set();
  for (const clientModule of Object.values(manifest.clientModules)) {
    for (const entry of clientModule.chunks) {
      if (entry.endsWith(".js")) chunks.add(entry);
    }
  }
  return chunks;
}

const buildManifest = readJson(path.join(NEXT_DIR, "build-manifest.json"));
const sharedChunks = [
  ...buildManifest.rootMainFiles,
  ...buildManifest.polyfillFiles,
];
const budget = readJson(BUDGET_FILE);

const rows = [];
for (const [route, limit] of Object.entries(budget.routes)) {
  const manifestFile = path.join(
    NEXT_DIR,
    "server/app",
    route === "/" ? "" : route,
    "page_client-reference-manifest.js",
  );
  const chunks = new Set([
    ...sharedChunks,
    ...routeChunks(readClientManifest(manifestFile)),
  ]);
  let gzip = 0;
  for (const chunk of chunks) gzip += gzipBytes(chunk);
  rows.push({ route, chunks: chunks.size, gzip, max: limit.maxGzipKB * 1024 });
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const kb = (bytes) => (bytes / 1024).toFixed(1).padStart(8);
  console.log(`${"route".padEnd(54)} chunks  gzip KB  budget KB`);
  for (const row of rows) {
    console.log(
      `${row.route.padEnd(54)} ${String(row.chunks).padStart(6)} ${kb(row.gzip)} ${kb(row.max)}`,
    );
  }
}

const over = rows.filter((row) => row.gzip > row.max);
for (const row of over) {
  const by = ((row.gzip - row.max) / 1024).toFixed(1);
  console.error(
    `${row.route}: initial JS is ${by} KB gzip over its budget. Find the static import with ` +
      "`bun run analyze` (.next/analyze/client.html). If the weight is intended, raise " +
      "bundle-budget.json in this change.",
  );
}
process.exit(over.length > 0 ? 1 : 0);
