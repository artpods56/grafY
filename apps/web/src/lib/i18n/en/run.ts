import type { Catalog } from "../catalog";

/** Running: the Run button, Before you run, run notices, failures, engines, keys, the Runs panel. */
export const run = {
  "run.button.label": { one: "Run {count} step", other: "Run {count} steps" },
  "run.button.short": "Run {count}",
  "run.button.upToDate": "Up to date",
  "run.button.menu": "More run options",
  "run.button.progressSteps": "Stop · {done} of {count} steps",
  "run.button.progressItems": "Stop · {step} {done} of {count}",
  "run.stop": "Stop",
  "run.stopping": "Stopping…",
  "run.stopped": "Stopped. Steps another run still needs keep going.",
  "run.menu.all": "Run all out-of-date steps",
  "run.menu.selected": "Run selected steps",
  "run.menu.selectedHint": "Earlier steps they need run too.",
  "run.menu.retry": "Retry failed pages",
  "run.menu.history": "Show runs",
  "run.disabled.draft":
    "Add something first. Your project saves automatically.",
  "run.disabled.saving": "Waiting to save…",
  "run.disabled.viewer": "You can view this project but not run it.",
  "run.others": {
    one: "{name} is running {count} step",
    other: "{name} is running {count} steps",
  },
  "run.large.title": "Read {count} pages with {engine}?",
  "run.large.body":
    "{engine} reads each page separately. You can stop at any time; finished pages are kept.",

  "preflight.title": "Before you run",
  "preflight.blocked": {
    one: "{count} step can't run yet.",
    other: "{count} steps can't run yet.",
  },
  "preflight.engine": "{step} needs an engine.",
  "preflight.key": "{engine} needs an API key.",
  "preflight.keySyncing":
    "Wait a moment: the key for {engine} is still being saved.",
  "preflight.input": "{step} needs “{input}” connected.",
  "preflight.runReady": {
    one: "Run the ready step",
    other: "Run the {count} ready steps",
  },
  "preflight.none": "Nothing can run yet.",

  "notice.run.done": {
    one: "Run finished: {count} step up to date.",
    other: "Run finished: {count} steps up to date.",
  },
  "notice.run.failed": {
    one: "Run finished with {count} failed step.",
    other: "Run finished with {count} failed steps.",
  },
  "notice.run.review": "Review outputs",
  "notice.run.compare": "Compare with the earlier output",
  "notice.run.show": "Show",

  "failure.missingKey": "{step} couldn't start: {engine} needs an API key.",
  "failure.keyRejected": "{engine} didn't accept the API key “{key}”.",
  "failure.missingEngine": "{step} has no engine.",
  "failure.missingInput": "{step} needs “{input}” before it can run.",
  "failure.itemsFailed": {
    one: "{step} couldn't read page {first} of {total}: {reason}",
    other:
      "{step} couldn't read {count} of {total} pages, starting with page {first}.",
  },
  "failure.providerUnavailable":
    "{engine} couldn't be reached. Try again in a moment.",
  "failure.invalidSetting":
    "{step} has a setting this version doesn't use: “{field}”.",
  "failure.conversion": "{file} couldn't be turned into {type}.",
  "failure.interrupted":
    "The server restarted while {step} was running. Finished steps are kept.",
  "failure.internal": "{step} stopped because of a problem in Grafy.",
  "failure.memoKept": {
    one: "{count} page is done and won't be read again.",
    other: "{count} pages are done and won't be read again.",
  },
  "failure.rerunAll": "Running again reads all {count} pages.",
  "failure.action.addKey": "Add key",
  "failure.action.checkKey": "Check key",
  "failure.action.pickEngine": "Pick an engine",
  "failure.action.showStep": "Show step",
  "failure.action.reviewFailed": "Review failed pages",
  "failure.action.retryFailed": "Retry failed pages",
  "failure.action.tryAgain": "Try again",
  "failure.action.showFile": "Show file",
  "failure.action.runAgain": "Run again",
  "failure.action.sendFeedback": "Send feedback",
  "failure.action.details": "Technical details",
  "failure.action.copyRequest": "Copy request",

  "engine.pick.title": "Pick an engine for {step}",
  "key.add.title": "Add an API key for {provider}",
  "key.saved": "Key saved and used by {engine}.",
  "key.ownerOnly": "Ask an owner of {workspace} to add a key for {provider}.",

  "runs.now": "Running now",
  "runs.earlier": "Earlier",
  "runs.scope.graph": "This graph",
  "runs.scope.all": "All graphs",
  "runs.status.working": "Working",
  "runs.status.done": "Done",
  "runs.status.failed": "Failed",
  "runs.status.stopped": "Stopped",
  "runs.status.interrupted": "Interrupted",
  "runs.what.all": "All out-of-date steps",
  "runs.what.steps": { one: "{step}", other: "{step} and {count} more" },
  "runs.by.you": "by you",
  "runs.by.name": "by {name}",
  "runs.empty": "No runs yet. Press Run to update your steps.",
  "runs.draft": "Runs appear after the project is saved.",
  "runs.offline": "Not updating: no connection.",
  "runs.progress": "{done} of {count} pages · {elapsed}",
  "runs.action.showStep": "Show step",
  "runs.action.openOutput": "Open output",
  "runs.action.compareWithNow": "Compare with now",
  "runs.action.runAgain": "Run these steps again",
  "runs.action.details": "Technical details",
} as const satisfies Catalog;
