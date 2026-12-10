import { test } from "@playwright/test";

import { expectNoA11yViolations } from "./fixtures/a11y";
import { signIn } from "./fixtures/session";

// Sandbox spikes render real kit and chrome with recorded data. They need a
// session on this stack but no Project.
const SPIKES = ["ui-kit", "credentials"] as const;

for (const scheme of ["light", "dark"] as const) {
  for (const spike of SPIKES) {
    test(`sandbox ${spike} (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await signIn(page);
      await page.goto(`/sandbox/${spike}`);
      await page.waitForLoadState("networkidle");
      await expectNoA11yViolations(page, {
        name: `/sandbox/${spike} ${scheme}`,
      });
    });
  }
}
