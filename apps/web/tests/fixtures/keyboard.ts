import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Presses Tab until `target` holds focus, and fails if it never does. A control
 * a keyboard cannot reach is the defect, so a missing stop is the assertion.
 */
export async function tabTo(
  page: Page,
  target: Locator,
  maxPresses = 80,
): Promise<void> {
  for (let press = 0; press < maxPresses; press += 1) {
    if (await target.evaluate((node) => node === document.activeElement))
      return;
    await page.keyboard.press("Tab");
  }
  await expect(
    target,
    `Tab never reached the control in ${maxPresses} presses`,
  ).toBeFocused();
}
