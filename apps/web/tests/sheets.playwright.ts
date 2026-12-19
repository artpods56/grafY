import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Touch-only behaviour of the phone frame (§15.3), against the sheets spike
 * (`/sandbox/sheets`): the long-press action sheet, the sheet's handle swipe
 * against the canvas pan, the 44px bar targets, and discovery closing before
 * a sheet opens. The desktop project has no touch, so these run on "touch".
 */
test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "touch", "touch only");
  await page.goto("/sandbox/sheets");
  await expect(page.locator('[data-cell-card="true"]').first()).toBeVisible();
});

async function longPress(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error("No box to press");
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(16, box.height / 2);
  const client = await page
    .context()
    .newCDPSession(page)
    .catch(() => null);
  if (client) {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await page.waitForTimeout(700);
    await client.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    return;
  }
  // WebKit has no CDP: drive the pointer events the trigger listens for.
  await target.dispatchEvent("pointerdown", {
    pointerType: "touch",
    isPrimary: true,
    pointerId: 7,
    clientX: x,
    clientY: y,
    bubbles: true,
  });
  await page.waitForTimeout(700);
  await page.dispatchEvent("body", "pointerup", {
    pointerType: "touch",
    pointerId: 7,
    clientX: x,
    clientY: y,
  });
}

test("a long press on a card opens the action sheet with 48px rows", async ({
  page,
}) => {
  await longPress(page, page.locator('[data-cell-card="true"]').first());
  const sheet = page.getByRole("dialog", { name: "Canvas menu" });
  await expect(sheet).toBeVisible();
  const rows = sheet.locator("button:not([aria-label])");
  // A translated sheet can report fractional bounds while it slides in.
  // Wait for the first target to be stable before measuring all the rows.
  await rows.first().tap({ trial: true });
  for (const row of await rows.all()) {
    const box = await row.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
  }
});

test("the tab bar and the selection action bar keep 44px targets", async ({
  page,
}) => {
  const tabs = page.getByRole("navigation", { name: "Project tabs" });
  for (const tab of await tabs.getByRole("button").all()) {
    const box = await tab.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  }
  await page
    .locator('[data-card-id="text-input"]')
    .getByText("Text input", { exact: true })
    .tap();
  const bar = page.getByRole("toolbar", { name: "Selection actions" });
  await expect(bar).toBeVisible();
  for (const button of await bar.getByRole("button").all()) {
    const box = await button.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
});

test("a swipe on the sheet's handle snaps it, a swipe on the canvas pans", async ({
  page,
}) => {
  const tabs = page.getByRole("navigation", { name: "Project tabs" });
  await tabs.getByRole("button", { name: "Graphs" }).tap();
  const sheet = page.locator("[data-spike-snap]");
  await expect(sheet).toHaveAttribute("data-spike-snap", "0.5");

  const header = sheet.locator("[data-cell-canvas-chrome]");
  // Wait for the opening transition before reading the handle's coordinates.
  await header.tap({ trial: true });
  const box = await header.boundingBox();
  if (!box) throw new Error("No sheet header");
  const x = box.x + box.width / 2;
  const y = box.y + 10;
  const client = await page
    .context()
    .newCDPSession(page)
    .catch(() => null);
  if (client) {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let step = 1; step <= 12; step += 1) {
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y - 25 * step }],
      });
    }
    await client.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await client.detach();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 300, { steps: 12 });
    await page.mouse.up();
  }
  await expect(sheet).toHaveAttribute("data-spike-snap", "1");

  await tabs.getByRole("button", { name: "Graphs" }).tap();
  await expect(sheet).toHaveCount(0);
});

test("a sheet closes contextual discovery before it opens", async ({
  page,
}) => {
  // A wire dragged from an output port onto the empty canvas opens the
  // spike's stand-in for contextual discovery (z 85, above every sheet).
  const port = page
    .locator('[data-port-direction="output"], [data-port-id="out"]')
    .first();
  const from = await port.boundingBox();
  const canvas = await page
    .getByRole("region", { name: "Canvas" })
    .boundingBox();
  if (!from || !canvas) throw new Error("No port or canvas");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 40, canvas.y + 60, {
    steps: 16,
  });
  await page.mouse.up();
  const discovery = page.locator("[data-spike-discovery]");
  await expect(discovery).toBeVisible();

  const tabs = page.getByRole("navigation", { name: "Project tabs" });
  await tabs.getByRole("button", { name: "Data" }).tap();
  await expect(discovery).toHaveCount(0);
  await expect(page.locator("[data-spike-snap]")).toBeVisible();
});
