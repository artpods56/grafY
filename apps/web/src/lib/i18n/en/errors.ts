import type { Catalog } from "../catalog";

/** What an error boundary, an `error.tsx` and a failed dialog or card say. */
export const errors = {
  "app.error.tryAgain": "Try again",
  "app.error.surface": "The {surface} could not be shown.",
  "app.error.card": "This card could not be shown.",
  "app.error.dialog.title": "This dialog could not be opened",
  "app.error.dialog.body": "Close it and try again.",
  "app.error.page.title": "Couldn’t open this page",
  "app.error.page.body": "Try again or return to your projects.",
  "app.error.page.reference": "Reference: {digest}",
  "app.error.page.reload": "Reload page",
  "app.error.page.backToProjects": "Back to projects",
  "app.error.page.backToWorkspaces": "Back to your projects",
} as const satisfies Catalog;
