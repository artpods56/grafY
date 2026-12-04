import type { Catalog } from "../catalog";

/** The Steps panel: outline, Needs attention, output index. */
export const steps = {
  "steps.summary": "{steps} · {outOfDate} · {failed}",
  "steps.attention": "Needs attention",
  "steps.empty": "No steps yet.",
  "steps.draft": "Outputs appear once a step has run.",
  "steps.outputs": "Outputs",
  "steps.reason.corrected": "Corrections were added after this ran.",
  "steps.rawPort": "{step} reads {producer}'s text without your corrections.",
  "steps.useCorrected": "Use corrected text",
  "steps.output.size": { one: "{count} page", other: "{count} pages" },
  "steps.output.corrected": {
    one: "{count} corrected",
    other: "{count} corrected",
  },
  "steps.output.checked": { one: "{count} checked", other: "{count} checked" },
  "steps.output.earlier": "From an earlier version of this step",
  "steps.engineLine": "{engine} · {keyState}",
} as const satisfies Catalog;
