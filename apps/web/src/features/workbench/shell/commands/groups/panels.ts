import { Blocks, FolderOpen, History, ListTree, PanelLeft } from "lucide-react";

import type { CommandSpec } from "../types";

/**
 * The Project frame's panels (§6.2 Mode and panels). The activity bar draws
 * its own items from the panel modules; these are their keys.
 */
export const panelCommands = [
  {
    id: "panel.files",
    labelKey: "panel.files",
    icon: FolderOpen,
    shortcut: { code: "Digit1", alt: true },
    surfaces: ["kbd"],
    group: "panels",
  },
  {
    id: "panel.nodes",
    labelKey: "panel.nodes",
    icon: Blocks,
    shortcut: { code: "Digit2", alt: true },
    surfaces: ["kbd"],
    group: "panels",
  },
  {
    id: "panel.steps",
    labelKey: "panel.steps",
    icon: ListTree,
    shortcut: { code: "Digit3", alt: true },
    surfaces: ["kbd"],
    group: "panels",
  },
  {
    id: "panel.runs",
    labelKey: "panel.runs",
    icon: History,
    shortcut: { code: "Digit4", alt: true },
    surfaces: ["kbd"],
    group: "panels",
  },
  {
    id: "panel.toggle",
    labelKey: "panel.toggle",
    icon: PanelLeft,
    shortcut: { code: "Backslash", mod: true },
    surfaces: ["kbd"],
    group: "panels",
  },
] as const satisfies readonly CommandSpec[];
