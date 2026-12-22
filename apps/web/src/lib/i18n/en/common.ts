import type { Catalog } from "../catalog";

/** Words more than one surface shares: the status words on chips, rows and cards. */
export const common = {
  "files.json.tooDeep": "JSON is nested too deeply. Use fewer levels.",
  "status.upToDate": "Up to date",
  "status.outOfDate": "Out of date",
  "status.notRun": "Not run yet",
  "status.waiting": "Waiting",
  "status.updatingArea": "Updating area",
  "status.working": "Working",
  "status.failed": "Failed",
  "status.stopping": "Stopping",
} as const satisfies Catalog;
