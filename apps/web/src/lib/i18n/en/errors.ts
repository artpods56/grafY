import type { Catalog } from "../catalog";

/** What an error boundary, an `error.tsx` and a failed dialog or card say. */
export const errors = {
  "app.error.tryAgain": "Try again",
  "app.error.surface": "The {surface} could not be shown.",
  "app.error.card": "This card could not be shown.",
  "app.error.dialog.title": "This dialog could not be opened",
  "app.error.dialog.body": "Close it and try again.",
  "app.error.page.title": "Something went wrong",
  "app.error.page.body": "This page could not be shown.",
  "app.error.page.reference": "Reference: {digest}",
  "app.error.page.reload": "Reload page",
  "app.error.page.backToProjects": "Back to projects",
  "app.error.page.backToWorkspaces": "Back to your projects",
} as const satisfies Catalog;
