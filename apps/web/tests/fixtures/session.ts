import { expect, type Page } from "@playwright/test";

/** Signs in through the stack's dev login and waits for the account menu. */
export async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "Continue with SSO" }).click();
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible({
    timeout: 120_000,
  });
}
