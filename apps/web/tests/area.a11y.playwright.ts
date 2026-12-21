import { test, expect } from "@playwright/test";
import { savedTiffCanvas } from "./fixtures/tiff";
import { expectNoA11yViolations } from "./fixtures/a11y";
import { SHELL_EXCEPTIONS } from "./fixtures/a11y-exceptions";

// A blank 512 px square. The disposable API has no tiler.
const scan = Buffer.from(
  "SUkqADwAAAB4nO3BAQEAAACAkP+r6wgKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABh/wodyCQAAAQMAAQAAAAACAAABAQMAAQAAAAACAAACAQMAAQAAAAEAAAADAQMAAQAAAAgAAAAGAQMAAQAAAAEAAAARAQQAAQAAAAgAAAAWAQMAAQAAAAACAAAXAQQAAQAAADQAAAAcAQMAAQAAAAEAAAAAAAAA",
  "base64",
);
const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAgAAAAIAAQAAAADcA+lXAAAA9ElEQVR4nO3QoQEDQBDDMDf779yCH+FIgcwjkM+3WzvuAwQI4IPXOjZAgAABfPBaxwYIECCAD17r2AABAgTwwWsdGyBAgAA+eK1jAwQIEMAHr3VsgAABAvjgtY4NECBAAB+81rEBAgQI4IPXOjZAgAABfPBaxwYIECCAD17r2AABAgTwwWsdGyBAgAA+eK1jAwQIEMAHr3VsgAABAvjgtY4NECBAAB+81rEBAgQI4IPXOjZAgAABfPBaxwYIECCAD17r2AABAgTwwWsdGyBAgAA+eK1jAwQIEMAHr3VsgAABAvjgtY4NECBAAB+81rEBAvQHwA8V2wT/6I/zKgAAAABJRU5ErkJggg==",
  "base64",
);
test("Select area keeps its layout and supports pointer and keyboard editing", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.request.get("/api/v1/auth/oidc/login", { maxRedirects: 0 });
  const { url } = await savedTiffCanvas(page, ["scan.tif"], async () => scan);
  const frame = { col: 0, row: 0, width: 512, height: 512 };
  const infoReady = Promise.withResolvers<void>();
  let editing = false;
  await page.route("**/artifacts/*/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (editing && path.endsWith("/image/info")) await infoReady.promise;
    if (path.endsWith("/image/info"))
      return route.fulfill({
        json: {
          width: 512,
          height: 512,
          page_count: 1,
          tile_size: 512,
          min_level: 9,
          max_level: 9,
          tile_format: "png",
          has_alpha: false,
          georeferenced: false,
          frame,
          extent: frame,
        },
      });
    if (path.endsWith("/thumbnail") || path.includes("/image/tiles/"))
      return route.fulfill({ contentType: "image/png", body: picture });
    await route.continue();
  });
  await page.goto(url);
  const card = page.locator('[data-artifact-preview="tiff"]');
  await expect(card).toBeVisible();
  await card.click();
  await page.keyboard.press("f");
  editing = true;
  const select = page.getByRole("button", { name: "Select area", exact: true });
  await expect(select).toBeVisible();
  await select.click();
  const controls = page.locator(
    '[data-pane-slot="sub-header"],[data-pane-slot="tool-rail"],[data-pane-slot="viewport-bar"]',
  );
  const boxes = () =>
    controls.evaluateAll((els) =>
      els.map((el) => {
        // The Stage scales in on entry. Compare layout before that transform.
        const { offsetLeft, offsetTop, offsetWidth, offsetHeight } =
          el as HTMLElement;
        return { offsetLeft, offsetTop, offsetWidth, offsetHeight };
      }),
    );
  await expect(controls).toHaveCount(3);
  const initial = await boxes();
  await expect(
    page.getByRole("button", { name: "Use this area" }),
  ).toBeDisabled();
  infoReady.resolve();
  const target = page.getByRole("application", {
    name: /area selected|Selected area/,
  });
  await expect(target).toBeVisible();
  expect(await boxes()).toEqual(initial);
  const box = await target.boundingBox();
  if (!box) throw Error("Missing editor");
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  async function drag(fromX: number, fromY: number, toX: number, toY: number) {
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(toX, toY, { steps: 5 });
    await page.mouse.up();
  }
  await drag(x - 120, y - 100, x + 120, y + 100);
  const fields = page.locator('[data-pane-slot="viewport-bar"] input');
  const values = () =>
    fields.evaluateAll((inputs) =>
      inputs.map((input) => Number((input as HTMLInputElement).value)),
    );
  const drawn = await values();
  expect(drawn).toHaveLength(4);
  await drag(x, y, x + 30, y + 20);
  const moved = await values();
  expect(moved[0]!).toBeGreaterThan(drawn[0]!);
  expect(moved.slice(2)).toEqual(drawn.slice(2));
  await drag(x + 150, y + 120, x + 190, y + 160);
  const resized = await values();
  expect(resized.slice(0, 2)).toEqual(moved.slice(0, 2));
  expect(resized[2]!).toBeGreaterThan(moved[2]!);
  await target.press("Alt+ArrowRight");
  await expect(fields.nth(2)).toHaveValue(String(resized[2]! + 1));
  await expectNoA11yViolations(page, {
    name: "Select area",
    exceptions: SHELL_EXCEPTIONS,
  });
  // Two real touch contacts should move the camera without moving the area.
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 2,
  });
  const pinch = (
    type: "touchStart" | "touchMove",
    center: number,
    radius: number,
  ) =>
    touch.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: [
        { id: 1, x: center - radius, y },
        { id: 2, x: center + radius, y },
      ],
    });
  const edge = target
    .locator("..")
    .locator('svg rect[stroke-width="4.5"]')
    .first();
  const before = (await edge.boundingBox())!;
  const kept = await values();
  await pinch("touchStart", x, 70);
  await pinch("touchMove", x, 100);
  await expect
    .poll(async () => (await edge.boundingBox())!.width)
    .toBeGreaterThan(before.width);
  const zoomed = (await edge.boundingBox())!;
  await pinch("touchMove", x + 36, 100);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect
    .poll(async () => (await edge.boundingBox())!.x)
    .toBeGreaterThan(zoomed.x);
  expect(await values()).toEqual(kept);
  await touch.detach();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(target).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Use this area" }),
  ).toBeInViewport();
  await page.setViewportSize({ width: 390, height: 750 });
  await expect(fields.first()).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Use this area" }),
  ).toBeInViewport();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(target).toHaveCount(0);
});
