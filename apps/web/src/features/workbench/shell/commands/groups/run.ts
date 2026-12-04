import { Cpu, KeyRound, Play, RotateCcw, RotateCw, Square } from "lucide-react";

import type { CommandSpec } from "../types";

/**
 * Running (§6.2 Run, §7.1): the Run button's menu, its shortcuts, the fixes
 * Before you run offers, and the Runs panel's row action.
 */
export const runCommands = [
  {
    // The Run button's main action and ⌘↵.
    id: "run.outOfDate",
    labelKey: "run.menu.all",
    icon: Play,
    shortcut: { key: "Enter", mod: true },
    surfaces: ["kbd"],
    group: "run",
  },
  {
    id: "run.selected",
    labelKey: "selection.run",
    icon: Play,
    shortcut: { key: "Enter", mod: true, shift: true },
    surfaces: ["sel", "ctx", "kbd"],
    group: "run",
  },
  {
    id: "run.stop",
    labelKey: "run.stop",
    icon: Square,
    shortcut: { key: ".", mod: true },
    surfaces: ["kbd"],
    group: "run",
  },
  {
    // Run ▾ and a failed step's action (§7.4): re-runs the steps whose pages
    // failed (`items_failed`). The item memo keeps the finished pages, so only
    // the failed and the not-attempted ones are read.
    id: "run.retryFailed",
    labelKey: "run.menu.retry",
    icon: RotateCw,
    surfaces: [],
    group: "run",
  },
  {
    // A Runs row's ⋯ (§7.3).
    id: "runs.runAgain",
    labelKey: "runs.action.runAgain",
    icon: RotateCcw,
    surfaces: [],
    group: "run",
  },
  {
    id: "step.pickEngine",
    labelKey: "selection.pickEngine",
    icon: Cpu,
    surfaces: ["sel", "ctx"],
    group: "run",
  },
  {
    id: "step.addKey",
    labelKey: "selection.addKey",
    icon: KeyRound,
    surfaces: ["sel", "ctx"],
    group: "run",
  },
] as const satisfies readonly CommandSpec[];
