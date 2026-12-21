import { test, expect } from "@playwright/test";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { savedTiffCanvas } from "./fixtures/tiff";
import { signIn } from "./fixtures/session";

test("real TIFF artifacts on a saved canvas", async ({ page }) => {
  const fixtures = process.env.TIFF_FIXTURE_DIR;
  if (!fixtures || !process.env.E2E_STACK_ORIGIN)
    throw new Error(
      "Set TIFF_FIXTURE_DIR and E2E_STACK_ORIGIN; see docs/how-to-run-e2e.md",
    );
  const evidence = resolve("../../artifacts/e2e-tiff");
  await mkdir(evidence, { recursive: true });
  await signIn(page);
  await page.getByRole("button", { name: "Account menu" }).click();
  const account = page.getByRole("menu", { name: "Account menu" });
  await expect(account).toContainText("dev@grafy.local");
  await account.press("Escape");
  const { url, artifacts } = await savedTiffCanvas(
    page,
    [
      "register-rgb.tif",
      "register-gray16.tif",
      "register-pages.tif",
      "register-alpha.tif",
    ],
    (name) => readFile(resolve(fixtures, name)),
  );
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/image/")) requests.push(request.url());
  });
  await page.goto(url);
  // Selection leaves the thumbnail draggable until the hand tool is pressed.
  const cards = page.locator('[data-artifact-preview="tiff"]');
  await expect(cards).toHaveCount(4);
  await page.getByRole("button", { name: "Fit to screen" }).click();
  const selectScan = async (filename: string) => {
    const card = cards.filter({
      has: page.getByAltText(filename, { exact: true }),
    });
    await card.click();
    await expect(card.locator("[data-tiff-viewport]")).toHaveCount(0);
    await card.getByRole("button", { name: "Pan and zoom" }).click();
    const scan = page.getByRole("region", { name: filename + " scan" });
    await expect(scan.locator("[data-tiff-viewport]")).toBeVisible();
    await expect(
      scan.getByRole("button", { name: "Zoom in", exact: true }),
    ).toBeEnabled();
    await expect(scan.getByText("Loading image…", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      scan.getByText("This file cannot be displayed.", { exact: true }),
    ).toHaveCount(0);
    return scan;
  };
  await selectScan("register-gray16.tif");
  await selectScan("register-alpha.tif");
  const first = await selectScan("register-rgb.tif");
  const tileUrls = () => requests.filter((url) => url.includes("/tiles/"));
  const initial = requests.slice();
  const zoomIn = first.getByRole("button", { name: "Zoom in", exact: true });
  // One step still shows tiles from the fitted view. Three steps reach a
  // level where a drag across the card has to fetch new tiles.
  for (let step = 0; step < 3; step += 1) {
    const before = tileUrls().length;
    await zoomIn.click();
    await expect.poll(() => tileUrls().length).toBeGreaterThan(before);
  }
  await expect
    .poll(async () => {
      const mark = tileUrls().length;
      await new Promise((resolveQuiet) => setTimeout(resolveQuiet, 500));
      return tileUrls().length === mark;
    })
    .toBe(true);
  await page.screenshot({ path: resolve(evidence, "zoom.png") });
  const zoom = requests.slice(initial.length);
  const box = await first.locator("[data-tiff-viewport]").boundingBox();
  if (!box) throw new Error("No image viewport");
  const tilesBeforePan = tileUrls().length;
  const requestsBeforePan = requests.length;
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.7, {
    steps: 24,
  });
  await page.mouse.up();
  await expect.poll(() => tileUrls().length).toBeGreaterThan(tilesBeforePan);
  const pan = requests.slice(requestsBeforePan);
  const pages = await selectScan("register-pages.tif");
  await pages.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(page.getByText("Page 2 of 3", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      requests.some((url) => url.includes("/tiles/") && url.endsWith("page=1")),
    )
    .toBeTruthy();
  await page.screenshot({ path: resolve(evidence, "canvas.png") });
  const denied = await page.request.get(
    `/api/v1/workspaces/${randomUUID()}/artifacts/${artifacts[0]?.id}/image/info`,
  );
  expect([403, 404]).toContain(denied.status());
  await writeFile(
    resolve(evidence, "requests.json"),
    JSON.stringify(
      {
        url: new URL(url, process.env.E2E_STACK_ORIGIN).href,
        initial,
        zoom,
        pan,
        all: requests,
        wrongWorkspaceStatus: denied.status(),
      },
      null,
      2,
    ),
  );
});
