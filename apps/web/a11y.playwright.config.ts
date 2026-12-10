import { defineConfig } from "@playwright/test";

// Runs against the disposable stack that `bun run test:a11y`
// (scripts/run-a11y.mjs) starts and exports as E2E_STACK_ORIGIN.
export default defineConfig({
  testDir: "./tests",
  testMatch: "*.a11y.playwright.ts",
  outputDir: "./output/playwright/a11y",
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: {
    baseURL: process.env.E2E_STACK_ORIGIN,
    actionTimeout: 15_000,
    viewport: { width: 1440, height: 900 },
    trace: "off",
    video: "off",
  },
});
