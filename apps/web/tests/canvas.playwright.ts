import { expect, test } from "@playwright/test";

test("canvas textarea uses readable type on touch screens", async ({
  page,
  hasTouch,
}) => {
  await page.goto(
    "/sandbox/cell-canvas?nodes=text-input&zoom=1&freeze=1&theme=light",
    { waitUntil: "domcontentloaded" },
  );
  const inline = page.locator('[data-card-id="text-input"] textarea');
  await expect(inline).toHaveCSS("font-size", hasTouch ? "16px" : "9px");
  await expect(inline).toHaveCSS("height", "78px");

  await page.getByRole("button", { name: "Expand Text" }).click();
  const editor = page
    .getByRole("dialog")
    .getByRole("textbox", { name: "Text" });
  await expect(editor).toHaveCSS("font-size", hasTouch ? "16px" : "12px");
});
