import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";

const url = process.env.E2E_STACK_ORIGIN;
if (!url)
  throw new Error("Run bun run test:e2e:phone to start the disposable stack.");

/**
 * The phone pilot (§15.3): the core flow at 390×844 with an iPhone user
 * agent, driven with clicks. The runner runs every test on every target and
 * `web()` has no touch option, so the phone flow is its own config; touch-only
 * behaviour lives in `tests/sheets.playwright.ts`.
 */
export default {
  targets: [
    {
      name: "phone",
      engine: web({
        viewport: { width: 390, height: 844 },
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      }),
      app: { url },
    },
  ],
  tests: "tests/core-flow-phone.e2e.ts",
  workers: 1,
  retries: 0,
  timeout: 300_000,
  actionTimeout: 120_000,
  assertionTimeout: 30_000,
  // Recordings can include session cookies. Keep them off on CI and local runs.
  trace: "off",
  video: "off",
} satisfies E2EConfig;
