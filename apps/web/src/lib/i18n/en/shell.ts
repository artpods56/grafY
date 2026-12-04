import type { Catalog } from "../catalog";

/** The Project frame: bar, menus, Graphs, Version history, panels, canvas, selection, picker, notices. */
export const shell = {
  "project.home": "All projects",
  "project.untitled": "Untitled project",
  "project.name.label": "Project name",
  "project.sync.label": "Sync status",
  "project.sync.notSaved": "Not saved yet",
  "project.sync.saving": "Saving…",
  "project.sync.saved": "Saved",
  "project.sync.viewOnly": "View only",
  "project.sync.paused": "Offline · editing paused",
  "project.sync.offline": {
    one: "Offline · {count} change waiting",
    other: "Offline · {count} changes waiting",
  },
  "project.banner.stale": "Showing the last saved version. Editing is paused.",
  "project.banner.retry": "Try again",
  "project.banner.reload": "Reload",
  "project.leave.confirm":
    "Some changes haven't reached the server yet. Leave anyway?",
  "project.leave.leave": "Leave",
  "project.leave.stay": "Stay",
  "project.revoked": "You no longer have access to that project.",
  "project.menu.rename": "Rename…",
  "project.menu.versionHistory": "Version history…",
  "project.menu.copyLink": "Copy link to this view",
  "project.menu.duplicate": "Duplicate project",
  "project.menu.copyToWorkspace": "Copy to another workspace…",
  "project.menu.export": "Export project file",
  "project.menu.moveToFolder": "Move to folder…",
  "project.menu.archive": "Archive",
  "project.menu.delete": "Delete project…",
  "project.link.copied":
    "Link copied. Only members of {workspace} can open it.",

  "graph.trigger": "Graph: {name}",
  "graph.add": "Add graph",
  "graph.rename": "Rename graph…",
  "graph.duplicate": "Duplicate graph",
  "graph.delete": "Delete graph…",
  "graph.main": "Main",
  "graph.delete.confirmNoHistory":
    "Delete “{name}”? This can't be undone from here.",
  "graph.delete.confirm":
    "Delete “{name}”? You can bring it back from Version history.",
  "graph.delete.refused":
    "“{name}” is used by {callers}. Remove those steps first.",
  "graph.switch.blocked":
    "Wait until the run finishes or your changes are saved.",
  "graph.missing":
    "That graph is no longer in this project. Showing the first graph instead.",

  "mode.canvas": "Canvas",
  "mode.review": "Review",

  "history.title": "Version history",
  "history.auto": "Saved automatically",
  "history.current": "Current",
  "history.empty":
    "No earlier versions yet. They are saved automatically while you work.",
  "history.summary": "{graphs} · {steps}",
  "history.diff": "Compared with now: {changes}",
  "history.restore": "Restore this version",
  "history.download": "Download this version",
  "history.restore.confirm":
    "Everyone in this project will see this version. The current version is saved first, so you can come back to it.",
  "history.restored":
    "Restored the version from {when}. The version before it is in this list.",
  "history.blockedRun": "Wait until the run finishes.",
  "history.conflict": "The project changed while restoring. Try again.",

  "panel.files": "Files",
  "panel.steps": "Steps",
  "panel.runs": "Runs",
  "panel.hide": "Hide panel",

  "canvas.region": "Canvas",
  "canvas.actions": "Canvas actions",
  "canvas.empty.title": "Start with your sources",
  "canvas.empty.body":
    "Add scans, PDFs or spreadsheets. You can also drop files anywhere on the canvas.",
  "canvas.empty.addFiles": "Add files",
  "canvas.empty.fromLibrary": "Choose from Library",
  "canvas.empty.addStep": "Add a step",
  "canvas.emptyProject": "This project has no graphs yet.",
  "canvas.readOnlyEmpty": "Nothing here yet.",
  "canvas.addStep": "Add step",
  "canvas.addNextStep": "Add next step",
  "canvas.addFiles": "Add files",
  "canvas.note": "Note",
  "canvas.rectangle": "Rectangle",
  "canvas.ellipse": "Ellipse",
  "canvas.writeText": "Write text or a table…",
  "canvas.tidyUp": "Tidy up",
  "canvas.fit": "Fit to screen",
  "canvas.zoomIn": "Zoom in",
  "canvas.zoomOut": "Zoom out",
  "canvas.zoomReset": "Zoom to 100%",
  "canvas.showOnCanvas": "Show on canvas",

  "selection.count": { one: "{count} selected", other: "{count} selected" },
  "selection.connect": "Connect…",
  "selection.run": "Run",
  "selection.runCount": { one: "Run {count} step", other: "Run {count} steps" },
  "selection.openLarge": "Open large",
  "selection.review": "Review",
  "selection.pickEngine": "Pick an engine",
  "selection.addKey": "Add key",
  "selection.replaceStep": "Replace step…",
  "selection.group": "Group into a list",
  "selection.ungroup": "Ungroup",
  "selection.duplicate": "Duplicate",
  "selection.delete": "Delete",
  "selection.copySettings": "Copy settings",
  "selection.pasteSettings": "Paste settings",
  "selection.refresh": "Refresh",
  "selection.clear": "Clear selection",
  "selection.editConnection": "Edit connection",
  "selection.removeConnection": "Remove connection",
  "selection.more": "More",

  "picker.title": "Add a step",
  "picker.search": "Search steps",
  "picker.engines": "Engines (used by other steps)",
  "picker.managePacks": "Manage tool packs",

  "notice.deleted": {
    one: "Deleted {count} card.",
    other: "Deleted {count} cards.",
  },
  "notice.undo": "Undo",
  "notice.undoFailed":
    "Couldn't undo: someone changed this part of the canvas.",
  "notice.engineConnected": "Connected {engine} to {step}.",
  "notice.connectRefused": "Can't connect these: {reason}",
  "notice.tidied": "Tidied up.",
} as const satisfies Catalog;
