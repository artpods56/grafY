import type { Catalog } from "../catalog";

/** Words more than one surface shares: the status words on chips, rows and cards. */
export const common = {
  "files.json.tooDeep": "JSON is nested too deeply. Use fewer levels.",
  "review.queue.readOnlyCoordinates":
    "Coordinates are read-only for this candidate. Editing requires a complete pair of number columns.",
  "status.upToDate": "Up to date",
  "status.outOfDate": "Out of date",
  "status.notRun": "Not run yet",
  "status.waiting": "Waiting",
  "status.working": "Working",
  "status.failed": "Failed",
  "status.stopping": "Stopping",
} as const satisfies Catalog;
