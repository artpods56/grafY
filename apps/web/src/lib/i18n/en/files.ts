import type { Catalog } from "../catalog";

/** The Files panel, Add files and Use in a step. */
export const files = {
  "files.scope.project": "In this project",
  "files.scope.library": "Library",
  "files.filter.notProcessed": "Not processed",
  "files.filter.failed": "Failed",
  "files.filter.notUsed": "Not used",
  "files.state.processed": "Processed",
  "files.state.outOfDate": "Out of date",
  "files.state.notProcessed": "Not processed yet",
  "files.state.working": "Working · {done}/{count}",
  "files.state.failed": "Failed (page {item})",
  "files.state.notUsed": "Not used in a step",
  "files.empty":
    "No files in this project yet. Add scans, PDFs or spreadsheets.",
  "files.list": { one: "{count} page", other: "{count} pages" },
  "files.selected": { one: "{count} selected", other: "{count} selected" },
  "files.action.place": "Place on canvas",
  "files.action.useInStep": "Use in a step…",
  "files.action.showUses": "Show where it's used",
  "files.action.openOriginal": "Open original",
  "files.action.download": "Download",
  "files.action.rename": "Rename",
  "files.action.moveToFolder": "Move to folder…",
  "files.action.delete": "Delete…",
  "files.action.select": "Select",
  "files.action.selectAll": "Select all",

  "upload.title": { one: "Add {count} file", other: "Add {count} files" },
  "upload.asList": "As one list",
  "upload.asListHint":
    "Best for pages of one document. Steps can read each file separately.",
  "upload.asCards": "As separate cards",
  "upload.perKind": "One list per kind of file",
  "upload.folder": "Save in Library folder",
  "upload.order.name": "By file name",
  "upload.order.selected": "As selected",
  "upload.progress": "Uploading {done} of {count}…",
  "upload.failed": "Couldn't upload {file} ({reason}).",

  "useIn.title": {
    one: "Use {count} file in a step",
    other: "Use {count} files in a step",
  },
  "useIn.newStep": "A new step…",
  "useIn.map": "{step} reads one page at a time, so it runs {count} times.",
  "useIn.direct": "{step} reads all {count} pages together.",
  "useIn.replace": "Replace what's there ({what})",
  "useIn.append": "Add to it",
  "useIn.duplicates": {
    one: "{count} already in the list will be skipped.",
    other: "{count} already in the list will be skipped.",
  },
  "useIn.done": {
    one: "{step} will read {count} file. Run to start.",
    other: "{step} will read {count} files. Run to start.",
  },
  "useIn.tooMany": "Split into lists of 500.",
} as const satisfies Catalog;
