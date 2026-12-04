import type { Catalog } from "../catalog";

/** Words more than one surface shares: the status words on chips, rows and cards. */
export const common = {
  "status.upToDate": "Up to date",
  "status.outOfDate": "Out of date",
  "status.notRun": "Not run yet",
  "status.waiting": "Waiting",
  "status.working": "Working",
  "status.failed": "Failed",
  "status.stopping": "Stopping",
} as const satisfies Catalog;
