import { expect, test, type Page } from "@playwright/test";

import { expectNoA11yViolations } from "./fixtures/a11y";
import { SHELL_EXCEPTIONS } from "./fixtures/a11y-exceptions";
import { createProject } from "./fixtures/api";
import { signIn } from "./fixtures/session";

const roads = {
  name: "roads.geojson",
  mimeType: "application/geo+json",
  buffer: Buffer.from(
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "Długa" },
          geometry: {
            type: "LineString",
            coordinates: [
              [18.64, 54.35],
              [18.66, 54.36],
            ],
          },
        },
      ],
    }),
  ),
};

const viewports = {
  desktop: { width: 1440, height: 900 },
  compact: { width: 390, height: 750 },
} as const;

/** Opens the dialog from the dock, or from the Add sheet on a phone. */
async function openDialog(page: Page, size: keyof typeof viewports) {
  const source =
    size === "compact"
      ? page.getByRole("dialog", { name: "Add", exact: true })
      : page.getByRole("complementary", { name: "Canvas actions" });
  if (size === "compact") {
    await page
      .getByRole("navigation", { name: "Project tabs" })
      .getByRole("button", { name: "Add", exact: true })
      .click();
  }
  await source
    .getByRole("button", { name: "Add map layer", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Add map layer" });
  await expect(dialog).toBeVisible();
  return dialog;
}

for (const scheme of ["light", "dark"] as const) {
  for (const size of ["desktop", "compact"] as const) {
    test(`add map layer dialog (${scheme}, ${size})`, async ({ page }) => {
      await page.emulateMedia({
        colorScheme: scheme,
        reducedMotion: "reduce",
      });
      await page.setViewportSize(viewports[size]);
      await signIn(page);
      const project = await createProject(
        page,
        `Map layer ${scheme} ${size} ${Date.now()}`,
      );
      await page.goto(project.path);
      const dialog = await openDialog(page, size);
      const scan = (name: string) =>
        expectNoA11yViolations(page, {
          name: `add map layer, ${name} (${scheme}, ${size})`,
          include: '[role="dialog"]',
          exceptions: SHELL_EXCEPTIONS,
        });

      for (const tab of [
        "Vector (GeoJSON)",
        "GeoPackage",
        "Raster (GeoTIFF)",
        "WMS",
        "WFS",
      ]) {
        await dialog.getByRole("tab", { name: tab }).click();
        await scan(tab);
        if (tab === "WMS") {
          await dialog.getByRole("button", { name: "More options" }).click();
          await scan("WMS, more options");
        }
      }
      await dialog.getByRole("button", { name: "More options" }).click();
      await scan("WFS, more options");

      // The tab rail is one tab stop and arrows move along it.
      await dialog.getByRole("tab", { name: "WFS" }).press("Home");
      const first = dialog.getByRole("tab", { name: "Vector (GeoJSON)" });
      await expect(first).toBeFocused();
      await first.press(size === "compact" ? "ArrowRight" : "ArrowDown");
      await expect(
        dialog.getByRole("tab", { name: "GeoPackage" }),
      ).toBeFocused();
      await first.click();

      await dialog.locator('input[type="file"]').setInputFiles(roads);
      await expect(
        dialog.getByText("roads.geojson", { exact: true }),
      ).toBeVisible();
      await scan("a ready file");
      await expect(
        dialog.getByRole("button", { name: "Add layer" }),
      ).toBeInViewport();
      await dialog.getByRole("button", { name: "Add layer" }).click();
      await expect(dialog).toBeHidden();

      // The file's card, its Vector layer step and a new map.
      const cards = page.locator('[data-cell-card="true"]');
      await expect(cards).toHaveCount(3);
      const boxes = await cards.evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect().toJSON()),
      );
      const ordered = boxes.sort((a, b) => a.x - b.x);
      for (let index = 1; index < ordered.length; index += 1) {
        expect(ordered[index]!.x).toBeGreaterThan(ordered[index - 1]!.right);
      }
    });
  }
}
