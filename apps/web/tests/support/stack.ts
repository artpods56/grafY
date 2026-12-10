import { randomBytes } from "node:crypto";
import { test as base } from "@e2e-dev/web";
import { expect, type Locator, type Screen } from "e2e";

/**
 * Shared fixtures for the flows that run on the disposable stack
 * (`scripts/run-e2e.mjs`). Not a test file: the name does not end in `.e2e.ts`.
 *
 * Every test signs in as its own dev-login user. Dev login (`GRAFY_AUTH_DEV_LOGIN`)
 * provisions `<name>@grafy.local` on first use, and each user owns a personal
 * Workspace, so tests share one stack without sharing data and run in any order.
 * `core-flow` keeps signing in through the "Continue with SSO" button because
 * that button is what it covers.
 */

const SIGN_IN_PATH = "/api/v1/auth/oidc/login";

/** A dev-login name no other test on this stack has used (`[a-z0-9-]`, at most 32). */
export function uniquePerson(prefix = "e2e"): string {
  return `${prefix}-${randomBytes(5).toString("hex")}`;
}

/** Dev login as `person`; the API answers with a redirect to `returnPath`. */
export function devLoginPath(person: string, returnPath = "/"): string {
  const query = new URLSearchParams({ return_path: returnPath, as: person });
  return `${SIGN_IN_PATH}?${query}`;
}

/** The JSON a person's API calls return, with the status it came with. */
export interface ApiResult<T = unknown> {
  readonly status: number;
  readonly body: T;
}

/**
 * A signed-in API client for a person who is not the one in the browser. It
 * keeps its own cookie jar and sends the Origin and CSRF headers a browser
 * would, so the routes see an ordinary session.
 */
export interface PersonApi {
  readonly person: string;
  get<T = unknown>(path: string): Promise<ApiResult<T>>;
  send<T = unknown>(
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<ApiResult<T>>;
}

function cookiePair(setCookie: string): [string, string] | null {
  const pair = setCookie.split(";", 1)[0] ?? "";
  const separator = pair.indexOf("=");
  if (separator < 1) return null;
  return [pair.slice(0, separator), pair.slice(separator + 1)];
}

async function signInPerson(
  origin: string,
  person: string,
): Promise<PersonApi> {
  const jar = new Map<string, string>();
  const login = await fetch(`${origin}${devLoginPath(person)}`, {
    redirect: "manual",
  });
  for (const header of login.headers.getSetCookie()) {
    const pair = cookiePair(header);
    if (pair) jar.set(pair[0], pair[1]);
  }
  const csrf = jar.get("grafy_csrf");
  if (login.status >= 400 || !csrf) {
    throw new Error(`Dev login as ${person} failed (HTTP ${login.status})`);
  }
  const request = async <T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<ApiResult<T>> => {
    const headers: Record<string, string> = {
      cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
      origin,
    };
    if (method !== "GET") headers["x-csrf-token"] = csrf;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`${origin}/api${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : null) as T,
    };
  };
  return {
    person,
    get: (path) => request("GET", path),
    send: (method, path, body) => request(method, path, body),
  };
}

export interface StackFixtures {
  /** A dev-login name unique to this test, used by `signIn()` by default. */
  person: string;
  /** Sign the browser in as `as` (default: this test's `person`). Resolves with the Workspace slug of the Projects page it lands on. */
  signIn: (as?: string) => Promise<string>;
  /** An API client signed in as someone other than the browser, for the other side of a membership. */
  apiAs: (person: string) => Promise<PersonApi>;
}

// A fixture sees only the fixtures of the `test` it extends, so `signIn` reads
// `person` through a second `extend`.
export const test = base
  .extend<Pick<StackFixtures, "person">>({
    person: async ({}, provide) => {
      await provide(uniquePerson());
    },
  })
  .extend<Omit<StackFixtures, "person">>({
    signIn: async ({ app, browser, screen, person }, provide) => {
      await provide(async (as = person) => {
        await app.open(devLoginPath(as));
        await expect(
          screen.getByRole("button", { name: "Account menu" }),
        ).toBeVisible({ timeout: 120_000 });
        await expect(browser).toHaveURL(/\/workspaces\/[^/]+\/projects$/, {
          timeout: 120_000,
        });
        const slug = /\/workspaces\/([^/]+)\/projects$/.exec(
          await browser.evaluate(() => window.location.pathname),
        )?.[1];
        if (!slug)
          throw new Error("Signed in, but no Workspace slug in the URL");
        return slug;
      });
    },
    apiAs: async ({ app }, provide) => {
      await provide((person) => signInPerson(app.baseUrl, person));
    },
  });

export { expect };

/** The test's own `Locator`/`Screen` types, re-exported for the helpers below. */
export type { Locator, Screen };
