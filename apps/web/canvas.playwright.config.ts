import { defineConfig, devices } from "@playwright/test";

const port = 3497;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests",
  testMatch: ["canvas.playwright.ts", "sheets.playwright.ts"],
  outputDir: "./output/playwright/canvas",
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: { baseURL },
  projects: [
    { name: "touch", use: { ...devices["iPhone 15"] } },
    { name: "desktop", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: `bun --bun run dev --hostname 127.0.0.1 --port=${port}`,
    env: { NEXT_PUBLIC_GRAFY_DEV_SESSION: "1" },
    url: `${baseURL}/sandbox/cell-canvas`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
  },
});
