#!/usr/bin/env bun
// Runs the Playwright accessibility suite against a disposable stack: a
// temporary SQLite database and workspace, fresh keys, free loopback ports,
// FastAPI with dev login, and Next. Same shape as run-e2e.mjs (which drives the
// `e2e` CLI instead of Playwright). Only PIDs spawned here are ever signalled.
//
//   bun run test:a11y [playwright args…]
//   bun run test:a11y --serve      # start the stack, print its origin, wait
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const WEB_ROOT = resolve(import.meta.dirname, "..");
const REPO_ROOT = resolve(WEB_ROOT, "..", "..");

function requirePath(label, path) {
  if (!existsSync(path)) throw new Error(`Missing ${label} at ${path}`);
}

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const { port } = server.address();
  await new Promise((resolveClose) => server.close(() => resolveClose()));
  return port;
}

// Inherited Grafy configuration never reaches the disposable stack.
function stackEnvironment(overrides) {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    if (name.startsWith("GRAFY_") || name.startsWith("NEXT_PUBLIC_GRAFY_")) {
      delete environment[name];
    }
  }
  return { ...environment, ...overrides };
}

function hasExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

function exitedWithin(child, ms) {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise((resolved) => {
    const timer = setTimeout(() => resolved(false), ms);
    child.once("exit", () => {
      clearTimeout(timer);
      resolved(true);
    });
  });
}

function run(label, command, args, options) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.error)
    throw new Error(`${label} could not start: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().slice(-4_000);
    throw new Error(`${label} failed with status ${result.status}:\n${detail}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const serveOnly = args.includes("--serve");
  const playwrightArgs = args.filter((arg) => arg !== "--serve");

  const python = join(REPO_ROOT, ".venv", "bin", "python");
  const alembicIni = join(REPO_ROOT, "alembic.ini");
  const playwrightCli = join(WEB_ROOT, "node_modules", "playwright", "cli.js");
  requirePath("API interpreter (run uv sync --locked)", python);
  requirePath("Alembic config", alembicIni);
  requirePath("Playwright CLI (run bun ci in apps/web)", playwrightCli);

  const services = [];
  const startService = (command, serviceArgs, options) => {
    const child = spawn(command, serviceArgs, {
      ...options,
      stdio: "inherit",
      detached: true,
    });
    services.push(child);
    return child;
  };
  const ready = async (url, child, timeout) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (hasExited(child)) {
        throw new Error(`Service exited before ${url} was ready`);
      }
      try {
        const response = await fetch(url, {
          signal: AbortSignal.timeout(2_000),
        });
        if (response.ok) return;
      } catch {
        /* Retry the readiness condition until its deadline. */
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`Service readiness timed out: ${url}`);
  };

  const [webPort, apiPort] = await Promise.all([freePort(), freePort()]);
  const origin = `http://127.0.0.1:${webPort}`;
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const runtimeRoot = mkdtempSync(join(tmpdir(), "grafy-a11y-"));

  // The keyboard and schema editor flows use steps from opt-in Packs.
  const catalogConfig = join(runtimeRoot, "catalog.toml");
  writeFileSync(
    catalogConfig,
    '[defaults]\nworkspace_packs = ["subgraphs", "ai"]\n',
  );

  const stackEnv = stackEnvironment({
    GRAFY_CATALOG_CONFIG: catalogConfig,
    GRAFY_COMMAND_HMAC_KEY: randomBytes(32).toString("hex"),
    GRAFY_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    GRAFY_AUTH_DEV_LOGIN: "true",
    GRAFY_PUBLIC_ORIGIN: origin,
    GRAFY_CORS_ORIGINS: origin,
    GRAFY_AUTH_COOKIE_SECURE: "false",
    GRAFY_LOG_LEVEL: "INFO",
    GRAFY_REQUIRE_SINGLE_API_OWNER: "true",
    PYTHONDONTWRITEBYTECODE: "1",
    E2E_STACK_ORIGIN: origin,
  });

  const problems = [];
  let testRun = null;
  let stoppedBy = null;
  let cleaning = null;

  // Signal one spawned group, SIGTERM first and SIGKILL when it lingers.
  const stopGroup = async (child, label) => {
    if (hasExited(child)) return;
    const stopped = exitedWithin(child, 10_000);
    process.kill(-child.pid, "SIGTERM");
    if (await stopped) return;
    const killed = exitedWithin(child, 10_000);
    process.kill(-child.pid, "SIGKILL");
    if (!(await killed))
      problems.push(`${label} pid ${child.pid} outlived SIGKILL`);
  };

  const removeStack = async () => {
    if (testRun) await stopGroup(testRun, "playwright");
    for (const child of services.reverse()) await stopGroup(child, "service");
    rmSync(runtimeRoot, { recursive: true, force: true });
  };
  const cleanup = () => (cleaning ??= removeStack());

  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ]) {
    process.on(signal, () => {
      stoppedBy ??= code;
      cleanup()
        .catch((error) => console.error(`[a11y] ${String(error)}`))
        .finally(() => process.exit(stoppedBy));
    });
  }

  try {
    run(
      "alembic upgrade head",
      python,
      ["-m", "alembic", "-c", alembicIni, "upgrade", "head"],
      { cwd: runtimeRoot, env: stackEnv },
    );

    const api = startService(
      python,
      [
        "-m",
        "uvicorn",
        "grafy_api.main:app",
        "--host",
        "127.0.0.1",
        "--port",
        String(apiPort),
      ],
      { cwd: runtimeRoot, env: stackEnv },
    );
    await ready(`${apiOrigin}/ready`, api, 120_000);
    const web = startService(
      process.execPath,
      [
        join(WEB_ROOT, "node_modules", "next", "dist", "bin", "next"),
        "dev",
        "--webpack",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(webPort),
      ],
      {
        cwd: WEB_ROOT,
        env: {
          ...stackEnv,
          GRAFY_API_UPSTREAM: apiOrigin,
          NEXT_TELEMETRY_DISABLED: "1",
          NEXT_PUBLIC_GRAFY_DEV_SESSION: "",
        },
      },
    );
    await ready(`${origin}/`, web, 240_000);

    if (serveOnly) {
      console.log(`[a11y] stack ready at ${origin} (Ctrl-C stops it)`);
      await new Promise(() => {});
    }

    testRun = spawn(
      "node",
      [
        playwrightCli,
        "test",
        "--config",
        "a11y.playwright.config.ts",
        ...playwrightArgs,
      ],
      { cwd: WEB_ROOT, env: stackEnv, stdio: "inherit", detached: true },
    );
    const status = await new Promise((resolved, rejected) => {
      testRun.once("error", rejected);
      testRun.once("exit", (code, signal) =>
        resolved(signal ? `signalled ${signal}` : code),
      );
    });

    await cleanup();
    if (problems.length > 0)
      console.error(`[a11y] cleanup: ${problems.join("; ")}`);
    if (stoppedBy !== null) return stoppedBy;
    if (problems.length > 0) return 1;
    return typeof status === "number" ? status : 1;
  } catch (error) {
    await cleanup().catch((cleanupError) =>
      problems.push(`teardown could not finish: ${cleanupError.message}`),
    );
    console.error(
      `[a11y] ${error.message}${problems.length ? `\nCleanup: ${problems.join("; ")}` : ""}`,
    );
    return stoppedBy ?? 1;
  }
}

process.exitCode = await main();
